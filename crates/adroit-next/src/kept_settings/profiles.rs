//! Profile edits share the settings file's serialization and atomic replacement.
use super::SettingsFile;
use adroit_chat::Agent;
use adroit_protocol::profiles::{Catalog, Edit, Profile};
use adroit_server::profiles::Store;
use serde_json::Value;
use toml_edit::{ArrayOfTables, DocumentMut, Item, Table};

const UNAVAILABLE: &str = "the profile settings could not be read";
const STALE: &str = "the profiles changed; reload them before saving";
const INVALID: &str = "the profile definition is invalid";
const UNKNOWN: &str = "the profile is not configured";

fn catalog(text: &str, path: &std::path::Path) -> Result<Catalog, String> {
    let settings = crate::settings::parse(text, path).map_err(|_| UNAVAILABLE)?;
    let catalog = adroit_sessions::profiles::Catalog {
        agents: settings.agents,
        default_profile: settings.default_profile,
    };
    Ok(Catalog {
        revision: catalog.revision(),
        default_profile: catalog.default_profile.clone(),
        profiles: catalog
            .agents
            .iter()
            .map(|(id, agent)| Profile {
                id: id.clone(),
                label: agent.label(),
                definition: serde_json::to_value(agent).expect("serializable profile"),
                revision: adroit_sessions::profiles::revision(id, agent),
            })
            .collect(),
    })
}

/// The `agents` list, as an array of tables however the file wrote it.
fn agents(document: &mut DocumentMut) -> Result<&mut ArrayOfTables, String> {
    let item = &mut document["agents"];
    if let Some(inline) = item.as_array().cloned() {
        let mut tables = ArrayOfTables::new();
        for entry in inline.iter() {
            tables.push(entry.as_inline_table().ok_or(INVALID)?.clone().into_table());
        }
        *item = Item::ArrayOfTables(tables);
    }
    if item.is_none() {
        *item = Item::ArrayOfTables(ArrayOfTables::new());
    }
    item.as_array_of_tables_mut().ok_or_else(|| INVALID.into())
}

/// Where the agent of `id` is in the list.
fn position(agents: &ArrayOfTables, id: &str) -> Option<usize> {
    agents
        .iter()
        .position(|agent| agent.get("id").and_then(Item::as_str) == Some(id))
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
        Value::Object(fields) => {
            let mut table = toml_edit::InlineTable::new();
            for (key, entry) in fields {
                table.insert(key, self::value(entry)?);
            }
            Ok(table.into())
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
    let agents = agents(document)?;
    let at = match position(agents, id) {
        Some(at) => at,
        None => {
            agents.push(Table::new());
            agents.len() - 1
        }
    };
    let profile = agents.get_mut(at).ok_or(INVALID)?;
    let removed: Vec<_> = profile
        .iter()
        .filter(|(key, _)| fields.get(*key).is_none_or(Value::is_null))
        .map(|(key, _)| key.to_string())
        .collect();
    for key in removed {
        profile.remove(&key);
    }
    for (key, new) in fields {
        if new.is_null()
            || (profile.contains_key(key) && previous.and_then(|old| old.get(key)) == Some(new))
        {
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

/// The agents offered while the file sets none up, written into it before
/// it is changed, so a change keeps them rather than replacing them.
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

fn definition(id: &str, mut definition: Value) -> Result<Value, String> {
    if contains_nul(&definition) {
        return Err(INVALID.into());
    }
    definition
        .as_object_mut()
        .ok_or(INVALID)?
        .insert("id".into(), id.into());
    let agent: Agent = serde_json::from_value(definition).map_err(|_| INVALID)?;
    crate::settings::check_agent(&agent).map_err(|_| INVALID)?;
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
                    let agents = agents(document)?;
                    if let Some(at) = position(agents, &id) {
                        agents.remove(at);
                    }
                    if agents.is_empty() {
                        // An empty array of tables is not written at all,
                        // which would offer the agents that run by themselves.
                        document["agents"] = toml_edit::value(toml_edit::Array::new());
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

    fn ids(catalog: &Catalog) -> Vec<&str> {
        catalog
            .profiles
            .iter()
            .map(|profile| profile.id.as_str())
            .collect()
    }

    #[test]
    fn profile_edits_keep_comments_spelling_and_unrelated_settings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        let unrelated = "# my settings\nkeep_awake = false\n[extensions.\"my.extension\"]\nlabel = 'kept verbatim' # keep this\n";
        std::fs::write(&path, format!("{unrelated}\n[[agents]]\nid = 'work'\nkind = 'claude'\nconfigDir = '~/account with spaces' # account comment\n")).unwrap();
        let settings = SettingsFile::new(&path);
        let before = Store::read(&settings).unwrap();
        assert_eq!(
            before.profiles[0].definition["configDir"],
            "~/account with spaces"
        );
        assert_eq!(before.profiles[0].label, "Claude Code");
        let mut definition = before.profiles[0].definition.clone();
        definition["args"] = json!(["--settings", "one argument with spaces"]);
        definition["env"] = json!({ "ACCOUNT": "work" });
        let after = Store::edit(&settings, &before.revision, save("work", definition)).unwrap();
        assert_ne!(before.revision, after.revision);
        let written = std::fs::read_to_string(&path).unwrap();
        assert!(written.starts_with(unrelated));
        assert!(written.contains("configDir = '~/account with spaces' # account comment"));
        let runtime = adroit_sessions::profiles::Source::read(&settings).unwrap();
        let work = &runtime.agents["work"];
        assert_eq!(work.args, ["--settings", "one argument with spaces"]);
        assert_eq!(work.env["ACCOUNT"], "work");
    }

    #[test]
    fn creating_a_profile_keeps_the_offered_agents_and_removing_a_default_clears_its_selection() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "# initial defaults\n").unwrap();
        let settings = SettingsFile::new(&path);
        let before = Store::read(&settings).unwrap();
        let offered: Vec<String> = crate::settings::agents().into_keys().collect();
        assert_eq!(ids(&before), offered);
        let made = Store::edit(
            &settings,
            &before.revision,
            save(
                "work",
                json!({"kind":"claude", "configDir":"/accounts/work"}),
            ),
        )
        .unwrap();
        assert_eq!(made.profiles.len(), offered.len() + 1);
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
        assert_eq!(ids(&removed), offered);
        assert!(
            !adroit_sessions::profiles::Source::read(&settings)
                .unwrap()
                .agents
                .contains_key("work")
        );
    }

    #[test]
    fn a_saved_profile_is_named_by_the_id_it_is_saved_under() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "agents = []\n").unwrap();
        let settings = SettingsFile::new(&path);
        let before = Store::read(&settings).unwrap();
        let after = Store::edit(
            &settings,
            &before.revision,
            save(
                "pi-gpt",
                json!({"id":"other", "kind":"pi", "model":"openai/gpt-5.5"}),
            ),
        )
        .unwrap();
        assert_eq!(ids(&after), ["pi-gpt"]);
        assert_eq!(after.profiles[0].definition["id"], "pi-gpt");
        assert_eq!(after.profiles[0].label, "Pi");
    }

    #[test]
    fn stale_or_invalid_profile_edits_never_replace_the_settings_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "[[agents]]\nid='work'\nkind='claude'\n").unwrap();
        let settings = SettingsFile::new(&path);
        let original = Store::read(&settings).unwrap();
        let current = Store::edit(
            &settings,
            &original.revision,
            save(
                "work",
                json!({"kind":"claude", "configDir":"/accounts/work"}),
            ),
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
        for (id, bad) in [
            ("work", json!({"kind":"acp", "command":[]})),
            ("work", json!({"kind":"acp", "command":["bad\u{0}program"]})),
            ("work", json!({"kind":"pi"})),
            ("work", json!({"kind":"SYNTHETIC_PRIVATE_VALUE"})),
            ("has space", json!({"kind":"goose"})),
        ] {
            let error = Store::edit(&settings, &current.revision, save(id, bad)).unwrap_err();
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
    fn an_inline_list_of_agents_remains_editable_without_replacing_other_profiles() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "# personal settings\nagents = [{ id = 'work', kind = 'claude', configDir = '/work' }, { id = 'personal', kind = 'codex' }]\n[delegation]\nrequests = false # keep this choice\n").unwrap();
        let settings = SettingsFile::new(&path);
        let before = Store::read(&settings).unwrap();
        let find = |catalog: &Catalog, id: &str| {
            catalog
                .profiles
                .iter()
                .find(|one| one.id == id)
                .unwrap()
                .definition
                .clone()
        };
        let personal = find(&before, "personal");
        let mut work = find(&before, "work");
        work["defaults"] = json!({ "model": "selected-model" });
        let after = Store::edit(&settings, &before.revision, save("work", work)).unwrap();
        assert_eq!(find(&after, "personal"), personal);
        assert_eq!(find(&after, "work")["defaults"]["model"], "selected-model");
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
        std::fs::write(&path, "[[agents]]\nid='work'\nkind='claude'\n").unwrap();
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
                        save(id, json!({"kind":"codex"})),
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
    fn removing_the_last_profile_never_restores_the_offered_agents() {
        for text in [
            "default_profile='work'\n[[agents]]\nid='work'\nkind='claude'\nconfigDir='/accounts/work'\n",
            "agents=[{id='work', kind='claude'}]\n",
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
