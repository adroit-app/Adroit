//! The tickets through which a file opened to be shown is read: one per file
//! opened, unguessable, and ended when the file is closed.

use std::collections::HashMap;
use std::fs::File;
use std::path::Path;
use std::sync::{Arc, Mutex, MutexGuard};

use tokio::sync::watch;

/// The files open to be shown, by ticket.
#[derive(Default)]
pub struct Tickets {
    open: Mutex<HashMap<String, Entry>>,
}

struct Entry {
    held: Held,
    /// Dropped with the entry, which tells each [`Part`] of the file that
    /// it was closed.
    _closing: watch::Sender<()>,
}

/// What a ticket reads: the file as it was opened, whatever comes to lie at
/// its path afterwards.
#[derive(Clone)]
struct Held {
    file: Arc<File>,
    mime_type: &'static str,
    closed: watch::Receiver<()>,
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

/// Part of a file read through its ticket: `size` bytes from `start` of the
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
        let path = path.as_ref();
        if !path.is_absolute() {
            return Err(format!("{} is not an absolute path", path.display()));
        }
        let path = crate::normalize(path);
        let (file, size) = regular(&path)?;
        let ticket = {
            let mut bytes = [0u8; 16];
            getrandom::fill(&mut bytes).map_err(|e| format!("no ticket could be made: {e}"))?;
            hex::encode(bytes)
        };
        let mime_type = mime_type(&path);
        let (closing, closed) = watch::channel(());
        self.lock().insert(
            ticket.clone(),
            Entry {
                held: Held {
                    file: Arc::new(file),
                    mime_type,
                    closed,
                },
                _closing: closing,
            },
        );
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
        let held = self
            .lock()
            .get(&ticket)
            .map(|entry| entry.held.clone())
            .ok_or("no file is open under this ticket")?;
        let total = held
            .file
            .metadata()
            .map_err(|e| format!("the file could not be read: {e}"))?
            .len();
        let end = end.unwrap_or(total).min(total);
        if start > end {
            return Err(format!("the file holds {total} bytes, none from {start}"));
        }
        Ok(Part {
            mime_type: held.mime_type.into(),
            start,
            size: end - start,
            total,
            tickets: self.clone(),
            ticket,
            file: held.file,
            closed: held.closed,
        })
    }

    fn lock(&self) -> MutexGuard<'_, HashMap<String, Entry>> {
        self.open
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner())
    }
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
