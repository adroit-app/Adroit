//! The settings file, as a window's change to an extension's settings is
//! written into it: what else it holds, comments too, is kept as it is.

use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;

use adroit_server::settings::KeepSettings;
use serde_json::Value;
use toml_edit::{DocumentMut, Item, Table};

/// The settings file at `path`.
pub struct SettingsFile {
    path: PathBuf,
    /// Held while the file is read and written again, so that two changes
    /// at once do not lose one.
    writing: Mutex<()>,
}

impl SettingsFile {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            writing: Mutex::new(()),
        }
    }
}

impl adroit_server::places::Source for SettingsFile {
    fn scratch(&self) -> Result<Option<PathBuf>, String> {
        let _writing = self.writing.lock().map_err(|error| error.to_string())?;
        crate::settings::load(&self.path)?.scratch_path(std::env::home_dir().as_deref())
    }
    fn read(&self) -> Result<adroit_server::places::Places, String> {
        let _writing = self.writing.lock().map_err(|error| error.to_string())?;
        let picker = crate::settings::load(&self.path)?.picker;
        Ok(adroit_server::places::Places {
            roots: picker.root_paths(std::env::home_dir().as_deref())?,
            ghq: picker.ghq,
        })
    }
}

impl KeepSettings for SettingsFile {
    fn keep(&self, extension: &str, key: &str, value: &Value) -> Result<(), String> {
        let _writing = self.writing.lock().map_err(|e| e.to_string())?;
        let shown = self.path.display();
        // Written where a link leads, so a settings file kept elsewhere and
        // linked here stays the one written.
        let path = std::fs::canonicalize(&self.path)
            .or_else(|_| {
                let led = std::fs::read_link(&self.path)?;
                Ok::<_, std::io::Error>(self.path.parent().map_or(led.clone(), |at| at.join(led)))
            })
            .unwrap_or_else(|_| self.path.clone());
        let text = match std::fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(e) => return Err(format!("cannot read {shown}: {e}")),
        };
        let mut document: DocumentMut = text
            .parse()
            .map_err(|e| format!("{shown} does not read: {e}"))?;
        let table = |item: &mut Item| -> Result<(), String> {
            if item.is_none() {
                let mut made = Table::new();
                made.set_implicit(true);
                *item = Item::Table(made);
            }
            item.is_table_like()
                .then_some(())
                .ok_or_else(|| format!("{shown}: a setting's place holds something else"))
        };
        let extensions = &mut document["extensions"];
        table(extensions)?;
        let own = &mut extensions[extension];
        table(own)?;
        own[key] = Item::Value(toml_value(value)?);
        // Written beside it and moved over it, so a machine that stops
        // halfway leaves the file as it was.
        if let Some(folder) = path.parent() {
            std::fs::create_dir_all(folder)
                .map_err(|e| format!("cannot make {}: {e}", folder.display()))?;
        }
        let written = path.with_extension("toml.new");
        // Given the file's permissions before anything is written to it, as
        // they may keep what it holds private.
        let permissions = std::fs::metadata(&path).map(|m| m.permissions()).ok();
        let write = || -> std::io::Result<()> {
            // Made afresh, so that nothing already at its name is written through.
            match std::fs::remove_file(&written) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
                _ => {}
            }
            let mut file = std::fs::File::create_new(&written)?;
            if let Some(permissions) = permissions {
                file.set_permissions(permissions)?;
            }
            file.write_all(document.to_string().as_bytes())?;
            std::fs::rename(&written, &path)
        };
        write().map_err(|e| format!("cannot write {shown}: {e}"))
    }
}

fn toml_value(value: &Value) -> Result<toml_edit::Value, String> {
    match value {
        Value::Bool(b) => Ok((*b).into()),
        Value::String(s) => Ok(s.as_str().into()),
        Value::Number(n) if n.is_f64() => Ok(n.as_f64().unwrap_or_default().into()),
        Value::Number(n) => n
            .as_i64()
            .map(Into::into)
            .ok_or_else(|| format!("{n} is no number a settings file holds")),
        other => Err(format!("{other} is no value a setting takes")),
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn scratch_reads_the_current_setting_without_creating_or_rewriting_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        let source = SettingsFile::new(&path);
        for name in ["first", "second"] {
            let scratch = dir.path().join(name);
            let text = format!(
                "# User's comment\nscratch_dir = {:?}\n",
                scratch.display().to_string()
            );
            std::fs::write(&path, &text).unwrap();
            assert_eq!(
                adroit_server::places::Source::scratch(&source).unwrap(),
                Some(scratch.clone())
            );
            assert!(!scratch.exists());
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        }
    }

    #[test]
    fn picker_sources_read_the_current_file_without_rewriting_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        let file = SettingsFile::new(&path);
        for root in ["/work/first", "/work/second"] {
            let text = format!("# User's comment\n[picker]\nghq = false\nroots = [{root:?}]\n");
            std::fs::write(&path, &text).unwrap();
            let sources = adroit_server::places::Source::read(&file).unwrap();
            assert_eq!(sources.roots, [PathBuf::from(root)]);
            assert!(!sources.ghq);
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        }
    }

    #[test]
    fn a_setting_is_written_into_its_extension_s_table_leaving_the_rest_as_it_was() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        let before = "# mine\n[sessions]\nkept_days = 7 # a week\n\n[extensions.\"me.load\"]\nunit = \"GB\"\n";
        std::fs::write(&path, before).unwrap();
        let file = SettingsFile::new(&path);

        file.keep("me.load", "unit", &json!("GiB")).unwrap();
        file.keep("me.load", "every", &json!(10)).unwrap();
        file.keep("adroit.resources", "enabled", &json!(false))
            .unwrap();

        let after = std::fs::read_to_string(&path).unwrap();
        assert!(
            after.starts_with("# mine\n[sessions]\nkept_days = 7 # a week\n"),
            "{after}"
        );
        let read: toml::Table = after.parse().unwrap();
        assert_eq!(read["extensions"]["me.load"]["unit"].as_str(), Some("GiB"));
        assert_eq!(
            read["extensions"]["me.load"]["every"].as_integer(),
            Some(10)
        );
        assert_eq!(
            read["extensions"]["adroit.resources"]["enabled"].as_bool(),
            Some(false)
        );
    }

    #[test]
    fn a_missing_file_is_made_and_a_value_no_setting_takes_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("adroit-next").join("settings.toml");
        let file = SettingsFile::new(&path);

        file.keep("me.load", "ratio", &json!(0.5)).unwrap();
        let refused = file.keep("me.load", "list", &json!([1]));
        let too_large = file.keep("me.load", "count", &json!(u64::MAX));

        let read: toml::Table = std::fs::read_to_string(&path).unwrap().parse().unwrap();
        assert_eq!(read["extensions"]["me.load"]["ratio"].as_float(), Some(0.5));
        assert!(refused.is_err());
        assert!(too_large.is_err());
    }

    #[test]
    #[cfg(unix)]
    fn a_linked_file_is_written_where_it_leads() {
        let dir = tempfile::tempdir().unwrap();
        let real = dir.path().join("dotfiles.toml");
        let link = dir.path().join("settings.toml");
        std::fs::write(&real, "# mine\n").unwrap();
        std::os::unix::fs::symlink(&real, &link).unwrap();

        SettingsFile::new(&link)
            .keep("me.load", "unit", &json!("GiB"))
            .unwrap();

        assert!(std::fs::symlink_metadata(&link).unwrap().is_symlink());
        assert!(std::fs::read_to_string(&real).unwrap().contains("GiB"));
    }

    #[test]
    #[cfg(unix)]
    fn a_link_to_a_file_not_made_yet_is_written_where_it_leads() {
        let dir = tempfile::tempdir().unwrap();
        let link = dir.path().join("settings.toml");
        std::os::unix::fs::symlink("dotfiles.toml", &link).unwrap();

        SettingsFile::new(&link)
            .keep("me.load", "unit", &json!("GiB"))
            .unwrap();

        assert!(std::fs::symlink_metadata(&link).unwrap().is_symlink());
        let real = dir.path().join("dotfiles.toml");
        assert!(std::fs::read_to_string(real).unwrap().contains("GiB"));
    }

    #[test]
    #[cfg(unix)]
    fn the_file_keeps_its_permissions() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o600)).unwrap();

        SettingsFile::new(&path)
            .keep("me.load", "unit", &json!("GiB"))
            .unwrap();

        let mode = std::fs::metadata(&path).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o600);
    }
}
