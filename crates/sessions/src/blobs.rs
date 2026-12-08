//! The images a session's prompts carry, kept in a folder beside the
//! session's other files, `<id>.blobs`, each named by the SHA-256 of its
//! bytes and the extension its type takes. Only the images of a session that
//! is recorded are stored or read, and only by a name of that shape, so the
//! stream reaches nothing else on the machine.

use std::fs::File;
use std::io::{self, Write};
use std::path::{Path, PathBuf};

use adroit_protocol::blob::MAX_BLOB;
use sha2::{Digest, Sha256};
use tempfile::NamedTempFile;

/// The image types stored, and the extension each is named with.
const TYPES: [(&str, &str); 4] = [
    ("image/png", "png"),
    ("image/jpeg", "jpg"),
    ("image/gif", "gif"),
    ("image/webp", "webp"),
];

pub struct Blobs {
    /// The sessions folder.
    pub dir: PathBuf,
}

/// An image being stored, kept apart until all of it arrived.
pub struct Upload {
    file: NamedTempFile,
    hash: Sha256,
    folder: PathBuf,
    extension: &'static str,
    size: u64,
    written: u64,
}

/// An image stored: its name, and the path it lies at.
#[derive(Debug, PartialEq, Eq)]
pub struct Stored {
    pub name: String,
    pub path: PathBuf,
}

impl Blobs {
    /// Begins storing an image of `size` bytes of type `mime_type` as one of
    /// `session`'s; refused, with why in words for the user, when it cannot
    /// be.
    pub fn put(&self, session: &str, mime_type: &str, size: u64) -> Result<Upload, String> {
        let folder = self.folder(session)?;
        let Some(extension) = extension(mime_type) else {
            return Err(format!("{mime_type} is not an image type that is kept"));
        };
        if size > MAX_BLOB {
            return Err(format!(
                "the image is {size} bytes, more than the {MAX_BLOB} kept"
            ));
        }
        let failed = |e: io::Error| format!("the image could not be stored: {e}");
        std::fs::create_dir_all(&folder).map_err(failed)?;
        Ok(Upload {
            file: NamedTempFile::new_in(&folder).map_err(failed)?,
            hash: Sha256::new(),
            folder,
            extension,
            size,
            written: 0,
        })
    }

    /// Opens the image `session` holds under `name`, with its type and size.
    pub fn get(&self, session: &str, name: &str) -> Result<(String, u64, File), String> {
        let folder = self.folder(session)?;
        let mime_type = name_type(name).ok_or_else(|| format!("{name} names no image"))?;
        let file = File::open(folder.join(name))
            .map_err(|_| format!("session {session} holds no image {name}"))?;
        let size = file
            .metadata()
            .map_err(|e| format!("the image could not be read: {e}"))?
            .len();
        Ok((mime_type.to_string(), size, file))
    }

    /// The folder `session`'s images lie in, once it is known to be recorded.
    fn folder(&self, session: &str) -> Result<PathBuf, String> {
        let resolved =
            crate::codes::resolve(&self.dir, session).map_err(|error| error.to_string())?;
        let session = resolved.as_deref().unwrap_or(session);
        // A session id is a UUID's hex; anything else could step outside the
        // sessions folder.
        let recorded = !session.is_empty()
            && session
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-')
            && self.dir.join(format!("{session}.json")).is_file();
        if !recorded {
            return Err(format!("there is no session {session}"));
        }
        Ok(self.dir.join(format!("{session}.blobs")))
    }
}

impl Upload {
    /// Adds the next of the image's bytes.
    pub fn write(&mut self, bytes: &[u8]) -> Result<(), String> {
        self.written += bytes.len() as u64;
        if self.written > self.size {
            return Err(format!("more than the {} bytes said came", self.size));
        }
        self.hash.update(bytes);
        self.file
            .write_all(bytes)
            .map_err(|e| format!("the image could not be stored: {e}"))
    }

    /// Keeps the image, once all its bytes came.
    pub fn finish(self) -> Result<Stored, String> {
        if self.written != self.size {
            return Err(format!(
                "{} of the {} bytes said came",
                self.written, self.size
            ));
        }
        let name = format!("{}.{}", hex::encode(self.hash.finalize()), self.extension);
        let path = self.folder.join(&name);
        self.file
            .persist(&path)
            .map_err(|e| format!("the image could not be stored: {}", e.error))?;
        Ok(Stored { name, path })
    }
}

fn extension(mime_type: &str) -> Option<&'static str> {
    TYPES
        .iter()
        .find(|(t, _)| *t == mime_type)
        .map(|(_, extension)| *extension)
}

/// The type of the image `name` names, when it is a name an image is stored
/// under.
fn name_type(name: &str) -> Option<&'static str> {
    let (hash, extension) = name.split_once('.')?;
    let hashed = hash.len() == 64 && hash.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    if !hashed {
        return None;
    }
    TYPES.iter().find(|(_, e)| *e == extension).map(|(t, _)| *t)
}

/// The `file:` URI of `path`, each byte outside the unreserved set escaped.
pub fn file_uri(path: &Path) -> String {
    let mut uri = String::from("file://");
    for &byte in path.to_string_lossy().as_bytes() {
        if byte.is_ascii_alphanumeric() || b"/-._~".contains(&byte) {
            uri.push(byte as char);
        } else {
            uri.push_str(&format!("%{byte:02X}"));
        }
    }
    uri
}

#[cfg(test)]
mod tests {
    use tempfile::TempDir;

    use std::io::Read;

    use super::*;

    fn read_all(mut file: File) -> Vec<u8> {
        let mut bytes = Vec::new();
        file.read_to_end(&mut bytes).unwrap();
        bytes
    }

    #[test]
    fn images_can_be_written_by_code_and_read_by_the_full_session_id() {
        let (blobs, _dir) = blobs();
        let code = crate::codes::assign(&blobs.dir, "s1", None).unwrap();
        let mut upload = blobs.put(&code, "image/png", 3).unwrap();
        upload.write(b"png").unwrap();
        let stored = upload.finish().unwrap();
        assert_eq!(read_all(blobs.get("s1", &stored.name).unwrap().2), b"png");
        assert_eq!(read_all(blobs.get(&code, &stored.name).unwrap().2), b"png");
    }

    fn blobs() -> (Blobs, TempDir) {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("s1.json"), "{}").unwrap();
        (
            Blobs {
                dir: dir.path().to_path_buf(),
            },
            dir,
        )
    }

    fn store(blobs: &Blobs, bytes: &[u8]) -> Stored {
        let mut upload = blobs.put("s1", "image/png", bytes.len() as u64).unwrap();
        for piece in bytes.chunks(3) {
            upload.write(piece).unwrap();
        }
        upload.finish().unwrap()
    }

    #[test]
    fn a_stored_image_is_named_by_its_hash_and_read_back_as_it_was() {
        let (blobs, _dir) = blobs();

        let stored = store(&blobs, b"a picture");

        assert_eq!(
            stored.name,
            format!("{}.png", hex::encode(Sha256::digest(b"a picture")))
        );
        assert_eq!(stored.path, blobs.dir.join("s1.blobs").join(&stored.name));
        let (mime_type, size, file) = blobs.get("s1", &stored.name).unwrap();
        assert_eq!((mime_type.as_str(), size), ("image/png", 9));
        assert_eq!(read_all(file), b"a picture");
    }

    #[test]
    fn the_same_image_stored_twice_is_one_file() {
        let (blobs, _dir) = blobs();

        let first = store(&blobs, b"a picture");
        let second = store(&blobs, b"a picture");

        assert_eq!(first, second);
        assert_eq!(
            std::fs::read_dir(blobs.dir.join("s1.blobs"))
                .unwrap()
                .count(),
            1
        );
    }

    #[test]
    fn an_image_of_a_session_not_recorded_is_refused() {
        let (blobs, _dir) = blobs();

        for session in ["s2", "", "../s1", "s1/.."] {
            assert!(blobs.put(session, "image/png", 1).is_err(), "{session:?}");
            assert!(blobs.get(session, "x.png").is_err(), "{session:?}");
        }
    }

    #[test]
    fn a_type_that_is_not_an_image_kept_is_refused() {
        let (blobs, _dir) = blobs();

        let refusal = blobs.put("s1", "text/html", 1).err().unwrap();

        assert!(refusal.contains("text/html"), "{refusal}");
    }

    #[test]
    fn an_image_larger_than_is_kept_is_refused() {
        let (blobs, _dir) = blobs();

        assert!(blobs.put("s1", "image/png", MAX_BLOB + 1).is_err());
    }

    #[test]
    fn more_or_fewer_bytes_than_said_store_nothing() {
        let (blobs, _dir) = blobs();
        let mut more = blobs.put("s1", "image/png", 2).unwrap();
        let fewer = blobs.put("s1", "image/png", 2).unwrap();

        assert!(more.write(b"abc").is_err());
        assert!(fewer.finish().is_err());

        drop(more);
        assert_eq!(
            std::fs::read_dir(blobs.dir.join("s1.blobs"))
                .unwrap()
                .count(),
            0
        );
    }

    #[test]
    fn only_a_name_an_image_is_stored_under_is_read() {
        let (blobs, _dir) = blobs();
        std::fs::write(blobs.dir.join("s1.jsonl"), "the log").unwrap();

        for name in [
            "../s1.jsonl",
            "s1.jsonl",
            "x.png",
            &format!("{}.html", "a".repeat(64)),
        ] {
            assert!(blobs.get("s1", name).is_err(), "{name}");
        }
    }

    #[test]
    fn a_file_uri_escapes_what_a_uri_cannot_hold() {
        assert_eq!(
            file_uri(Path::new("/state/a b/é.png")),
            "file:///state/a%20b/%C3%A9.png"
        );
    }
}
