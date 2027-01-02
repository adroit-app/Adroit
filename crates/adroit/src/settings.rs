//! The settings file: `$XDG_CONFIG_HOME/adroit/settings.toml`, else
//! `~/.config/adroit/settings.toml`.
//!
//! ```toml
//! # The agents sessions start with, as adroit-chat describes them; without
//! # any, each kind that runs by itself and whose program is found.
//! [[agents]]
//! id = "claude-work"
//! name = "Claude (work)"
//! kind = "claude"
//! configDir = "~/.claude-work"
//! defaults = { model = "opus", mode = "plan" }
//!
//! [[agents]]
//! id = "zed"
//! kind = "acp"
//! command = ["zed-agent", "--acp"]
//!
//! # Whether browsers are served the page built into the program.
//! serve_page = true
//! # Where a browser on another device reaches the frames of web page tabs,
//! # when that is not the page's own host at port 8443.
//! sites_address = "https://studio.example:8443"
//!
//! [sessions]
//! max_entry = 33554432
//! kept_days = 7
//!
//! [link]
//! max_queued = 8388608
//! # Whether the server tells the local network it is there.
//! announce = true
//!
//! # The variables set for everything that runs in the environment.
//! [env]
//! GH_CONFIG_DIR = "/Users/me/accounts/work-gh"
//!
//! # The machine's other environments; read only from the default one's file.
//! [[environments]]
//! id = "work"
//! name = "Work"
//!
//! # The programs shell and Neovim terminals run, and their variables.
//! [shell]
//! command = ["fish", "-l"]
//! env = { LANG = "en_US.UTF-8" }
//!
//! [neovim]
//! command = ["nvim", "--clean"]
//!
//! # Adroit's own extensions are on unless turned off.
//! [extensions."adroit.resources"]
//! every = 10
//!
//! # Another, from its manifest, beside this file or by absolute path.
//! [extensions."me.load"]
//! manifest = "load/extension.toml"
//! ```

use std::collections::BTreeMap;
use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};

use adroit_chat::Agent;
use adroit_protocol::extension::Program;
use serde::{Deserialize, Deserializer};

pub fn request_source(state: &Path) -> PathBuf {
    state.join("request-settings.json")
}

/// Hosts follow the active server's settings, including while it is absent.
pub fn receives_requests(source: &Path) -> bool {
    let read = || -> Option<bool> {
        let path: PathBuf = serde_json::from_slice(&std::fs::read(source).ok()?).ok()?;
        if !path.is_absolute() {
            return None;
        }
        Some(load_required(&path).ok()?.delegation.requests)
    };
    read().unwrap_or(false)
}

#[derive(Debug, Deserialize)]
pub struct Settings {
    /// The configured profile peer launches use when no selector is supplied.
    #[serde(default)]
    pub default_profile: Option<String>,
    #[serde(default)]
    pub delegation: adroit_protocol::delegation::Settings,
    #[serde(default)]
    pub scratch_dir: String,
    #[serde(default)]
    pub picker: PickerSettings,
    /// Inhibit idle system sleep while new session hosts run.
    #[serde(default = "keep_awake")]
    pub keep_awake: bool,
    /// Serve browsers the page built into this program.
    #[serde(default)]
    pub serve_page: bool,
    /// Where browsers elsewhere reach the frames of web page tabs.
    #[serde(default)]
    pub sites_address: String,
    /// The agents sessions can be started with, by id.
    #[serde(default = "agents", deserialize_with = "by_id")]
    pub agents: BTreeMap<String, Agent>,
    #[serde(default)]
    pub sessions: SessionSettings,
    #[serde(default)]
    pub link: LinkSettings,
    /// The program a shell terminal runs; an empty command is the login shell.
    #[serde(default)]
    pub shell: Program,
    /// The program a Neovim terminal runs; an empty command is `nvim`.
    #[serde(default)]
    pub neovim: Program,
    /// The extensions' tables, by id: whether each is on, its manifest, and
    /// its settings.
    #[serde(default)]
    pub extensions: BTreeMap<String, toml::Table>,
    /// The variables set for the agents, terminals and extensions of the
    /// environment the file is of.
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    /// The machine's environments, for the default one's file.
    #[serde(default)]
    pub environments: Vec<EnvironmentEntry>,
}

#[derive(Clone, Debug, PartialEq, Eq, Deserialize)]
pub struct EnvironmentEntry {
    pub id: String,
    pub name: Option<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            default_profile: None,
            delegation: adroit_protocol::delegation::Settings::default(),
            scratch_dir: String::new(),
            picker: PickerSettings::default(),
            keep_awake: keep_awake(),
            serve_page: false,
            sites_address: String::new(),
            agents: agents(),
            sessions: SessionSettings::default(),
            link: LinkSettings::default(),
            shell: Program::default(),
            neovim: Program::default(),
            extensions: BTreeMap::new(),
            env: BTreeMap::new(),
            environments: Vec::new(),
        }
    }
}

impl Settings {
    pub fn scratch_path(&self, home: Option<&Path>) -> Result<Option<PathBuf>, String> {
        directory(&self.scratch_dir, "scratch_dir", home)
    }
}

#[derive(Debug, Deserialize)]
#[serde(default)]
pub struct PickerSettings {
    pub ghq: bool,
    pub roots: Vec<String>,
}
impl Default for PickerSettings {
    fn default() -> Self {
        Self {
            ghq: true,
            roots: Vec::new(),
        }
    }
}
impl PickerSettings {
    pub fn root_paths(&self, home: Option<&Path>) -> Result<Vec<PathBuf>, String> {
        let mut paths = Vec::new();
        for root in &self.roots {
            let Some(path) = directory(root, "picker.roots", home)? else {
                continue;
            };
            if !paths.contains(&path) {
                paths.push(path);
            }
        }
        Ok(paths)
    }
}

/// `address` as the origin of an https address, if it is one and no more.
pub(crate) fn origin(address: &str) -> Option<String> {
    let address = address.trim();
    let address = address.strip_suffix('/').unwrap_or(address);
    adroit_server::page::window_origin(address).filter(|origin| origin.starts_with("https://"))
}

/// Whether `value` is a folder `setting` may name: absolute, under `~/`, or
/// empty.
pub(crate) fn check_directory(
    value: &str,
    setting: &str,
    home: Option<&Path>,
) -> Result<(), String> {
    absolute_directory(value, setting, home).map(drop)
}

fn directory(value: &str, setting: &str, home: Option<&Path>) -> Result<Option<PathBuf>, String> {
    Ok(absolute_directory(value, setting, home)?.map(adroit_files::normalize))
}

fn absolute_directory(
    value: &str,
    setting: &str,
    home: Option<&Path>,
) -> Result<Option<PathBuf>, String> {
    let value = value.trim();
    if value.is_empty() {
        return Ok(None);
    }
    if value.contains('\0') {
        return Err(format!("{setting} must not contain NUL"));
    }
    let path = if value == "~" || value.starts_with("~/") {
        home.ok_or_else(|| format!("{setting} uses ~ but this machine names no home folder"))?
            .join(
                value
                    .strip_prefix("~/")
                    .unwrap_or("")
                    .trim_start_matches('/'),
            )
    } else {
        PathBuf::from(value)
    };
    if !path.is_absolute() {
        return Err(format!(
            "{setting}: {value} is not an absolute path or a path under ~/"
        ));
    }
    Ok(Some(path))
}

fn keep_awake() -> bool {
    true
}

/// The agents a machine whose settings name none has: each kind that runs
/// by itself, as adroit-chat runs it, whose program is on the `PATH`.
pub(crate) fn agents() -> BTreeMap<String, Agent> {
    by_themselves(std::env::var_os("PATH").as_deref())
}

/// Each kind that runs by itself whose program is found in `path`.
fn by_themselves(path: Option<&std::ffi::OsStr>) -> BTreeMap<String, Agent> {
    let folders: Vec<PathBuf> = path
        .map(|path| std::env::split_paths(path).collect())
        .unwrap_or_default();
    adroit_chat::agent::BY_THEMSELVES
        .iter()
        .filter(|(_, program, _)| folders.iter().any(|folder| folder.join(program).is_file()))
        .filter_map(|(kind, ..)| Agent::by_itself(kind))
        .map(|agent| (agent.id.clone(), agent))
        .collect()
}

/// The `agents` list, by each one's id.
fn by_id<'de, D: Deserializer<'de>>(deserializer: D) -> Result<BTreeMap<String, Agent>, D::Error> {
    let mut agents = BTreeMap::new();
    for agent in Vec::<Agent>::deserialize(deserializer)? {
        let id = agent.id.clone();
        if agents.insert(id.clone(), agent).is_some() {
            return Err(serde::de::Error::custom(format!(
                "agents: {id} is set up twice"
            )));
        }
    }
    Ok(agents)
}

/// Whether `agent` is set up as adroit-chat's agents file asks of one.
pub(crate) fn check_agent(agent: &Agent) -> Result<(), String> {
    let id = &agent.id;
    if id.is_empty()
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(format!(
            "agents: {id:?} is not an id of letters, digits, - and _"
        ));
    }
    if agent
        .program()
        .is_none_or(|program| program.as_os_str().is_empty())
    {
        return Err(format!("agents.{id}: no program to run"));
    }
    Ok(())
}

#[derive(Debug, Deserialize)]
pub struct LinkSettings {
    /// The most bytes a link queues for a device before what is sent to it
    /// waits for it to read.
    #[serde(default = "max_queued")]
    pub max_queued: usize,
    /// Announce the server on the local network, for apps there to offer it.
    #[serde(default = "announce")]
    pub announce: bool,
}

impl Default for LinkSettings {
    fn default() -> Self {
        Self {
            max_queued: max_queued(),
            announce: announce(),
        }
    }
}

fn announce() -> bool {
    true
}

fn max_queued() -> usize {
    adroit_link::Limits::default().queued
}

#[derive(Debug, Deserialize)]
pub struct SessionSettings {
    /// Seconds of continuous idle before hibernation; zero disables it.
    #[serde(default = "idle_seconds")]
    pub idle_seconds: u64,
    /// The most bytes one message of a session may hold, from a client or
    /// from the agent.
    #[serde(default = "max_entry")]
    pub max_entry: u64,
    /// How many days a session that does not run is left untouched before it
    /// is closed; zero closes none.
    #[serde(default = "kept_days")]
    pub kept_days: u64,
}

impl Default for SessionSettings {
    fn default() -> Self {
        Self {
            max_entry: max_entry(),
            kept_days: kept_days(),
            idle_seconds: idle_seconds(),
        }
    }
}

fn max_entry() -> u64 {
    adroit_session_host::run::MAX_ENTRY
}

fn idle_seconds() -> u64 {
    30 * 60
}

fn kept_days() -> u64 {
    7
}

/// The settings in `path`; none when there is no file, since a machine that
/// only serves needs none.
pub fn load(path: &Path) -> Result<Settings, String> {
    read_settings(path, true)
}

/// Authorization never turns a lost settings file into default permission.
pub fn load_required(path: &Path) -> Result<Settings, String> {
    read_settings(path, false)
}

fn read_settings(path: &Path, missing_defaults: bool) -> Result<Settings, String> {
    match std::fs::read_to_string(path) {
        Ok(text) => parse(&text, path),
        Err(e) if missing_defaults && e.kind() == io::ErrorKind::NotFound => {
            Ok(Settings::default())
        }
        Err(e) => Err(format!("{}: {e}", path.display())),
    }
}

pub(crate) fn parse(text: &str, path: &Path) -> Result<Settings, String> {
    let settings: Settings =
        toml::from_str(text).map_err(|e| format!("{}: {e}", path.display()))?;
    if let Some(profile) = &settings.default_profile
        && !settings.agents.contains_key(profile)
    {
        return Err(format!(
            "{}: default_profile must name a configured agent profile",
            path.display()
        ));
    }
    for agent in settings.agents.values() {
        check_agent(agent).map_err(|e| format!("{}: {e}", path.display()))?;
    }
    for (name, value) in &settings.env {
        if name.is_empty() || name.contains(['=', '\0']) || value.contains('\0') {
            return Err(format!(
                "{}: env: {name:?} cannot be set as a variable",
                path.display()
            ));
        }
    }
    Ok(settings)
}

/// The settings file when none is given.
pub fn default_path(xdg_config_home: Option<OsString>, home: Option<OsString>) -> Option<PathBuf> {
    Some(
        base(xdg_config_home, home, ".config")?
            .join("adroit")
            .join("settings.toml"),
    )
}

/// An XDG base folder: the variable's path when it is absolute, as the XDG
/// base directory rules ask, else `fallback` in the home folder.
pub fn base(xdg: Option<OsString>, home: Option<OsString>, fallback: &str) -> Option<PathBuf> {
    xdg.map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| home.map(|home| PathBuf::from(home).join(fallback)))
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;

    use super::*;

    /// The settings `text` holds, as a settings file.
    fn read(text: &str) -> Result<Settings, String> {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, text).unwrap();
        load(&path)
    }

    fn agent(agent: serde_json::Value) -> Agent {
        serde_json::from_value(agent).unwrap()
    }

    #[test]
    fn agents_are_set_up_as_adroit_chat_describes_them_by_their_id() {
        let settings = read(concat!(
            "[[agents]]\nid = \"claude-work\"\nname = \"Claude (work)\"\nkind = \"claude\"\n",
            "configDir = \"~/.claude-work\"\ndefaults = { model = \"opus\", mode = \"plan\" }\n",
            "env = { ACCOUNT = \"work\" }\n\n",
            "[[agents]]\nid = \"pi-gpt\"\nkind = \"pi\"\nmodel = \"openai/gpt-5.5\"\n\n",
            "[[agents]]\nid = \"zed\"\nkind = \"acp\"\ncommand = [\"zed-agent\", \"--acp\"]\n",
        ))
        .unwrap();

        assert_eq!(
            settings.agents,
            BTreeMap::from([
                (
                    "claude-work".into(),
                    agent(serde_json::json!({
                        "id": "claude-work", "name": "Claude (work)", "kind": "claude",
                        "configDir": "~/.claude-work", "defaults": { "model": "opus", "mode": "plan" },
                        "env": { "ACCOUNT": "work" }
                    }))
                ),
                (
                    "pi-gpt".into(),
                    agent(
                        serde_json::json!({ "id": "pi-gpt", "kind": "pi", "model": "openai/gpt-5.5" })
                    )
                ),
                (
                    "zed".into(),
                    agent(
                        serde_json::json!({ "id": "zed", "kind": "acp", "command": ["zed-agent", "--acp"] })
                    )
                ),
            ])
        );
    }

    #[test]
    fn an_agent_is_refused_unless_it_runs_as_set_up_under_an_id_of_its_own() {
        for text in [
            "[[agents]]\nid = \"a\"\nkind = \"goose\"\n[[agents]]\nid = \"a\"\nkind = \"codex\"\n",
            "[[agents]]\nid = \"has space\"\nkind = \"goose\"\n",
            "[[agents]]\nid = \"\"\nkind = \"goose\"\n",
            "[[agents]]\nid = \"p\"\nkind = \"pi\"\n",
            "[[agents]]\nid = \"z\"\nkind = \"acp\"\ncommand = []\n",
            "[[agents]]\nid = \"x\"\nkind = \"aider\"\n",
        ] {
            assert!(read(text).is_err(), "{text}");
        }
    }

    #[test]
    fn keys_adroit_chat_does_not_know_are_passed_over() {
        let settings = read("[[agents]]\nid = \"g\"\nkind = \"goose\"\nfuture = true\n").unwrap();
        assert_eq!(
            settings.agents["g"],
            Agent::by_itself("goose")
                .map(|goose| Agent {
                    id: "g".into(),
                    ..goose
                })
                .unwrap()
        );
    }

    #[test]
    fn with_no_agent_set_up_each_kind_that_runs_by_itself_and_is_found_is_offered() {
        let dir = tempfile::tempdir().unwrap();
        for program in ["claude", "goose"] {
            std::fs::write(dir.path().join(program), "").unwrap();
        }

        let found = by_themselves(Some(dir.path().as_os_str()));

        assert_eq!(
            found.into_iter().collect::<Vec<_>>(),
            [
                ("claude".to_string(), Agent::by_itself("claude").unwrap()),
                ("goose".to_string(), Agent::by_itself("goose").unwrap()),
            ]
        );
        assert!(by_themselves(None).is_empty());
    }

    #[test]
    fn variables_are_taken_as_written_and_one_no_program_can_be_given_is_refused() {
        let settings = read("[env]\nGH_CONFIG_DIR = \"~/gh $HOME\"\n").unwrap();

        assert_eq!(settings.env["GH_CONFIG_DIR"], "~/gh $HOME");
        for text in ["\"\" = \"x\"", "\"A=B\" = \"x\"", "A = \"\\u0000\""] {
            assert!(read(&format!("[env]\n{text}\n")).is_err(), "{text}");
        }
    }

    #[test]
    fn an_empty_list_of_agents_offers_none() {
        assert!(read("agents = []\n").unwrap().agents.is_empty());
    }

    #[test]
    fn delegation_defaults_on_but_wrongly_typed_policy_is_refused() {
        let defaults: Settings = toml::from_str("").unwrap();
        assert!(defaults.delegation.enabled && defaults.delegation.requests);
        let off: Settings = toml::from_str("[delegation]\nenabled=false\nrequests=false").unwrap();
        assert!(!off.delegation.enabled && !off.delegation.requests);
        assert!(toml::from_str::<Settings>("[delegation]\nrequests='true'").is_err());
    }

    #[test]
    fn scratch_uses_the_machine_default_or_expands_an_absolute_home_path() {
        assert_eq!(
            Settings::default()
                .scratch_path(Some(Path::new("/home/me")))
                .unwrap(),
            None
        );
        let mut settings = Settings {
            scratch_dir: "~//notes/../scratch".into(),
            ..Settings::default()
        };
        assert_eq!(
            settings.scratch_path(Some(Path::new("/home/me"))).unwrap(),
            Some(PathBuf::from("/home/me/scratch"))
        );
        for value in ["relative", "~another", "/bad\0path"] {
            settings.scratch_dir = value.into();
            assert!(
                settings
                    .scratch_path(Some(Path::new("/home/me")))
                    .unwrap_err()
                    .contains("scratch_dir")
            );
        }
        settings.scratch_dir = "~/scratch".into();
        assert!(settings.scratch_path(None).is_err());
    }

    #[test]
    fn picker_sources_expand_home_and_keep_the_configured_order_without_duplicates() {
        let settings: Settings = toml::from_str(
            "[picker]\nghq = false\nroots = ['~/projects', '/work/a/..', '', '~//projects']",
        )
        .unwrap();
        assert!(!settings.picker.ghq);
        assert_eq!(
            settings
                .picker
                .root_paths(Some(Path::new("/home/me")))
                .unwrap(),
            [PathBuf::from("/home/me/projects"), PathBuf::from("/work")]
        );
        assert!(Settings::default().picker.ghq);
        assert!(Settings::default().picker.roots.is_empty());
    }

    #[test]
    fn picker_roots_do_not_guess_a_working_directory_or_another_users_home() {
        for root in ["relative", "~somebody", "/bad\0path"] {
            let picker = PickerSettings {
                ghq: false,
                roots: vec![root.into()],
            };
            assert!(picker.root_paths(Some(Path::new("/home/me"))).is_err());
        }
        let picker = PickerSettings {
            ghq: false,
            roots: vec!["~".into()],
        };
        assert!(picker.root_paths(None).is_err());
    }

    #[test]
    fn idle_hibernation_defaults_to_thirty_minutes_and_can_be_disabled() {
        assert_eq!(Settings::default().sessions.idle_seconds, 1800);
        let settings: Settings = toml::from_str("[sessions]\nidle_seconds = 0").unwrap();
        assert_eq!(settings.sessions.idle_seconds, 0);
    }

    #[test]
    fn idle_sleep_is_inhibited_by_default_and_can_be_allowed_explicitly() {
        assert!(Settings::default().keep_awake);
        let settings: Settings = toml::from_str("keep_awake = false").unwrap();
        assert!(!settings.keep_awake);
    }

    #[test]
    fn an_unknown_default_profile_is_refused_instead_of_falling_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(
            &path,
            "default_profile = \"missing\"\n[[agents]]\nid = \"work\"\nkind = \"claude\"\n",
        )
        .unwrap();
        let error = load(&path).unwrap_err();
        assert!(error.contains("default_profile"), "{error}");
    }

    #[test]
    fn the_most_a_session_message_may_hold_is_set_in_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "[sessions]\nmax_entry = 1048576\n").unwrap();

        let settings = load(&path).unwrap();

        assert_eq!(settings.sessions.max_entry, 1 << 20);
    }

    #[test]
    fn a_stopped_session_is_kept_thirty_days_unless_set_otherwise() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "[sessions]\nkept_days = 30\n").unwrap();

        assert_eq!(load(&path).unwrap().sessions.kept_days, 30);
        assert_eq!(Settings::default().sessions.kept_days, 7);
    }

    #[test]
    fn the_most_a_link_queues_for_a_device_is_set_in_bytes_or_left_as_the_link_has_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "[link]\nmax_queued = 65536\n").unwrap();

        assert_eq!(load(&path).unwrap().link.max_queued, 64 << 10);
        assert_eq!(
            load(&dir.path().join("none.toml")).unwrap().link.max_queued,
            adroit_link::Limits::default().queued
        );
    }

    #[test]
    fn the_server_is_announced_unless_the_file_turns_it_off() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        assert!(load(&path).unwrap().link.announce);
        std::fs::write(&path, "[link]\nmax_queued = 65536\n").unwrap();
        assert!(load(&path).unwrap().link.announce);
        std::fs::write(&path, "[link]\nannounce = false\n").unwrap();
        assert!(!load(&path).unwrap().link.announce);
    }

    #[test]
    fn a_settings_file_that_does_not_read_is_an_error_naming_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(
            &path,
            "[[agents]]\nid = \"z\"\nkind = \"acp\"\ncommand = \"not a list\"\n",
        )
        .unwrap();

        let error = load(&path).unwrap_err();

        assert!(error.contains(&path.display().to_string()), "{error}");
    }

    #[test]
    fn the_settings_file_is_under_xdg_config_home_when_it_is_absolute() {
        assert_eq!(
            default_path(Some("/x/config".into()), Some("/home/me".into())),
            Some(PathBuf::from("/x/config/adroit/settings.toml"))
        );
        assert_eq!(
            default_path(Some("relative".into()), Some("/home/me".into())),
            Some(PathBuf::from("/home/me/.config/adroit/settings.toml"))
        );
        assert_eq!(default_path(None, None), None);
    }
}
