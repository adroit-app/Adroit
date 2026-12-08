//! A private adapter checkpoint bound to one position in the host's log.

use std::io::{self, Read};
use std::path::Path;

use serde::{Deserialize, Serialize};

const MAX_TOKEN_BYTES: usize = 8 << 20;
const MAX_FILE_BYTES: u64 = 64 << 20;

#[derive(Serialize, Deserialize)]
pub struct Checkpoint {
    version: u32,
    session: String,
    through: u64,
    checkpoint: String,
}

impl std::fmt::Debug for Checkpoint {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Checkpoint")
            .field("session", &self.session)
            .field("through", &self.through)
            .field("checkpoint", &"<opaque>")
            .finish()
    }
}

impl Checkpoint {
    pub fn new(session: String, through: u64, checkpoint: String) -> io::Result<Self> {
        if session.is_empty()
            || session.len() > 1024
            || checkpoint.is_empty()
            || checkpoint.len() > MAX_TOKEN_BYTES
        {
            return Err(io::Error::other(
                "the session checkpoint is empty or too large",
            ));
        }
        Ok(Self {
            version: 1,
            session,
            through,
            checkpoint,
        })
    }

    pub fn token(&self) -> &str {
        &self.checkpoint
    }

    pub fn validate(&self, session: Option<&str>, through: u64) -> io::Result<()> {
        if session != Some(&self.session) || through != self.through {
            return Err(io::Error::other(
                "the checkpoint belongs to another session or log position",
            ));
        }
        Ok(())
    }

    pub(crate) fn position(&self) -> u64 {
        self.through
    }

    pub(crate) fn validate_log(
        &self,
        session: Option<&str>,
        log: &crate::log::Log,
    ) -> io::Result<()> {
        if session != Some(&self.session) || !log.accepts_checkpoint(self.through) {
            return Err(io::Error::other(
                "the checkpoint belongs to another session or log position",
            ));
        }
        Ok(())
    }

    pub fn read(path: &Path) -> io::Result<Self> {
        let mut bytes = Vec::new();
        std::fs::File::open(path)?
            .take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut bytes)?;
        if bytes.len() as u64 > MAX_FILE_BYTES {
            return Err(io::Error::other("the session checkpoint file is too large"));
        }
        let saved: Self = serde_json::from_slice(&bytes)?;
        if saved.version != 1 {
            return Err(io::Error::other(
                "the session checkpoint version is unsupported",
            ));
        }
        Self::new(saved.session, saved.through, saved.checkpoint)
    }

    pub fn write(&self, path: &Path) -> io::Result<()> {
        crate::metadata::write(path, self)?;
        std::fs::File::open(
            path.parent()
                .filter(|parent| !parent.as_os_str().is_empty())
                .unwrap_or(Path::new(".")),
        )?
        .sync_all()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn saved_checkpoints_are_private_opaque_and_bound_to_the_native_session_and_log() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("checkpoint.json");
        let saved = Checkpoint::new("native".into(), 17, "opaque-secret".into()).unwrap();
        assert!(!format!("{saved:?}").contains("opaque-secret"));
        saved.write(&path).unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let saved = Checkpoint::read(&path).unwrap();
        assert_eq!(saved.token(), "opaque-secret");
        assert!(saved.validate(Some("native"), 17).is_ok());
        assert!(saved.validate(None, 17).is_err());
        assert!(saved.validate(Some("another"), 17).is_err());
        assert!(saved.validate(Some("native"), 16).is_err());
        assert!(saved.validate(Some("native"), 18).is_err());
    }

    #[test]
    fn oversized_checkpoints_are_rejected_before_they_can_start_an_agent() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("checkpoint.json");
        let file = std::fs::File::create(&path).unwrap();
        file.set_len(MAX_FILE_BYTES + 1).unwrap();
        assert!(Checkpoint::read(&path).is_err());
        assert!(Checkpoint::new("native".into(), 0, String::new()).is_err());
    }
}
