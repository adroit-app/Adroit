//! The tickets through which what is opened to be shown is read: one per file
//! or folder opened, unguessable, and ended when it is closed. A folder's
//! ticket reads the files within it, as the images a Markdown document drawn
//! from that folder names; never one outside it.

use std::collections::HashMap;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};

use adroit_protocol::blob::Refusal;
use tokio::sync::watch;

/// A read within a folder that was refused: why, in words for the user, and
/// of what kind when a client can act on it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ReadRefused {
    pub reason: String,
    pub kind: Option<Refusal>,
}

impl From<String> for ReadRefused {
    fn from(reason: String) -> Self {
        Self { reason, kind: None }
    }
}

/// The files and folders open to be shown, by ticket.
#[derive(Default)]
pub struct Tickets {
    open: Mutex<HashMap<String, Entry>>,
}

struct Entry {
    held: Held,
    closed: watch::Receiver<()>,
    /// Dropped with the entry, which tells each [`Part`] read through it
    /// that it was closed.
    _closing: watch::Sender<()>,
}

/// What a ticket reads.
#[derive(Clone)]
enum Held {
    /// The file as it was opened, whatever comes to lie at its path
    /// afterwards.
    File {
        file: Arc<File>,
        mime_type: &'static str,
    },
    /// The files within the folders, every link in their paths followed.
    Folder { roots: Vec<PathBuf> },
}

/// A file opened to be shown. Its ticket reads it until this is dropped.
pub struct Opened {
    tickets: Arc<Tickets>,
    pub ticket: String,
    /// Its name, with no folder.
    pub name: String,
    pub mime_type: String,
    pub size: u64,
}

impl Drop for Opened {
    fn drop(&mut self) {
        self.tickets.lock().remove(&self.ticket);
    }
}

/// A folder opened for the files within it to be shown. Its ticket reads
/// them until this is dropped.
pub struct OpenedFolder {
    tickets: Arc<Tickets>,
    pub ticket: String,
    /// The folder, absolute and with no `.` or `..` in it.
    pub path: PathBuf,
    /// The other folders it reads within, each as it was named and, when
    /// links lead elsewhere, as the disk has it.
    pub also: Vec<PathBuf>,
}

impl Drop for OpenedFolder {
    fn drop(&mut self) {
        self.tickets.lock().remove(&self.ticket);
    }
}

/// Part of a file read through a ticket: `size` bytes from `start` of the
/// `total` the file holds.
pub struct Part {
    pub mime_type: String,
    pub start: u64,
    pub size: u64,
    pub total: u64,
    tickets: Arc<Tickets>,
    ticket: String,
    file: Arc<File>,
    closed: watch::Receiver<()>,
}

impl Tickets {
    /// Opens the file `path` to be shown. Reading the disk blocks.
    pub fn open(self: &Arc<Self>, path: impl AsRef<Path>) -> Result<Opened, String> {
        let path = absolute(path.as_ref())?;
        let (file, size) = regular(&path)?;
        let mime_type = mime_type(&path);
        let ticket = self.keep(Held::File {
            file: Arc::new(file),
            mime_type,
        })?;
        Ok(Opened {
            tickets: self.clone(),
            ticket,
            name: path
                .file_name()
                .map(|name| name.to_string_lossy().into_owned())
                .unwrap_or_default(),
            mime_type: mime_type.into(),
            size,
        })
    }

    /// Opens the folder `path` for the files within it to be shown. Reading
    /// the disk blocks.
    pub fn open_folder(self: &Arc<Self>, path: impl AsRef<Path>) -> Result<OpenedFolder, String> {
        self.open_folder_with(path, [])
    }

    /// Opens the folder `path` for the files within it to be shown, and those
    /// within each of `also` that is a folder. Reading the disk blocks.
    pub fn open_folder_with(
        self: &Arc<Self>,
        path: impl AsRef<Path>,
        also: impl IntoIterator<Item = PathBuf>,
    ) -> Result<OpenedFolder, String> {
        let path = absolute(path.as_ref())?;
        let root = std::fs::canonicalize(&path)
            .map_err(|e| format!("{} could not be read: {e}", path.display()))?;
        if !root.is_dir() {
            return Err(format!("{} is not a folder", path.display()));
        }
        let mut roots = vec![root];
        let mut named = Vec::new();
        for other in also {
            let Ok(other) = absolute(&other) else {
                continue;
            };
            let Ok(real) = std::fs::canonicalize(&other) else {
                continue;
            };
            if !real.is_dir() || roots.contains(&real) {
                continue;
            }
            if real != other {
                named.push(other);
            }
            named.push(real.clone());
            roots.push(real);
        }
        let ticket = self.keep(Held::Folder { roots })?;
        Ok(OpenedFolder {
            tickets: self.clone(),
            ticket,
            path,
            also: named,
        })
    }

    /// The bytes from `start` up to `end`, or to the end with none, of the
    /// file `ticket` opened, to be read with [`Part::read`] while the file
    /// stays open. Reading the disk blocks.
    pub fn read(
        self: &Arc<Self>,
        ticket: impl Into<String>,
        start: u64,
        end: Option<u64>,
    ) -> Result<Part, String> {
        let ticket = ticket.into();
        let (held, closed) = self.held(&ticket)?;
        let Held::File { file, mime_type } = held else {
            return Err("a folder's ticket reads only a file named within it".into());
        };
        self.part(ticket, file, mime_type, closed, start, end)
    }

    /// The bytes from `start` up to `end`, or to the end with none, of the
    /// file `path` within the folder `ticket` opened, to be read with
    /// [`Part::read`] while the folder stays open. A path that leads out of
    /// the folder, through `..` or a link, is refused. Reading the disk
    /// blocks.
    pub fn read_in(
        self: &Arc<Self>,
        ticket: impl Into<String>,
        path: impl AsRef<Path>,
        start: u64,
        end: Option<u64>,
    ) -> Result<Part, ReadRefused> {
        let ticket = ticket.into();
        let (held, closed) = self.held(&ticket)?;
        let Held::Folder { roots } = held else {
            return Err("a file's ticket reads only its own file".to_string().into());
        };
        let path = absolute(path.as_ref())?;
        let real = std::fs::canonicalize(&path).map_err(|e| ReadRefused {
            reason: format!("{} could not be read: {e}", path.display()),
            kind: (e.kind() == std::io::ErrorKind::NotFound).then_some(Refusal::Missing),
        })?;
        if !roots.iter().any(|root| real.starts_with(root)) {
            return Err(ReadRefused {
                reason: format!("{} is not within the folder opened", path.display()),
                kind: Some(Refusal::Outside),
            });
        }
        let (file, _) = regular(&real)?;
        Ok(self.part(ticket, Arc::new(file), mime_type(&real), closed, start, end)?)
    }

    /// Keeps `held` under a new ticket.
    fn keep(&self, held: Held) -> Result<String, String> {
        let ticket = {
            let mut bytes = [0u8; 16];
            getrandom::fill(&mut bytes).map_err(|e| format!("no ticket could be made: {e}"))?;
            hex::encode(bytes)
        };
        let (closing, closed) = watch::channel(());
        self.lock().insert(
            ticket.clone(),
            Entry {
                held,
                closed,
                _closing: closing,
            },
        );
        Ok(ticket)
    }

    fn held(&self, ticket: &str) -> Result<(Held, watch::Receiver<()>), String> {
        self.lock()
            .get(ticket)
            .map(|entry| (entry.held.clone(), entry.closed.clone()))
            .ok_or_else(|| "nothing is open under this ticket".into())
    }

    fn part(
        self: &Arc<Self>,
        ticket: String,
        file: Arc<File>,
        mime_type: &'static str,
        closed: watch::Receiver<()>,
        start: u64,
        end: Option<u64>,
    ) -> Result<Part, String> {
        let total = file
            .metadata()
            .map_err(|e| format!("the file could not be read: {e}"))?
            .len();
        let end = end.unwrap_or(total).min(total);
        if start > end {
            return Err(format!("the file holds {total} bytes, none from {start}"));
        }
        Ok(Part {
            mime_type: mime_type.into(),
            start,
            size: end - start,
            total,
            tickets: self.clone(),
            ticket,
            file,
            closed,
        })
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Entry>> {
        self.open
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// The machine's temporary folders, where agents keep what they make to
/// show: the system's, and `/tmp` beside it on Unix.
pub fn temp_folders() -> Vec<PathBuf> {
    let mut temp = vec![crate::normalize(std::env::temp_dir())];
    #[cfg(unix)]
    if !temp.contains(&PathBuf::from("/tmp")) {
        temp.push("/tmp".into());
    }
    temp
}

/// `path` with no `.` or `..` in it, when it is absolute.
fn absolute(path: &Path) -> Result<PathBuf, String> {
    if !path.is_absolute() {
        return Err(format!("{} is not an absolute path", path.display()));
    }
    Ok(crate::normalize(path))
}

impl Part {
    /// Resolves once the file is closed.
    pub async fn closed(&self) {
        let mut closed = self.closed.clone();
        // Nothing is ever sent: the wait ends when the sender goes with the
        // ticket.
        while closed.changed().await.is_ok() {}
    }

    /// Reads into `buf` the part's bytes from `at` bytes into it, and says
    /// how many it read: none past its end. Refused once the file is closed,
    /// so a read under way stops with it. Reading the disk blocks.
    pub fn read(&self, at: u64, buf: &mut [u8]) -> Result<usize, String> {
        if !self.tickets.lock().contains_key(&self.ticket) {
            return Err("the file was closed".into());
        }
        let left = self.size.saturating_sub(at);
        let len = buf.len().min(usize::try_from(left).unwrap_or(usize::MAX));
        if len == 0 {
            return Ok(0);
        }
        read_at(&self.file, &mut buf[..len], self.start + at)
            .map_err(|e| format!("the file could not be read: {e}"))
    }
}

#[cfg(unix)]
fn read_at(file: &File, buf: &mut [u8], offset: u64) -> std::io::Result<usize> {
    std::os::unix::fs::FileExt::read_at(file, buf, offset)
}

#[cfg(windows)]
fn read_at(file: &File, buf: &mut [u8], offset: u64) -> std::io::Result<usize> {
    std::os::windows::fs::FileExt::seek_read(file, buf, offset)
}

/// `path` opened for reading, with its size, when it is a regular file.
/// Opened without waiting, so a pipe named in its place cannot hold the
/// reader up.
fn regular(path: &Path) -> Result<(File, u64), String> {
    let unreadable = |e: std::io::Error| format!("{} could not be read: {e}", path.display());
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.custom_flags(libc::O_NONBLOCK);
    }
    let file = options.open(path).map_err(unreadable)?;
    let metadata = file.metadata().map_err(unreadable)?;
    if !metadata.is_file() {
        return Err(format!("{} is not a file", path.display()));
    }
    Ok((file, metadata.len()))
}

/// The type `path`'s name says it holds; text for what names no type.
fn mime_type(path: &Path) -> &'static str {
    let extension = path
        .extension()
        .map(|extension| extension.to_string_lossy().to_ascii_lowercase())
        .unwrap_or_default();
    match extension.as_str() {
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "svg" => "image/svg+xml",
        "avif" => "image/avif",
        "ico" => "image/x-icon",
        "mp4" | "m4v" => "video/mp4",
        "webm" => "video/webm",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "wav" => "audio/wav",
        "ogg" => "audio/ogg",
        "pdf" => "application/pdf",
        "html" | "htm" => "text/html",
        "md" | "markdown" => "text/markdown",
        "zip" | "gz" | "tgz" | "xz" | "zst" | "bz2" | "7z" | "tar" | "jar" | "wasm" | "so"
        | "dylib" | "dll" | "exe" | "o" | "a" | "class" | "bin" => "application/octet-stream",
        _ => "text/plain",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tickets() -> Arc<Tickets> {
        Arc::new(Tickets::default())
    }

    /// The part's bytes, read a few at a time.
    fn read_all(part: Part) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut buf = [0; 3];
        loop {
            let read = part.read(bytes.len() as u64, &mut buf).unwrap();
            if read == 0 {
                return bytes;
            }
            bytes.extend_from_slice(&buf[..read]);
        }
    }

    #[test]
    fn an_opened_file_is_named_typed_and_sized() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.png"), b"12345").unwrap();
        let opened = tickets().open(dir.path().join("a.png")).unwrap();
        assert_eq!(
            (opened.name.as_str(), opened.mime_type.as_str(), opened.size),
            ("a.png", "image/png", 5)
        );
        assert_eq!(opened.ticket.len(), 32);
    }

    #[test]
    fn each_opening_has_a_ticket_of_its_own() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"").unwrap();
        let tickets = tickets();
        let one = tickets.open(dir.path().join("a.txt")).unwrap();
        let two = tickets.open(dir.path().join("a.txt")).unwrap();
        assert_ne!(one.ticket, two.ticket);
    }

    #[test]
    fn a_ticket_reads_its_file_whole_or_a_range_of_it() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"0123456789").unwrap();
        let tickets = tickets();
        let opened = tickets.open(dir.path().join("a.txt")).unwrap();

        let whole = tickets.read(&opened.ticket, 0, None).unwrap();
        assert_eq!((whole.start, whole.size, whole.total), (0, 10, 10));
        assert_eq!(whole.mime_type, "text/plain");
        assert_eq!(read_all(whole), b"0123456789");

        let range = tickets.read(&opened.ticket, 3, Some(6)).unwrap();
        assert_eq!((range.start, range.size), (3, 3));
        assert_eq!(read_all(range), b"345");

        let past = tickets.read(&opened.ticket, 8, Some(100)).unwrap();
        assert_eq!(read_all(past), b"89");

        assert!(tickets.read(&opened.ticket, 11, None).is_err());
    }

    #[test]
    fn a_ticket_reads_nothing_once_its_file_is_closed_and_none_is_guessed() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"x").unwrap();
        let tickets = tickets();
        let opened = tickets.open(dir.path().join("a.txt")).unwrap();
        let ticket = opened.ticket.clone();
        drop(opened);
        assert!(tickets.read(&ticket, 0, None).is_err());
        assert!(tickets.read("0".repeat(32), 0, None).is_err());
    }

    #[test]
    fn a_ticket_reads_the_file_it_opened_whatever_comes_to_lie_at_its_path() {
        let dir = tempfile::tempdir().unwrap();
        let shown = dir.path().join("shown.txt");
        std::fs::write(&shown, b"shown").unwrap();
        std::fs::write(dir.path().join("secret"), b"secret").unwrap();
        let tickets = tickets();
        let opened = tickets.open(&shown).unwrap();

        std::fs::remove_file(&shown).unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(dir.path().join("secret"), &shown).unwrap();

        let part = tickets.read(&opened.ticket, 0, None).unwrap();
        assert_eq!(read_all(part), b"shown");
    }

    #[tokio::test]
    async fn a_part_is_told_when_its_file_is_closed() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"x").unwrap();
        let tickets = tickets();
        let opened = tickets.open(dir.path().join("a.txt")).unwrap();
        let part = tickets.read(&opened.ticket, 0, None).unwrap();
        let waiting = tokio::time::timeout(std::time::Duration::from_millis(50), part.closed());
        assert!(waiting.await.is_err());

        drop(opened);

        tokio::time::timeout(std::time::Duration::from_secs(5), part.closed())
            .await
            .unwrap();
    }

    #[test]
    fn a_read_under_way_stops_when_its_file_is_closed() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"0123456789").unwrap();
        let tickets = tickets();
        let opened = tickets.open(dir.path().join("a.txt")).unwrap();
        let part = tickets.read(&opened.ticket, 0, None).unwrap();
        let mut buf = [0; 4];
        assert_eq!(part.read(0, &mut buf), Ok(4));

        drop(opened);

        assert!(part.read(4, &mut buf).is_err());
    }

    #[test]
    fn only_a_regular_file_at_an_absolute_path_is_opened() {
        let dir = tempfile::tempdir().unwrap();
        let tickets = tickets();
        assert!(tickets.open("a.txt").is_err());
        assert!(tickets.open(dir.path()).is_err());
        assert!(tickets.open(dir.path().join("missing")).is_err());
    }

    #[cfg(unix)]
    #[test]
    fn a_pipe_is_refused_without_waiting_for_a_writer() {
        let dir = tempfile::tempdir().unwrap();
        let pipe = dir.path().join("pipe");
        let name = std::ffi::CString::new(pipe.display().to_string()).unwrap();
        // SAFETY: `name` is a valid C string that outlives the call.
        assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
        assert!(tickets().open(&pipe).is_err());
    }

    #[test]
    fn a_folder_ticket_reads_the_files_within_its_folder_and_its_subfolders() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("assets")).unwrap();
        std::fs::write(dir.path().join("assets/light.png"), b"light").unwrap();
        let tickets = tickets();
        let opened = tickets.open_folder(dir.path().join("docs/..")).unwrap();
        assert_eq!(opened.path, crate::normalize(dir.path()));

        let part = tickets
            .read_in(&opened.ticket, dir.path().join("assets/light.png"), 0, None)
            .unwrap();
        assert_eq!((part.mime_type.as_str(), part.total), ("image/png", 5));
        assert_eq!(read_all(part), b"light");
    }

    #[test]
    fn a_folder_ticket_reads_nothing_outside_its_folder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("work")).unwrap();
        std::fs::write(dir.path().join("secret"), b"secret").unwrap();
        let tickets = tickets();
        let opened = tickets.open_folder(dir.path().join("work")).unwrap();

        let outside = dir.path().join("secret");
        assert!(tickets.read_in(&opened.ticket, &outside, 0, None).is_err());
        let climbing = dir.path().join("work/../secret");
        assert!(tickets.read_in(&opened.ticket, &climbing, 0, None).is_err());
        assert!(tickets.read_in(&opened.ticket, "secret", 0, None).is_err());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, dir.path().join("work/link")).unwrap();
            let linked = dir.path().join("work/link");
            assert!(tickets.read_in(&opened.ticket, &linked, 0, None).is_err());
        }
    }

    #[test]
    fn a_folder_ticket_tells_a_file_that_is_missing_from_one_that_lies_outside() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("work")).unwrap();
        std::fs::write(dir.path().join("secret.png"), b"secret").unwrap();
        let tickets = tickets();
        let opened = tickets.open_folder(dir.path().join("work")).unwrap();

        let refused = |path: &Path, ticket: &str| {
            tickets
                .read_in(ticket, path, 0, None)
                .err()
                .expect("the read was refused")
        };
        let missing = dir.path().join("work/missing.png");
        let refusal = refused(&missing, &opened.ticket);
        assert_eq!(refusal.kind, Some(Refusal::Missing));
        assert!(refusal.reason.contains("missing.png"), "{}", refusal.reason);

        let outside = dir.path().join("secret.png");
        let refusal = refused(&outside, &opened.ticket);
        assert_eq!(refusal.kind, Some(Refusal::Outside));
        assert!(refusal.reason.contains("secret.png"), "{}", refusal.reason);

        assert_eq!(refused(Path::new("secret.png"), &opened.ticket).kind, None);
        assert_eq!(refused(&missing, "t0").kind, None);
    }

    #[test]
    fn a_folder_ticket_reads_within_the_other_folders_it_was_opened_with_too() {
        let dir = tempfile::tempdir().unwrap();
        for name in ["work", "scratch", "elsewhere"] {
            std::fs::create_dir(dir.path().join(name)).unwrap();
        }
        std::fs::write(dir.path().join("scratch/shot.png"), b"shot").unwrap();
        std::fs::write(dir.path().join("elsewhere/a.png"), b"a").unwrap();
        let tickets = tickets();
        let scratch = dir.path().join("scratch");
        let missing = dir.path().join("missing");
        let opened = tickets
            .open_folder_with(dir.path().join("work"), [scratch.clone(), missing])
            .unwrap();

        let real = std::fs::canonicalize(&scratch).unwrap();
        let mut told = vec![crate::normalize(&scratch)];
        if real != told[0] {
            told.push(real);
        }
        assert_eq!(opened.also, told);
        let shot = dir.path().join("scratch/shot.png");
        assert_eq!(
            read_all(tickets.read_in(&opened.ticket, shot, 0, None).unwrap()),
            b"shot"
        );
        let elsewhere = dir.path().join("elsewhere/a.png");
        assert!(tickets.read_in(&opened.ticket, elsewhere, 0, None).is_err());
    }

    #[test]
    fn the_temporary_folders_are_the_system_s_and_tmp() {
        let temp = temp_folders();
        assert!(temp.contains(&crate::normalize(std::env::temp_dir())));
        #[cfg(unix)]
        assert!(temp.contains(&PathBuf::from("/tmp")));
    }

    #[test]
    fn a_folder_ticket_and_a_file_ticket_each_read_only_their_own_way() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"a").unwrap();
        let tickets = tickets();
        let folder = tickets.open_folder(dir.path()).unwrap();
        let file = tickets.open(dir.path().join("a.txt")).unwrap();

        assert!(tickets.read(&folder.ticket, 0, None).is_err());
        let named = dir.path().join("a.txt");
        assert!(tickets.read_in(&file.ticket, &named, 0, None).is_err());
    }

    #[test]
    fn a_folder_ticket_reads_nothing_once_its_folder_is_closed() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"a").unwrap();
        let tickets = tickets();
        let opened = tickets.open_folder(dir.path()).unwrap();
        let ticket = opened.ticket.clone();
        drop(opened);
        let named = dir.path().join("a.txt");
        assert!(tickets.read_in(&ticket, &named, 0, None).is_err());
    }

    #[test]
    fn only_a_folder_at_an_absolute_path_is_opened_as_one() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("a.txt"), b"a").unwrap();
        let tickets = tickets();
        assert!(tickets.open_folder("work").is_err());
        assert!(tickets.open_folder(dir.path().join("a.txt")).is_err());
        assert!(tickets.open_folder(dir.path().join("missing")).is_err());
    }

    #[test]
    fn the_type_is_told_by_the_name() {
        assert_eq!(mime_type(Path::new("/a/B.JPG")), "image/jpeg");
        assert_eq!(mime_type(Path::new("/a/v.mp4")), "video/mp4");
        assert_eq!(mime_type(Path::new("/a/doc.pdf")), "application/pdf");
        assert_eq!(mime_type(Path::new("/a/index.html")), "text/html");
        assert_eq!(mime_type(Path::new("/a/main.rs")), "text/plain");
        assert_eq!(mime_type(Path::new("/a/Makefile")), "text/plain");
        assert_eq!(mime_type(Path::new("/a/x.zip")), "application/octet-stream");
    }
}
