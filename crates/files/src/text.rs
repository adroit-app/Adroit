//! Reading and writing a text file whole, never over a change its writer has
//! not seen.

use std::io::{self, Read, Write};
use std::path::Path;

use adroit_protocol::file::{FileReply, MAX_TEXT, Over};
use sha2::{Digest, Sha256};

/// What a file holding `text` is known by: the same wherever the text is.
pub fn version(text: &[u8]) -> String {
    hex::encode(Sha256::digest(text))
}

/// The text of the file at `path`. Reading blocks.
pub fn read_text(path: &Path) -> FileReply {
    match held(path) {
        Ok(text) => FileReply::Text {
            version: version(text.as_bytes()),
            text,
        },
        Err(reason) => FileReply::Refused { reason },
    }
}

fn held(path: &Path) -> Result<String, String> {
    absolute(path)?;
    let failed = |error: io::Error| format!("{}: {error}", path.display());
    // Looked at before it is opened: opening a pipe waits for its writer.
    if !std::fs::metadata(path).map_err(failed)?.is_file() {
        return Err(format!("{} is not a file", path.display()));
    }
    let file = std::fs::File::open(path).map_err(failed)?;
    let mut bytes = Vec::new();
    file.take(MAX_TEXT as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(failed)?;
    if bytes.len() > MAX_TEXT {
        return Err(format!("{} is too large to edit", path.display()));
    }
    String::from_utf8(bytes)
        .ok()
        .filter(|text| !text.contains('\0'))
        .ok_or_else(|| format!("{} is not text", path.display()))
}

/// Writes `text` to the file at `path` in one step, where it holds what
/// `over` says. Writing blocks.
pub fn write_text(path: &Path, text: &str, over: &Over) -> FileReply {
    match put(path, text, over) {
        Ok(true) => FileReply::Written {
            version: version(text.as_bytes()),
        },
        Ok(false) => FileReply::Changed,
        Err(reason) => FileReply::Refused { reason },
    }
}

static WRITING: std::sync::Mutex<()> = std::sync::Mutex::new(());

/// Whether `text` is in the file now; not when it holds something else than
/// `over` says.
fn put(path: &Path, text: &str, over: &Over) -> Result<bool, String> {
    absolute(path)?;
    if text.len() > MAX_TEXT {
        return Err(format!("{} would be too large to edit", path.display()));
    }
    let failed = |error: io::Error| format!("{}: {error}", path.display());
    // A link stays one: what it leads to is written.
    let real = match path.canonicalize() {
        Ok(real) => real,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            return match over {
                Over::Version { .. } => Ok(false),
                Over::Any | Over::Nothing => create(path, text).map_err(failed),
            };
        }
        Err(error) => return Err(failed(error)),
    };
    let found = std::fs::metadata(&real).map_err(failed)?;
    if !found.is_file() {
        return Err(format!("{} is not a file", path.display()));
    }
    // Held until it is replaced: of two written over one version at once, the
    // second is to find the first's.
    let _writing = WRITING
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    if *over != Over::Any {
        let now = version(&std::fs::read(&real).map_err(failed)?);
        // One written twice, as by two windows, is written.
        if now == version(text.as_bytes()) {
            return Ok(true);
        }
        if !matches!(over, Over::Version { version } if *version == now) {
            return Ok(false);
        }
    }
    if found.permissions().readonly() {
        return Err(format!("{} cannot be written", path.display()));
    }
    let mut file = beside(&real).map_err(failed)?;
    file.write_all(text.as_bytes()).map_err(failed)?;
    file.as_file()
        .set_permissions(found.permissions())
        .map_err(failed)?;
    file.as_file().sync_all().map_err(failed)?;
    file.persist(&real).map_err(|error| failed(error.error))?;
    Ok(true)
}

/// Makes a new file and the folders it lies in; not over one made meanwhile.
fn create(path: &Path, text: &str) -> io::Result<bool> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    match std::fs::File::create_new(path) {
        Ok(mut file) => {
            file.write_all(text.as_bytes())?;
            Ok(true)
        }
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
        Err(error) => Err(error),
    }
}

fn beside(path: &Path) -> io::Result<tempfile::NamedTempFile> {
    tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new("/")))
}

fn absolute(path: &Path) -> Result<(), String> {
    if path.is_absolute() {
        Ok(())
    } else {
        Err(format!("{} is not an absolute path", path.display()))
    }
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    fn over(text: &str) -> Over {
        Over::Version {
            version: version(text.as_bytes()),
        }
    }

    #[test]
    fn a_file_is_written_over_what_was_read_and_not_over_a_later_change() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("run.sh");
        std::fs::write(&path, "one").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o750)).unwrap();
        let FileReply::Text { text, version } = read_text(&path) else {
            panic!("not read");
        };
        assert_eq!(text, "one");

        let written = write_text(&path, "two", &Over::Version { version });
        assert!(matches!(written, FileReply::Written { .. }));
        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o750);

        assert_eq!(write_text(&path, "mine", &over("one")), FileReply::Changed);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "two");

        write_text(&path, "mine", &Over::Any);
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "mine");
        assert!(matches!(
            write_text(&path, "mine", &over("one")),
            FileReply::Written { .. }
        ));
    }

    #[test]
    fn only_one_of_several_written_at_once_over_a_version_is_taken() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("a.md");
        for round in 0..20 {
            let before = format!("before {round}");
            std::fs::write(&path, &before).unwrap();
            let together = std::sync::Barrier::new(8);
            let taken: Vec<String> = std::thread::scope(|scope| {
                let writers: Vec<_> = (0..8)
                    .map(|one| {
                        let (path, together, over) = (&path, &together, over(&before));
                        scope.spawn(move || {
                            let text = format!("{round} by {one}");
                            together.wait();
                            let reply = write_text(path, &text, &over);
                            matches!(reply, FileReply::Written { .. }).then_some(text)
                        })
                    })
                    .collect();
                writers
                    .into_iter()
                    .filter_map(|writer| writer.join().unwrap())
                    .collect()
            });
            assert_eq!(taken, [std::fs::read_to_string(&path).unwrap()]);
        }
    }

    #[test]
    fn a_new_file_is_made_with_its_folders_and_never_over_another() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("notes/plan.md");

        let made = write_text(&path, "plan", &Over::Nothing);
        assert!(matches!(made, FileReply::Written { .. }), "{made:?}");
        assert_eq!(
            write_text(&path, "other", &Over::Nothing),
            FileReply::Changed
        );
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "plan");

        std::fs::remove_file(&path).unwrap();
        assert_eq!(write_text(&path, "more", &over("plan")), FileReply::Changed);
        assert!(!path.exists());
    }

    #[test]
    fn a_link_stays_one_and_what_it_leads_to_is_written() {
        let dir = tempfile::tempdir().unwrap();
        let (real, link) = (dir.path().join("real"), dir.path().join("link"));
        std::fs::write(&real, "one").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();

        write_text(&link, "two", &over("one"));

        assert!(link.is_symlink());
        assert_eq!(std::fs::read_to_string(&real).unwrap(), "two");
    }

    #[test]
    fn what_is_not_text_is_not_read() {
        let dir = tempfile::tempdir().unwrap();
        for (name, bytes) in [("latin", &b"\xe9"[..]), ("nul", b"a\0b")] {
            let path = dir.path().join(name);
            std::fs::write(&path, bytes).unwrap();
            assert!(matches!(read_text(&path), FileReply::Refused { .. }));
        }
        assert!(matches!(read_text(dir.path()), FileReply::Refused { .. }));
        assert!(matches!(
            read_text(Path::new("relative")),
            FileReply::Refused { .. }
        ));
    }
}
