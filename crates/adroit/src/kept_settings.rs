//! The settings file, as a window's change to an extension's settings is
//! written into it: what else it holds, comments too, is kept as it is.

use std::io::Write;
use std::path::PathBuf;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};

use adroit_protocol::delegation::Key;
use adroit_protocol::extension::{MachineChange, MachineSettings, PickerSettings, ThemeFile};
use adroit_server::settings::KeepSettings;
use serde_json::Value;
use toml_edit::{DocumentMut, Item, Table};
mod profiles;

/// The settings file at `path`.
pub struct SettingsFile {
    path: PathBuf,
    /// Held while the file is read and written again, so that two changes
    /// at once do not lose one.
    writing: Mutex<()>,
    active: AtomicBool,
}

impl SettingsFile {
    pub fn new(path: impl Into<PathBuf>) -> Self {
        Self {
            path: path.into(),
            writing: Mutex::new(()),
            active: AtomicBool::new(false),
        }
    }

    pub(crate) fn path(&self) -> &std::path::Path {
        &self.path
    }

    /// The settings as the file holds them now.
    pub(crate) fn load(&self) -> Result<crate::settings::Settings, String> {
        let _writing = self.writing.lock().map_err(|error| error.to_string())?;
        crate::settings::load(&self.path)
    }
}

/// The list `key` of the file, as an array of tables however it is written;
/// made when there is none, and none when something else is there.
pub(crate) fn tables<'a>(
    document: &'a mut DocumentMut,
    key: &str,
) -> Option<&'a mut toml_edit::ArrayOfTables> {
    let item = &mut document[key];
    if let Some(inline) = item.as_array().cloned() {
        let mut tables = toml_edit::ArrayOfTables::new();
        for entry in inline.iter() {
            tables.push(entry.as_inline_table()?.clone().into_table());
        }
        *item = Item::ArrayOfTables(tables);
    }
    if item.is_none() {
        *item = Item::ArrayOfTables(toml_edit::ArrayOfTables::new());
    }
    item.as_array_of_tables_mut()
}

impl adroit_sessions::profiles::Source for SettingsFile {
    fn read(&self) -> Result<adroit_sessions::profiles::Catalog, String> {
        let _writing = self
            .writing
            .lock()
            .map_err(|_| "the profile settings could not be read".to_string())?;
        let settings = crate::settings::load_required(&self.path)
            .map_err(|_| "the profile settings could not be read".to_string())?;
        Ok(adroit_sessions::profiles::Catalog {
            agents: settings.agents,
            default_profile: settings.default_profile,
        })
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
    fn themes(&self) -> Result<(String, Vec<ThemeFile>), String> {
        let folder = crate::themes::folder(&self.path);
        let themes = crate::themes::read(&folder)?;
        Ok((
            crate::themes::shown(&folder, std::env::home_dir().as_deref()),
            themes,
        ))
    }

    fn keep(&self, extension: &str, key: &str, value: &Value) -> Result<(), String> {
        self.edit(|document| {
            let value = toml_value(value)?;
            table_in(&mut extensions_in(document)?[extension])?[key] = Item::Value(value);
            Ok(())
        })
    }

    fn machine(&self) -> Result<MachineSettings, String> {
        let _writing = self.writing.lock().map_err(|error| error.to_string())?;
        let settings = crate::settings::load(&self.path)?;
        Ok(MachineSettings {
            keep_awake: settings.keep_awake,
            scratch_dir: settings.scratch_dir,
            picker: PickerSettings {
                ghq: settings.picker.ghq,
                roots: settings.picker.roots,
            },
            shell: settings.shell,
            neovim: settings.neovim,
            serve_page: settings.serve_page,
            sites_address: settings.sites_address,
            announce: settings.link.announce,
            delegation: settings.delegation,
        })
    }

    fn keep_machine(&self, change: &MachineChange) -> Result<(), String> {
        let home = std::env::home_dir();
        let folder = |value: &str, setting: &str| {
            crate::settings::check_directory(value, setting, home.as_deref())
        };
        match change {
            MachineChange::ScratchDir(dir) => folder(dir, "scratch_dir")?,
            MachineChange::PickerRoots(roots) => {
                for root in roots {
                    folder(root, "picker.roots")?;
                }
            }
            MachineChange::SitesAddress(address) => {
                if !address.trim().is_empty() && crate::settings::origin(address).is_none() {
                    return Err(format!(
                        "sites_address: {address} is no https address with nothing after its host and port"
                    ));
                }
            }
            MachineChange::KeepAwake(_)
            | MachineChange::ServePage(_)
            | MachineChange::Announce(_)
            | MachineChange::DelegationEnabled(_)
            | MachineChange::DelegationRequests(_)
            | MachineChange::PickerGhq(_)
            | MachineChange::Shell(_)
            | MachineChange::Neovim(_) => {}
        }
        self.edit(|document| {
            match change {
                MachineChange::KeepAwake(on) => document["keep_awake"] = toml_edit::value(*on),
                MachineChange::ServePage(on) => document["serve_page"] = toml_edit::value(*on),
                MachineChange::SitesAddress(address) => {
                    document["sites_address"] =
                        toml_edit::value(crate::settings::origin(address).unwrap_or_default());
                }
                MachineChange::Announce(on) => {
                    table_of(document, "link")?["announce"] = toml_edit::value(*on);
                }
                MachineChange::DelegationEnabled(on) => {
                    set_delegation(document, Key::Enabled, *on)?;
                }
                MachineChange::DelegationRequests(on) => {
                    set_delegation(document, Key::Requests, *on)?;
                }
                MachineChange::ScratchDir(dir) => {
                    document["scratch_dir"] = toml_edit::value(dir.trim());
                }
                MachineChange::PickerGhq(on) => {
                    table_of(document, "picker")?["ghq"] = toml_edit::value(*on)
                }
                MachineChange::PickerRoots(roots) => {
                    let roots: toml_edit::Array = roots.iter().map(|root| root.trim()).collect();
                    table_of(document, "picker")?["roots"] = toml_edit::value(roots);
                }
                MachineChange::Shell(program) => document["shell"] = program_table(program),
                MachineChange::Neovim(program) => document["neovim"] = program_table(program),
            }
            Ok(())
        })
    }
}

impl adroit_server::requests::Preferences for SettingsFile {
    fn activate(&self, state: &std::path::Path) -> Result<(), String> {
        let publish = || -> std::io::Result<()> {
            let path = std::path::absolute(&self.path)?;
            let source = crate::settings::request_source(state);
            if source.try_exists()? && !path.try_exists()? {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::NotFound,
                    "the active settings file is missing",
                ));
            }
            // Anchor initial defaults in a file so losing it later fails closed.
            let target = destination(&path);
            if let Some(parent) = target.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let mut initial = std::fs::OpenOptions::new();
            initial.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                initial.mode(0o600);
            }
            match initial.open(&target) {
                Ok(file) => file.sync_all()?,
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => (),
                Err(error) => return Err(error),
            }
            crate::settings::load_required(&path).map_err(std::io::Error::other)?;
            let encoded = serde_json::to_vec(&path).map_err(std::io::Error::other)?;
            let temporary = source.with_extension("json.new");
            match std::fs::remove_file(&temporary) {
                Err(error) if error.kind() != std::io::ErrorKind::NotFound => return Err(error),
                _ => (),
            }
            let mut options = std::fs::OpenOptions::new();
            options.write(true).create_new(true);
            #[cfg(unix)]
            {
                use std::os::unix::fs::OpenOptionsExt;
                options.mode(0o600);
            }
            let mut file = options.open(&temporary)?;
            file.write_all(&encoded)?;
            file.sync_all()?;
            std::fs::rename(temporary, source)?;
            std::fs::File::open(state)?.sync_all()
        };
        publish().map_err(|_| {
            "the live work-request settings source could not be published".to_string()
        })?;
        self.active.store(true, Ordering::Release);
        Ok(())
    }

    fn read(&self) -> Result<adroit_protocol::delegation::Settings, String> {
        let _writing = self
            .writing
            .lock()
            .map_err(|_| "the settings lock is unavailable")?;
        crate::settings::load_required(&self.path)
            .map(|settings| settings.delegation)
            .map_err(|_| "the delegation settings cannot be read".into())
    }
    fn set(&self, key: adroit_server::requests::Key, value: bool) -> Result<(), String> {
        self.edit_existing(|document| set_delegation(document, key, value))
            .map_err(|_| "the delegation settings could not be saved".into())
    }
}

impl SettingsFile {
    /// Keeps `table` as the whole of the table of `extension`, in the place
    /// of the one it has.
    pub(crate) fn keep_extension(
        &self,
        extension: &str,
        table: &toml::Table,
    ) -> Result<(), String> {
        let made: DocumentMut = toml::to_string(table)
            .map_err(|error| error.to_string())?
            .parse()
            .map_err(|error: toml_edit::TomlError| error.to_string())?;
        self.edit(|document| {
            extensions_in(document)?[extension] = Item::Table(made.as_table().clone());
            Ok(())
        })
    }

    pub(crate) fn forget_extension(&self, extension: &str) -> Result<(), String> {
        self.edit(|document| {
            if let Some(extensions) = extensions_in(document)?.as_table_like_mut() {
                extensions.remove(extension);
            }
            Ok(())
        })
    }

    pub(crate) fn edit(
        &self,
        update: impl FnOnce(&mut DocumentMut) -> Result<(), String>,
    ) -> Result<(), String> {
        self.edit_file(!self.active.load(Ordering::Acquire), update)
    }

    fn edit_existing(
        &self,
        update: impl FnOnce(&mut DocumentMut) -> Result<(), String>,
    ) -> Result<(), String> {
        self.edit_file(false, update)
    }

    fn edit_file(
        &self,
        create: bool,
        update: impl FnOnce(&mut DocumentMut) -> Result<(), String>,
    ) -> Result<(), String> {
        let _writing = self.writing.lock().map_err(|e| e.to_string())?;
        let shown = self.path.display();
        // Written where a link leads, so a settings file kept elsewhere and
        // linked here stays the one written.
        let path = destination(&self.path);
        let text = match std::fs::read_to_string(&self.path) {
            Ok(text) => text,
            Err(e) if create && e.kind() == std::io::ErrorKind::NotFound => String::new(),
            Err(e) => return Err(format!("cannot read {shown}: {e}")),
        };
        let mut document: DocumentMut = text
            .parse()
            .map_err(|e| format!("{shown} does not read: {e}"))?;
        update(&mut document)?;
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

/// `program` as a table of the settings file.
fn program_table(program: &adroit_protocol::extension::Program) -> Item {
    let mut table = Table::new();
    let command: toml_edit::Array = program.command.iter().map(String::as_str).collect();
    table["command"] = toml_edit::value(command);
    let mut env = toml_edit::InlineTable::new();
    for (name, value) in &program.env {
        env.insert(name, value.as_str().into());
    }
    table["env"] = toml_edit::value(env);
    Item::Table(table)
}

/// The settings file's `extensions` table, made when it has none.
fn extensions_in(document: &mut DocumentMut) -> Result<&mut Item, String> {
    table_in(&mut document["extensions"])
}

/// `item` as a table, made when there is none.
fn table_in(item: &mut Item) -> Result<&mut Item, String> {
    if item.is_none() {
        let mut made = Table::new();
        made.set_implicit(true);
        *item = Item::Table(made);
    }
    if item.is_table_like() {
        Ok(item)
    } else {
        Err("a setting's place in the settings file holds something else".into())
    }
}

fn set_delegation(document: &mut DocumentMut, key: Key, on: bool) -> Result<(), String> {
    table_of(document, "delegation")?[key.as_str()] = toml_edit::value(on);
    Ok(())
}

fn table_of<'a>(document: &'a mut DocumentMut, name: &str) -> Result<&'a mut Item, String> {
    let table = &mut document[name];
    if table.is_none() {
        *table = Item::Table(Table::new());
    }
    if table.is_table_like() {
        Ok(table)
    } else {
        Err(format!("{name} in the settings file is not a table"))
    }
}

fn destination(path: &std::path::Path) -> PathBuf {
    std::fs::canonicalize(path)
        .or_else(|_| {
            let led = std::fs::read_link(path)?;
            Ok::<_, std::io::Error>(path.parent().map_or(led.clone(), |at| at.join(led)))
        })
        .unwrap_or_else(|_| path.to_path_buf())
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
    #[test]
    fn new_profile_operations_read_edits_and_never_replace_missing_settings_with_defaults() {
        use adroit_sessions::profiles::Source;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(
            &path,
            "default_profile='work'\n[[agents]]\nid='work'\nkind='claude'\nconfigDir='/accounts/work'\n",
        )
        .unwrap();
        let source = SettingsFile::new(&path);
        let first = Source::read(&source).unwrap();
        assert_eq!(first.default_profile.as_deref(), Some("work"));
        std::fs::write(&path,"default_profile='personal'\n[[agents]]\nid='personal'\nkind='codex'\nhome='/accounts/personal'\n").unwrap();
        let changed = Source::read(&source).unwrap();
        assert_eq!(changed.default_profile.as_deref(), Some("personal"));
        assert!(!changed.agents.contains_key("work"));
        assert!(first.agents.contains_key("work"));
        std::fs::write(&path, "SYNTHETIC_PRIVATE_PROFILE_VALUE='unterminated").unwrap();
        assert!(
            !Source::read(&source)
                .unwrap_err()
                .contains("SYNTHETIC_PRIVATE_PROFILE_VALUE")
        );
        std::fs::remove_file(&path).unwrap();
        assert!(Source::read(&source).is_err());
    }
    use serde_json::json;

    use super::*;

    #[test]
    fn changing_policy_in_a_settings_file_without_a_delegation_table_keeps_it_readable() {
        use adroit_server::requests::{Key, Preferences};
        let state = tempfile::tempdir().unwrap();
        let path = state.path().join("settings.toml");
        std::fs::write(&path, "[[agents]]\nid='fixture'\nkind='acp'\ncommand=['perl','/tmp/fake-agent.pl']\n[picker]\nroots=[]\nghq=false\n").unwrap();
        let source = SettingsFile::new(&path);
        Preferences::activate(&source, state.path()).unwrap();
        Preferences::set(&source, Key::Requests, false).unwrap();
        assert!(
            !Preferences::read(&source).unwrap().requests,
            "{}",
            std::fs::read_to_string(&path).unwrap()
        );
    }

    #[test]
    fn an_extension_setting_cannot_recreate_a_lost_active_authorization_file() {
        use adroit_server::requests::Preferences;
        let state = tempfile::tempdir().unwrap();
        let path = state.path().join("settings.toml");
        std::fs::write(&path, "[delegation]\nenabled=false\nrequests=false\n").unwrap();
        let source = SettingsFile::new(&path);
        Preferences::activate(&source, state.path()).unwrap();
        std::fs::remove_file(&path).unwrap();
        assert!(
            source
                .keep("adroit.resources", "every", &json!(10))
                .is_err()
        );
        assert!(!path.exists());
        assert!(Preferences::read(&source).is_err());
    }

    #[test]
    fn starting_without_a_settings_file_keeps_defaults_but_later_loss_disables_requests() {
        use adroit_server::requests::Preferences;
        let state = tempfile::tempdir().unwrap();
        let path = state.path().join("config/settings.toml");
        let source = SettingsFile::new(&path);
        Preferences::activate(&source, state.path()).unwrap();
        assert!(path.is_file());
        assert!(Preferences::read(&source).unwrap().requests);
        std::fs::remove_file(&path).unwrap();
        assert!(Preferences::read(&source).is_err());
        assert!(!crate::settings::receives_requests(
            &crate::settings::request_source(state.path())
        ));
        assert!(Preferences::activate(&source, state.path()).is_err());
        assert!(!path.exists());
        assert!(Preferences::set(&source, adroit_server::requests::Key::Requests, true).is_err());
        assert!(!path.exists());
    }

    #[test]
    fn retained_hosts_follow_the_active_settings_file_after_a_server_restart() {
        use adroit_server::requests::Preferences;
        let state = tempfile::tempdir().unwrap();
        let source = state.path().join("request-settings.json");
        let first = state.path().join("first.toml");
        let second = state.path().join("second.toml");
        std::fs::write(&first, "[delegation]\nrequests=true\n").unwrap();
        std::fs::write(&second, "[delegation]\nrequests=false\n").unwrap();
        Preferences::activate(&SettingsFile::new(&first), state.path()).unwrap();
        assert!(crate::settings::receives_requests(&source));
        Preferences::activate(&SettingsFile::new(&second), state.path()).unwrap();
        assert!(!crate::settings::receives_requests(&source));
        std::fs::remove_file(&second).unwrap();
        assert!(!crate::settings::receives_requests(&source));
        assert!(Preferences::read(&SettingsFile::new(&second)).is_err());
        std::fs::write(&second, "[delegation]\nrequests=true\n").unwrap();
        assert!(crate::settings::receives_requests(&source));
        std::fs::write(&source, "broken").unwrap();
        assert!(!crate::settings::receives_requests(&source));
        std::fs::remove_file(&source).unwrap();
        assert!(!crate::settings::receives_requests(&source));
    }

    #[test]
    fn work_request_preferences_keep_comments_and_fail_closed_on_invalid_settings() {
        use adroit_server::requests::{Key, Preferences};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(
            &path,
            "# Retain me\nkeep_awake=false\n[delegation]\nenabled=true\nrequests=true\n",
        )
        .unwrap();
        let source = SettingsFile::new(&path);
        assert!(Preferences::read(&source).unwrap().requests);
        Preferences::set(&source, Key::Requests, false).unwrap();
        let text = std::fs::read_to_string(&path).unwrap();
        assert!(text.contains("# Retain me") && text.contains("keep_awake=false"));
        assert!(!Preferences::read(&source).unwrap().requests);
        assert!(Preferences::read(&source).unwrap().enabled);
        std::fs::write(&path, "keep_awake='wrong'\n[delegation]\nrequests=true\n").unwrap();
        assert!(Preferences::read(&source).is_err());
    }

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
    fn the_machine_s_own_settings_are_read_as_written_with_the_defaults_for_those_left_out() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        let file = SettingsFile::new(&path);

        let missing = file.machine().unwrap();
        std::fs::write(
            &path,
            "scratch_dir = '~/scratch'\n[picker]\nroots = ['~/src']\n",
        )
        .unwrap();
        let written = file.machine().unwrap();

        assert!(missing.keep_awake && missing.picker.ghq && missing.scratch_dir.is_empty());
        assert!(!missing.serve_page && missing.announce);
        assert_eq!(written.scratch_dir, "~/scratch");
        assert_eq!(written.picker.roots, ["~/src"]);
        assert!(written.keep_awake && written.picker.ghq);
    }

    #[test]
    fn a_change_to_the_machine_s_own_settings_is_written_leaving_the_rest_as_it_was() {
        use adroit_protocol::extension::MachineChange;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        let before = "# mine\nkeep_awake = true # awake\n\n[picker]\nghq = true\n";
        std::fs::write(&path, before).unwrap();
        let file = SettingsFile::new(&path);

        file.keep_machine(&MachineChange::KeepAwake(false)).unwrap();
        file.keep_machine(&MachineChange::ScratchDir("~/scratch".into()))
            .unwrap();
        file.keep_machine(&MachineChange::PickerGhq(false)).unwrap();
        file.keep_machine(&MachineChange::ServePage(true)).unwrap();
        file.keep_machine(&MachineChange::Announce(false)).unwrap();
        file.keep_machine(&MachineChange::DelegationEnabled(false))
            .unwrap();
        file.keep_machine(&MachineChange::PickerRoots(vec![
            "~/src".into(),
            "/work".into(),
        ]))
        .unwrap();

        let after = std::fs::read_to_string(&path).unwrap();
        assert!(after.starts_with("# mine\n"), "{after}");
        let read = file.machine().unwrap();
        assert!(!read.keep_awake && !read.picker.ghq && read.serve_page && !read.announce);
        assert_eq!(read.scratch_dir, "~/scratch");
        assert_eq!(read.picker.roots, ["~/src", "/work"]);
        assert!(!read.delegation.enabled && read.delegation.requests);
    }

    #[test]
    fn the_address_of_web_page_tabs_is_kept_as_an_origin_or_refused() {
        use adroit_protocol::extension::MachineChange;
        let dir = tempfile::tempdir().unwrap();
        let file = SettingsFile::new(dir.path().join("settings.toml"));
        let keep = |address: &str| file.keep_machine(&MachineChange::SitesAddress(address.into()));
        let kept = || file.machine().unwrap().sites_address;

        assert_eq!(kept(), "");
        keep(" https://studio.example:8443/ ").unwrap();
        assert_eq!(kept(), "https://studio.example:8443");
        for refused in ["studio.example", "http://studio.example", "https://a/b"] {
            assert!(keep(refused).is_err(), "{refused}");
        }
        assert_eq!(kept(), "https://studio.example:8443");
        keep("").unwrap();
        assert_eq!(kept(), "");
    }

    #[test]
    fn the_programs_terminals_run_are_written_and_read_back_with_their_variables() {
        use adroit_protocol::extension::{MachineChange, Program};
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(
            &path, "# mine
",
        )
        .unwrap();
        let file = SettingsFile::new(&path);
        let shell = Program {
            command: vec!["fish".into(), "-l".into()],
            env: [("LANG".to_string(), "C.UTF-8".to_string())].into(),
        };

        assert_eq!(file.machine().unwrap().shell, Program::default());
        file.keep_machine(&MachineChange::Shell(shell.clone()))
            .unwrap();
        file.keep_machine(&MachineChange::Neovim(Program::default()))
            .unwrap();

        let read = file.machine().unwrap();
        assert_eq!(read.shell, shell);
        assert_eq!(read.neovim, Program::default());
        assert!(std::fs::read_to_string(&path).unwrap().contains("# mine\n"));
    }

    #[test]
    fn a_folder_that_is_not_absolute_is_refused_and_the_file_left_as_it_was() {
        use adroit_protocol::extension::MachineChange;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "# mine\n").unwrap();
        let file = SettingsFile::new(&path);

        let scratch = file.keep_machine(&MachineChange::ScratchDir("scratch".into()));
        let roots = file.keep_machine(&MachineChange::PickerRoots(vec!["/a".into(), "b".into()]));

        assert!(scratch.is_err_and(|reason| reason.contains("scratch_dir")));
        assert!(roots.is_err_and(|reason| reason.contains("picker.roots")));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), "# mine\n");
    }

    #[test]
    fn a_missing_file_is_made_and_a_value_no_setting_takes_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("adroit").join("settings.toml");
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
