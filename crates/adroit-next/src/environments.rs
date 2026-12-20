//! The machine's environments as its settings files keep them: the default
//! one's file lists the others, and each other's own file is in
//! `environments/<id>/` beside it.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use adroit_protocol::environments::{DEFAULT, Environment, check_id};
use adroit_server::environments::{Opening, Store, Variables};
use toml_edit::{ArrayOfTables, DocumentMut, Item, Table};

use crate::kept_settings::SettingsFile;

/// What an environment is called when its entry names nothing.
const DEFAULT_NAME: &str = "Default";

pub struct EnvironmentFiles {
    /// The default environment's settings file, which lists the others.
    file: Arc<SettingsFile>,
    /// The program session hosts and bundled extensions run from.
    program: PathBuf,
    /// The folder scratch folders are in, where the machine names one.
    data: Option<PathBuf>,
}

impl EnvironmentFiles {
    pub fn new(file: Arc<SettingsFile>, program: PathBuf, data: Option<PathBuf>) -> Self {
        Self {
            file,
            program,
            data,
        }
    }

    /// The folder the settings of `id` are in.
    fn folder(&self, id: &str) -> PathBuf {
        let beside = self.file.path().parent().unwrap_or(Path::new(""));
        match id {
            DEFAULT => beside.to_path_buf(),
            id => beside.join("environments").join(id),
        }
    }

    fn scratch(&self, id: &str) -> Option<PathBuf> {
        let data = self.data.as_ref()?;
        Some(match id {
            DEFAULT => data.join("scratch"),
            id => data.join("environments").join(id).join("scratch"),
        })
    }
}

impl Store for EnvironmentFiles {
    fn list(&self) -> Result<Vec<Environment>, String> {
        let entries = crate::settings::load(self.file.path())?.environments;
        let mut listed = vec![Environment {
            id: DEFAULT.into(),
            name: DEFAULT_NAME.into(),
            problem: None,
        }];
        for entry in entries {
            let name = entry.name.filter(|name| !name.trim().is_empty());
            if entry.id == DEFAULT {
                listed[0].name = name.unwrap_or_else(|| DEFAULT_NAME.into());
                continue;
            }
            if listed.iter().any(|one| one.id == entry.id) {
                return Err(format!(
                    "{}: environments: {} is listed twice",
                    self.file.path().display(),
                    entry.id
                ));
            }
            listed.push(Environment {
                problem: check_id(&entry.id).err(),
                name: name.unwrap_or_else(|| entry.id.clone()),
                id: entry.id,
            });
        }
        Ok(listed)
    }

    fn open(&self, id: &str, state: &Path) -> Result<Opening, String> {
        let folder = self.folder(id);
        let file = match id {
            DEFAULT => self.file.clone(),
            _ => Arc::new(SettingsFile::new(folder.join("settings.toml"))),
        };
        let settings = crate::settings::load(file.path())?;
        let mut host = vec![
            self.program.display().to_string(),
            "session-host".into(),
            "--request-settings-source".into(),
            crate::settings::request_source(state).display().to_string(),
        ];
        if settings.keep_awake {
            host.push("--keep-awake".into());
        }
        if settings.sessions.idle_seconds > 0 {
            host.push(format!(
                "--checkpoint-after-seconds={}",
                settings.sessions.idle_seconds
            ));
            host.push("--hibernate".into());
        }
        Ok(Opening {
            profile_source: Some(file.clone()),
            profile_settings: Some(file.clone()),
            default_profile: settings.default_profile,
            scratch: self.scratch(id),
            host,
            agents: settings.agents,
            max_entry: settings.sessions.max_entry,
            sessions_kept: std::time::Duration::from_secs(
                settings.sessions.kept_days.saturating_mul(24 * 60 * 60),
            ),
            extensions: crate::extensions::turned_on(&settings.extensions, &folder, &self.program)?,
            places: Some(file.clone()),
            requests: Some(file.clone()),
            variables: Some(file.clone()),
            keep_extensions: Some(Arc::new(crate::extensions::Installed {
                file: file.clone(),
                folder: folder.clone(),
                program: self.program.clone(),
                dir: state.join("extensions"),
            })),
            keep_settings: Some(file),
        })
    }

    fn add(&self, id: &str, name: Option<&str>) -> Result<(), String> {
        self.file.edit(|document| {
            let mut entry = Table::new();
            entry["id"] = toml_edit::value(id);
            if let Some(name) = name {
                entry["name"] = toml_edit::value(name);
            }
            entries(document)?.push(entry);
            Ok(())
        })
    }

    fn rename(&self, id: &str, name: &str) -> Result<(), String> {
        self.file.edit(|document| {
            let entries = entries(document)?;
            if let Some(entry) = entries.iter_mut().find(|entry| is(entry, id)) {
                entry["name"] = toml_edit::value(name);
                return Ok(());
            }
            if id != DEFAULT {
                return Err(format!("this machine holds no environment {id}"));
            }
            let mut entry = Table::new();
            entry["id"] = toml_edit::value(id);
            entry["name"] = toml_edit::value(name);
            entries.push(entry);
            Ok(())
        })
    }

    fn delete(&self, id: &str) -> Result<(), String> {
        check_id(id)?;
        if id == DEFAULT {
            return Err("the default environment cannot be deleted".into());
        }
        self.file.edit(|document| {
            entries(document)?.retain(|entry| !is(entry, id));
            Ok(())
        })?;
        let folder = self.folder(id);
        match std::fs::remove_dir_all(&folder) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(format!(
                "the environment is off the list, but {} could not be deleted: {error}",
                folder.display()
            )),
            _ => Ok(()),
        }
    }
}

impl Variables for SettingsFile {
    fn read(&self) -> Result<Vec<(String, String)>, String> {
        Ok(self.load()?.env.into_iter().collect())
    }
}

fn is(entry: &Table, id: &str) -> bool {
    entry.get("id").and_then(Item::as_str) == Some(id)
}

/// The `environments` list, as an array of tables however the file wrote it.
fn entries(document: &mut DocumentMut) -> Result<&mut ArrayOfTables, String> {
    crate::kept_settings::tables(document, "environments")
        .ok_or_else(|| "environments in the settings file is not a list of tables".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(dir: &Path, text: &str) -> EnvironmentFiles {
        let path = dir.join("settings.toml");
        std::fs::write(&path, text).unwrap();
        EnvironmentFiles::new(
            Arc::new(SettingsFile::new(path)),
            "/hosts/adroit-next".into(),
            Some("/data/adroit-next".into()),
        )
    }

    fn listed(files: &EnvironmentFiles) -> Vec<(String, String)> {
        files
            .list()
            .unwrap()
            .into_iter()
            .map(|one| (one.id, one.name))
            .collect()
    }

    fn pairs(pairs: &[(&str, &str)]) -> Vec<(String, String)> {
        pairs
            .iter()
            .map(|(id, name)| (id.to_string(), name.to_string()))
            .collect()
    }

    #[test]
    fn the_default_environment_is_listed_first_whether_or_not_the_file_names_it() {
        let dir = tempfile::tempdir().unwrap();

        let none = listed(&files(dir.path(), ""));
        let named = listed(&files(
            dir.path(),
            "[[environments]]\nid = \"work\"\n\n[[environments]]\nid = \"default\"\nname = \"Home\"\n",
        ));

        assert_eq!(none, pairs(&[("default", "Default")]));
        assert_eq!(named, pairs(&[("default", "Home"), ("work", "work")]));
    }

    #[test]
    fn an_entry_whose_id_cannot_be_one_says_so_and_one_listed_twice_is_refused() {
        let dir = tempfile::tempdir().unwrap();

        let misspelt = files(dir.path(), "[[environments]]\nid = \"../x\"\n")
            .list()
            .unwrap();
        let twice = files(
            dir.path(),
            "environments = [{ id = \"work\" }, { id = \"work\" }]\n",
        )
        .list();

        assert!(misspelt[1].problem.is_some());
        assert!(twice.is_err_and(|why| why.contains("work")));
    }

    #[test]
    fn changes_to_the_list_are_written_leaving_the_rest_of_the_file() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(dir.path(), "# mine\nkeep_awake = false\n");

        files.add("work", Some("Work")).unwrap();
        files.add("play", None).unwrap();
        files.rename("work", "Office").unwrap();
        files.rename("default", "Home").unwrap();

        assert_eq!(
            listed(&files),
            pairs(&[("default", "Home"), ("work", "Office"), ("play", "play")])
        );
        files.delete("work").unwrap();
        assert_eq!(
            listed(&files),
            pairs(&[("default", "Home"), ("play", "play")])
        );
        let text = std::fs::read_to_string(dir.path().join("settings.toml")).unwrap();
        assert!(text.contains("# mine\nkeep_awake = false\n"), "{text}");
        assert!(files.rename("work", "Again").is_err());
        assert!(files.delete("default").is_err());
    }

    #[test]
    fn an_environment_opens_with_the_settings_and_folders_of_its_own() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(
            dir.path(),
            "[sessions]\nkept_days = 1\n[env]\nACCOUNT = \"home\"\n",
        );
        let own = dir.path().join("environments/work");
        std::fs::create_dir_all(&own).unwrap();
        std::fs::write(
            own.join("settings.toml"),
            "[sessions]\nkept_days = 2\n[env]\nACCOUNT = \"work\"\n",
        )
        .unwrap();
        let days = |opening: &Opening| opening.sessions_kept.as_secs() / (24 * 60 * 60);
        let env = |opening: &Opening| opening.variables.as_ref().unwrap().read().unwrap();

        let home = files.open(DEFAULT, Path::new("/state")).unwrap();
        let work = files.open("work", Path::new("/state/e/work")).unwrap();
        let fresh = files.open("fresh", Path::new("/state/e/fresh")).unwrap();

        assert_eq!((days(&home), days(&work), days(&fresh)), (1, 2, 30));
        assert_eq!(env(&home), pairs(&[("ACCOUNT", "home")]));
        assert_eq!(env(&work), pairs(&[("ACCOUNT", "work")]));
        assert_eq!(env(&fresh), []);
        assert_eq!(home.scratch, Some("/data/adroit-next/scratch".into()));
        assert_eq!(
            work.scratch,
            Some("/data/adroit-next/environments/work/scratch".into())
        );
        assert!(
            work.host
                .contains(&"/state/e/work/request-settings.json".to_string()),
            "{:?}",
            work.host
        );
    }

    #[test]
    fn deleting_one_takes_its_settings_with_it() {
        let dir = tempfile::tempdir().unwrap();
        let files = files(dir.path(), "[[environments]]\nid = \"work\"\n");
        let own = dir.path().join("environments/work");
        std::fs::create_dir_all(&own).unwrap();
        std::fs::write(own.join("settings.toml"), "").unwrap();

        files.delete("work").unwrap();

        assert!(!own.exists());
        assert!(dir.path().join("settings.toml").exists());
    }
}
