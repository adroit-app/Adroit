//! Profile edits share the settings file's serialization and atomic replacement.
use super::SettingsFile;
use adroit_protocol::profiles::{Catalog, Edit, Profile};
use adroit_server::profiles::Store;
use adroit_sessions::sessions::Agent;
use serde_json::Value;
use toml_edit::{DocumentMut, Item, Table};

const UNAVAILABLE: &str = "the profile settings could not be read";
const STALE: &str = "the profiles changed; reload them before saving";
const INVALID: &str = "the profile definition is invalid";
const UNKNOWN: &str = "the profile is not configured";

fn catalog(text: &str, path: &std::path::Path) -> Result<Catalog, String> {
    let raw: crate::settings::Settings = toml::from_str(text).map_err(|_| UNAVAILABLE)?;
    let resolved = crate::settings::parse(text, path).map_err(|_| UNAVAILABLE)?;
    let raw = adroit_sessions::profiles::Catalog {
        agents: raw.agents,
        default_profile: raw.default_profile,
    };
    Ok(Catalog {
        revision: raw.revision(),
        default_profile: raw.default_profile.clone(),
        profiles: raw
            .agents
            .iter()
            .map(|(id, agent)| Profile {
                id: id.clone(),
                definition: serde_json::to_value(agent).expect("serializable profile"),
                revision: adroit_sessions::profiles::revision(id, &resolved.agents[id]),
            })
            .collect(),
    })
}

fn table(item: &mut Item) -> Result<&mut Table, String> {
    if let Some(inline) = item.as_inline_table().cloned() {
        *item = Item::Table(inline.into_table());
    }
    if item.is_none() {
        *item = Item::Table(Table::new());
    }
    item.as_table_mut().ok_or_else(|| INVALID.into())
}

fn value(value: &Value) -> Result<toml_edit::Value, String> {
    match value {
        Value::Array(values) => {
            let mut array = toml_edit::Array::new();
            for entry in values {
                array.push(self::value(entry)?);
            }
            Ok(array.into())
        }
        other => super::toml_value(other).map_err(|_| INVALID.into()),
    }
}

fn put(
    document: &mut DocumentMut,
    id: &str,
    definition: &Value,
    previous: Option<&Value>,
) -> Result<(), String> {
    let fields = definition.as_object().ok_or(INVALID)?;
    let agents = table(&mut document["agents"])?;
    let profile = table(agents.entry(id).or_insert(Item::None))?;
    let removed: Vec<_> = profile
        .iter()
        .filter(|(key, _)| fields.get(*key).is_none_or(Value::is_null))
        .map(|(key, _)| key.to_string())
        .collect();
    for key in removed {
        profile.remove(&key);
    }
    for (key, new) in fields {
        if new.is_null() || previous.and_then(|old| old.get(key)) == Some(new) {
            continue;
        }
        let mut written = value(new)?;
        if let Some(decor) = profile
            .get(key)
            .and_then(Item::as_value)
            .map(|old| old.decor().clone())
        {
            *written.decor_mut() = decor;
        }
        profile.insert(key, Item::Value(written));
    }
    Ok(())
}

fn materialize(document: &mut DocumentMut, current: &Catalog) -> Result<(), String> {
    if document.get("agents").is_none() {
        for profile in &current.profiles {
            put(document, &profile.id, &profile.definition, None)?;
        }
    }
    Ok(())
}

fn contains_nul(value: &Value) -> bool {
    match value {
        Value::String(value) => value.contains('\0'),
        Value::Array(values) => values.iter().any(contains_nul),
        Value::Object(values) => values.values().any(contains_nul),
        _ => false,
    }
}

fn definition(id: &str, definition: Value) -> Result<Value, String> {
    if id.is_empty() || id.chars().any(char::is_control) || contains_nul(&definition) {
        return Err(INVALID.into());
    }
    let agent: Agent = serde_json::from_value(definition).map_err(|_| INVALID)?;
    match &agent {
        Agent::Command { command, acp_sdk }
            if command.first().is_none_or(String::is_empty) || acp_sdk.trim().is_empty() =>
        {
            return Err(INVALID.into());
        }
        Agent::Adapter(agent) if agent.program.as_ref().is_some_and(String::is_empty) => {
            return Err(INVALID.into());
        }
        _ => (),
    }
    serde_json::to_value(agent).map_err(|_| INVALID.into())
}

impl Store for SettingsFile {
    fn read(&self) -> Result<Catalog, String> {
        let _writing = self.writing.lock().map_err(|_| UNAVAILABLE)?;
        let text = std::fs::read_to_string(&self.path).map_err(|_| UNAVAILABLE)?;
        catalog(&text, &self.path)
    }
    fn edit(&self, revision: &str, change: Edit) -> Result<Catalog, String> {
        let mut result = None;
        self.edit_existing(|document| {
            let current = catalog(&document.to_string(), &self.path)?;
            if current.revision != revision {
                return Err(STALE.into());
            }
            match change {
                Edit::Save {
                    id,
                    definition: new,
                } => {
                    let new = definition(&id, new)?;
                    materialize(document, &current)?;
                    let previous = current
                        .profiles
                        .iter()
                        .find(|profile| profile.id == id)
                        .map(|profile| &profile.definition);
                    put(document, &id, &new, previous)?;
                }
                Edit::Remove { id } => {
                    if !current.profiles.iter().any(|profile| profile.id == id) {
                        return Err(UNKNOWN.into());
                    }
                    materialize(document, &current)?;
                    let agents = table(&mut document["agents"])?;
                    agents.remove(&id);
                    if agents.is_empty() {
                        agents.set_implicit(false);
                        agents.set_dotted(false);
                    }
                    if current.default_profile.as_deref() == Some(&id) {
                        document.remove("default_profile");
                    }
                }
                Edit::Default { profile } => match profile {
                    Some(profile) => {
                        if !current.profiles.iter().any(|one| one.id == profile) {
                            return Err(UNKNOWN.into());
                        }
                        document["default_profile"] = toml_edit::value(profile);
                    }
                    None => {
                        document.remove("default_profile");
                    }
                },
            }
            result = Some(catalog(&document.to_string(), &self.path).map_err(|_| INVALID)?);
            Ok(())
        })
        .map_err(|error| {
            if [UNAVAILABLE, STALE, INVALID, UNKNOWN].contains(&error.as_str()) {
                error
            } else {
                "the profile settings could not be saved".into()
            }
        })?;
        result.ok_or_else(|| "the profile settings could not be saved".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn save(id: &str, definition: serde_json::Value) -> Edit {
        Edit::Save {
            id: id.into(),
            definition,
        }
    }

    #[test]
    fn profile_edits_keep_raw_home_spelling_comments_and_unrelated_settings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        let unrelated = "# my settings\nkeep_awake = false\n[extensions.\"my.extension\"]\nlabel = 'kept verbatim' # keep this\n";
        std::fs::write(&path, format!("{unrelated}\n[agents.work]\nadapter = 'claude'\nhome = '~/account with spaces' # account comment\n")).unwrap();
        let settings = SettingsFile::new(&path);
        let before = Store::read(&settings).unwrap();
        assert_eq!(
            before.profiles[0].definition["home"],
            "~/account with spaces"
        );
        let mut definition = before.profiles[0].definition.clone();
        definition["args"] = json!(["--settings", "one argument with spaces"]);
        let after = Store::edit(&settings, &before.revision, save("work", definition)).unwrap();
        assert_ne!(before.revision, after.revision);
        let written = std::fs::read_to_string(&path).unwrap();
        assert!(written.starts_with(unrelated));
        assert!(written.contains("home = '~/account with spaces' # account comment"));
        let runtime = adroit_sessions::profiles::Source::read(&settings).unwrap();
        let adroit_sessions::sessions::Agent::Adapter(agent) = &runtime.agents["work"] else {
            panic!("native profile");
        };
        assert_eq!(agent.args, ["--settings", "one argument with spaces"]);
        assert!(agent.home.as_ref().unwrap().starts_with('/'));
    }

    #[test]
    fn creating_a_profile_keeps_implicit_builtins_and_removing_a_default_clears_its_selection() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "# initial defaults\n").unwrap();
        let settings = SettingsFile::new(&path);
        let before = Store::read(&settings).unwrap();
        assert_eq!(
            before
                .profiles
                .iter()
                .map(|profile| profile.id.as_str())
                .collect::<Vec<_>>(),
            ["claude", "codex", "opencode", "pi"]
        );
        let made = Store::edit(
            &settings,
            &before.revision,
            save("work", json!({"adapter":"claude", "home":"/accounts/work"})),
        )
        .unwrap();
        assert_eq!(made.profiles.len(), 5);
        let chosen = Store::edit(
            &settings,
            &made.revision,
            Edit::Default {
                profile: Some("work".into()),
            },
        )
        .unwrap();
        assert_eq!(chosen.default_profile.as_deref(), Some("work"));
        let removed = Store::edit(
            &settings,
            &chosen.revision,
            Edit::Remove { id: "work".into() },
        )
        .unwrap();
        assert_eq!(removed.default_profile, None);
        assert_eq!(removed.profiles.len(), 4);
        assert!(
            !adroit_sessions::profiles::Source::read(&settings)
                .unwrap()
                .agents
                .contains_key("work")
        );
    }

    #[test]
    fn stale_or_invalid_profile_edits_never_replace_the_settings_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "[agents.work]\nadapter='claude'\n").unwrap();
        let settings = SettingsFile::new(&path);
        let original = Store::read(&settings).unwrap();
        let current = Store::edit(
            &settings,
            &original.revision,
            save("work", json!({"adapter":"claude", "home":"/accounts/work"})),
        )
        .unwrap();
        let kept = std::fs::read(&path).unwrap();
        assert!(
            Store::edit(
                &settings,
                &original.revision,
                Edit::Remove { id: "work".into() }
            )
            .is_err()
        );
        for bad in [
            json!({"adapter":"claude", "home":"relative"}),
            json!({"command":[],"acp_sdk":"5.6.1"}),
            json!({"command":["bad\u{0}program"],"acp_sdk":"5.6.1"}),
            json!({"adapter":"codex", "permission_mode":"plan"}),
            json!({"adapter":"claude", "SYNTHETIC_PRIVATE_VALUE":true}),
        ] {
            let error = Store::edit(&settings, &current.revision, save("work", bad)).unwrap_err();
            assert!(!error.contains("SYNTHETIC_PRIVATE_VALUE"));
            assert_eq!(std::fs::read(&path).unwrap(), kept);
        }
        std::fs::remove_file(&path).unwrap();
        assert!(
            Store::edit(
                &settings,
                &current.revision,
                Edit::Default { profile: None }
            )
            .is_err()
        );
        assert!(!path.exists());
    }

    #[test]
    fn inline_profile_tables_remain_editable_without_replacing_other_profiles() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "# personal settings\nagents = { work = { adapter = 'claude', home = '/work' }, personal = { adapter = 'codex' } }\n[delegation]\nrequests = false # keep this choice\n").unwrap();
        let settings = SettingsFile::new(&path);
        let before = Store::read(&settings).unwrap();
        let personal = before
            .profiles
            .iter()
            .find(|one| one.id == "personal")
            .unwrap()
            .definition
            .clone();
        let mut work = before
            .profiles
            .iter()
            .find(|one| one.id == "work")
            .unwrap()
            .definition
            .clone();
        work["model"] = json!("selected-model");
        let after = Store::edit(&settings, &before.revision, save("work", work)).unwrap();
        assert_eq!(
            after
                .profiles
                .iter()
                .find(|one| one.id == "personal")
                .unwrap()
                .definition,
            personal
        );
        assert_eq!(
            after
                .profiles
                .iter()
                .find(|one| one.id == "work")
                .unwrap()
                .definition["model"],
            "selected-model"
        );
        assert!(
            std::fs::read_to_string(&path)
                .unwrap()
                .contains("requests = false # keep this choice")
        );
    }

    #[test]
    fn two_windows_editing_one_snapshot_cannot_overwrite_each_other() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "[agents.work]\nadapter='claude'\n").unwrap();
        let settings = std::sync::Arc::new(SettingsFile::new(&path));
        let revision = Store::read(settings.as_ref()).unwrap().revision;
        let edits: Vec<_> = ["first", "second"]
            .into_iter()
            .map(|id| {
                let settings = settings.clone();
                let revision = revision.clone();
                std::thread::spawn(move || {
                    Store::edit(
                        settings.as_ref(),
                        &revision,
                        save(id, json!({"adapter":"codex"})),
                    )
                })
            })
            .collect();
        let results: Vec<_> = edits.into_iter().map(|edit| edit.join().unwrap()).collect();
        assert_eq!(results.iter().filter(|result| result.is_ok()).count(), 1);
        assert_eq!(
            results
                .iter()
                .filter(|result| result.as_ref().is_err_and(|error| error == STALE))
                .count(),
            1
        );
        assert_eq!(Store::read(settings.as_ref()).unwrap().profiles.len(), 2);
    }

    #[test]
    fn removing_the_last_profile_never_restores_an_implicit_account() {
        for text in [
            "default_profile='work'\n[agents.work]\nadapter='claude'\nhome='/accounts/work'\n",
            "agents.work.adapter='claude'\n",
        ] {
            let dir = tempfile::tempdir().unwrap();
            let path = dir.path().join("settings.toml");
            std::fs::write(&path, text).unwrap();
            let settings = SettingsFile::new(&path);
            let before = Store::read(&settings).unwrap();
            assert_eq!(before.profiles.len(), 1);
            let after = Store::edit(
                &settings,
                &before.revision,
                Edit::Remove { id: "work".into() },
            )
            .unwrap();
            assert!(after.profiles.is_empty());
            assert_eq!(after.default_profile, None);
            assert!(
                adroit_sessions::profiles::Source::read(&settings)
                    .unwrap()
                    .agents
                    .is_empty()
            );
            assert!(Store::read(&settings).unwrap().profiles.is_empty());
        }
    }
}
