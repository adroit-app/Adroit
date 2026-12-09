//! The machine's scratch folder, made only when it is used.

use std::os::unix::fs::DirBuilderExt;
use std::{path::PathBuf, sync::Arc};

#[derive(Clone)]
pub(crate) struct Scratch {
    default: Option<PathBuf>,
    source: Option<Arc<dyn crate::places::Source>>,
}

impl Scratch {
    pub(crate) fn new(
        default: Option<PathBuf>,
        source: Option<Arc<dyn crate::places::Source>>,
    ) -> Self {
        Self { default, source }
    }

    pub(crate) async fn directory(&self, create: bool) -> Result<String, String> {
        let scratch = self.clone();
        tokio::task::spawn_blocking(move || scratch.folder(create))
            .await
            .map_err(|e| e.to_string())?
    }

    fn folder(&self, create: bool) -> Result<String, String> {
        let configured = self
            .source
            .as_ref()
            .map(|source| source.scratch())
            .transpose()?
            .flatten();
        let path = configured
            .or_else(|| self.default.clone())
            .ok_or("the machine has no scratch folder; set scratch_dir")?;
        let text = path.to_str().ok_or("the scratch folder is not UTF-8")?;
        if !path.is_absolute() || text.contains('\0') {
            return Err("the scratch folder must be an absolute path without NUL".into());
        }
        let path = adroit_files::normalize(&path);
        if create {
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(&path)
                .map_err(|e| format!("could not create scratch: {e}"))?;
        }
        match std::fs::metadata(&path) {
            Ok(meta) if meta.is_dir() => path
                .canonicalize()
                .map_err(|e| e.to_string())?
                .into_os_string()
                .into_string()
                .map_err(|_| "the scratch folder is not UTF-8".into()),
            Ok(_) => Err("the scratch path is not a folder".into()),
            Err(e) if !create && e.kind() == std::io::ErrorKind::NotFound => path
                .into_os_string()
                .into_string()
                .map_err(|_| "the scratch folder is not UTF-8".into()),
            Err(e) => Err(format!("could not read scratch: {e}")),
        }
    }
}

impl adroit_files::scratch::Source for Scratch {
    fn read(&self) -> Result<adroit_files::scratch::Scratch, String> {
        let mut temporary = vec![std::env::temp_dir(), PathBuf::from("/tmp")];
        temporary.retain(|path| path.is_absolute());
        temporary.sort();
        temporary.dedup();
        Ok(adroit_files::scratch::Scratch {
            root: self.folder(false)?.into(),
            temporary,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    #[test]
    fn looking_up_scratch_creates_nothing_and_first_use_creates_a_private_folder() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("data/scratch");
        let scratch = Scratch::new(Some(path.clone()), None);
        assert_eq!(
            std::path::PathBuf::from(scratch.folder(false).unwrap()),
            path
        );
        assert!(!path.exists());
        assert_eq!(
            std::path::PathBuf::from(scratch.folder(true).unwrap()),
            path.canonicalize().unwrap()
        );
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o700
        );
    }

    #[test]
    fn existing_work_is_kept_and_a_new_setting_is_read_on_each_use() {
        struct Configured(std::sync::Mutex<std::path::PathBuf>);
        impl crate::places::Source for Configured {
            fn read(&self) -> Result<crate::places::Places, String> {
                Ok(Default::default())
            }
            fn scratch(&self) -> Result<Option<std::path::PathBuf>, String> {
                Ok(Some(self.0.lock().unwrap().clone()))
            }
        }
        let dir = tempfile::tempdir().unwrap();
        let first = dir.path().join("first");
        let second = dir.path().join("second");
        std::fs::create_dir(&first).unwrap();
        std::fs::set_permissions(&first, std::fs::Permissions::from_mode(0o750)).unwrap();
        std::fs::write(first.join("notes"), "keep me").unwrap();
        let source = std::sync::Arc::new(Configured(std::sync::Mutex::new(first.clone())));
        let scratch = Scratch::new(None, Some(source.clone()));
        assert_eq!(
            std::path::PathBuf::from(scratch.folder(true).unwrap()),
            first.canonicalize().unwrap()
        );
        assert_eq!(
            std::fs::read_to_string(first.join("notes")).unwrap(),
            "keep me"
        );
        assert_eq!(
            std::fs::metadata(&first).unwrap().permissions().mode() & 0o777,
            0o750
        );
        *source.0.lock().unwrap() = second.clone();
        assert_eq!(
            std::path::PathBuf::from(scratch.folder(false).unwrap()),
            second
        );
        assert!(!second.exists());
        assert!(
            Scratch::new(Some("relative".into()), None)
                .folder(true)
                .is_err()
        );
        assert!(Scratch::new(None, None).folder(false).is_err());
    }
}
