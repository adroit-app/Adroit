//! The settings file: `$XDG_CONFIG_HOME/adroit-next/settings.toml`, else
//! `~/.config/adroit-next/settings.toml`.
//!
//! ```toml
//! # Claude Code and Codex through acp-adapter, as when no agent is named.
//! [agents.claude]
//! adapter = "claude"
//!
//! [agents.codex]
//! adapter = "codex"
//!
//! # Claude Code planning with Opus, from a program of its own.
//! [agents.planner]
//! adapter = "claude"
//! program = "/opt/claude/bin/claude"
//! model = "opus"
//! permission_mode = "plan"
//! args = ["--verbose"]
//!
//! # A program speaking ACP on its standard input and output.
//! [agents.gemini]
//! command = ["gemini", "--experimental-acp"]
//! acp_sdk = "5.6.1"
//!
//! [sessions]
//! max_entry = 33554432
//! kept_days = 30
//!
//! [link]
//! max_queued = 8388608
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

use adroit_protocol::extension::Program;
use adroit_sessions::sessions::{Adapter, AdapterAgent, Agent};
use serde::Deserialize;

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
    /// The agents sessions can be started with, by name.
    #[serde(default = "agents")]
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
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            default_profile: None,
            delegation: adroit_protocol::delegation::Settings::default(),
            scratch_dir: String::new(),
            picker: PickerSettings::default(),
            keep_awake: keep_awake(),
            agents: agents(),
            sessions: SessionSettings::default(),
            link: LinkSettings::default(),
            shell: Program::default(),
            neovim: Program::default(),
            extensions: BTreeMap::new(),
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

/// The agents a machine whose settings name none has: those acp-adapter
/// serves, under the names of their programs.
fn agents() -> BTreeMap<String, Agent> {
    [
        Adapter::Claude,
        Adapter::Codex,
        Adapter::Pi,
        Adapter::Opencode,
    ]
    .into_iter()
    .map(|adapter| {
        (
            adapter.name().to_string(),
            Agent::Adapter(AdapterAgent::new(adapter)),
        )
    })
    .collect()
}

#[derive(Debug, Deserialize)]
pub struct LinkSettings {
    /// The most bytes a link queues for a device before what is sent to it
    /// waits for it to read.
    #[serde(default = "max_queued")]
    pub max_queued: usize,
}

impl Default for LinkSettings {
    fn default() -> Self {
        Self {
            max_queued: max_queued(),
        }
    }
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
    /// How many days a stopped session is kept untouched before its record,
    /// log and images go; its conversation stays in the agent's own record.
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
    30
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
    let mut settings: Settings =
        toml::from_str(text).map_err(|e| format!("{}: {e}", path.display()))?;
    if let Some(profile) = &settings.default_profile
        && !settings.agents.contains_key(profile)
    {
        return Err(format!(
            "{}: default_profile must name a configured agent profile",
            path.display()
        ));
    }
    let home = std::env::var_os("HOME").map(PathBuf::from);
    for (name, agent) in &mut settings.agents {
        if let Agent::Adapter(agent) = agent {
            if matches!(agent.adapter, Adapter::Pi | Adapter::Opencode) && agent.home.is_some() {
                return Err(format!(
                    "{}: agents.{name}: home is unavailable for this adapter",
                    path.display()
                ));
            }
            if agent.adapter == Adapter::Opencode && agent.model.is_some() {
                return Err(format!(
                    "{}: agents.{name}: choose OpenCode's model through its ACP startup options",
                    path.display()
                ));
            }
        }
        if let Agent::Adapter(agent) = agent
            && let Some(value) = &agent.home
        {
            agent.home = Some(
                account_home(value, home.as_deref())
                    .map_err(|error| format!("{}: agents.{name}.home: {error}", path.display()))?,
            );
        }
        if let Agent::Adapter(agent) = agent
            && agent.adapter != Adapter::Claude
            && agent.permission_mode.is_some()
        {
            return Err(format!(
                "{}: agents.{name}: permission_mode is Claude Code's alone",
                path.display()
            ));
        }
    }
    Ok(settings)
}

fn account_home(value: &str, home: Option<&Path>) -> Result<String, String> {
    absolute_directory(value, "home", home)?
        .ok_or_else(|| "home must name an absolute directory or a path under ~/".to_string())?
        .into_os_string()
        .into_string()
        .map_err(|_| "home is not UTF-8".into())
}

/// The settings file when none is given.
pub fn default_path(xdg_config_home: Option<OsString>, home: Option<OsString>) -> Option<PathBuf> {
    Some(
        base(xdg_config_home, home, ".config")?
            .join("adroit-next")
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
    #[cfg(unix)]
    #[test]
    fn account_home_parent_components_follow_the_selected_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let accounts = dir.path().join("accounts");
        let actual = dir.path().join("actual");
        for path in [
            accounts.join("personal"),
            actual.join("native"),
            actual.join("personal"),
        ] {
            std::fs::create_dir_all(path).unwrap();
        }
        std::os::unix::fs::symlink(actual.join("native"), accounts.join("current")).unwrap();
        let selected = accounts.join("current/../personal");
        let resolved = account_home(selected.to_str().unwrap(), None).unwrap();
        assert_eq!(
            std::fs::canonicalize(resolved).unwrap(),
            std::fs::canonicalize(actual.join("personal")).unwrap()
        );
    }
    #[test]
    fn account_homes_expand_only_the_named_users_home_and_never_fall_back() {
        assert_eq!(
            account_home("~/accounts/work", Some(Path::new("/people/me"))).unwrap(),
            "/people/me/accounts/work"
        );
        for value in [
            "",
            "   ",
            "relative",
            "~other/work",
            "$HOME/work",
            "/accounts/\0work",
        ] {
            assert!(
                account_home(value, Some(Path::new("/people/me"))).is_err(),
                "{value:?}"
            );
        }
        assert!(account_home("~/work", None).is_err());
    }
    #[test]
    fn profiles_keep_their_own_native_account_homes_in_retained_launches() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path,"[agents.work]\nadapter = \"claude\"\nhome = \"/accounts/work\"\n[agents.personal]\nadapter = \"codex\"\nhome = \"/accounts/personal\"\n").unwrap();
        let settings = super::load(&path).unwrap();
        for (profile, expected) in [
            ("work", "/accounts/work"),
            ("personal", "/accounts/personal"),
        ] {
            let agent = &settings.agents[profile];
            let record = serde_json::to_value(agent).unwrap();
            assert_eq!(record["home"], expected);
            assert_eq!(serde_json::from_value::<Agent>(record).unwrap(), *agent);
        }
    }
    use std::path::PathBuf;

    use adroit_sessions::sessions::{Adapter, AdapterAgent, Agent};

    use super::*;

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
    fn each_agent_names_its_command_and_the_acp_sdk_it_is_built_with() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(
            &path,
            "[agents.claude]\ncommand = [\"claude-acp\", \"--flag\"]\nacp_sdk = \"5.6.1\"\n",
        )
        .unwrap();

        let settings = load(&path).unwrap();

        assert_eq!(
            settings.agents,
            [(
                "claude".to_string(),
                Agent::Command {
                    command: vec!["claude-acp".into(), "--flag".into()],
                    acp_sdk: "5.6.1".into(),
                }
            )]
            .into()
        );
    }

    fn through_acp_adapter() -> BTreeMap<String, Agent> {
        [
            (
                "claude".to_string(),
                Agent::Adapter(AdapterAgent::new(Adapter::Claude)),
            ),
            (
                "codex".to_string(),
                Agent::Adapter(AdapterAgent::new(Adapter::Codex)),
            ),
            (
                "pi".to_string(),
                Agent::Adapter(AdapterAgent::new(Adapter::Pi)),
            ),
            (
                "opencode".to_string(),
                Agent::Adapter(AdapterAgent::new(Adapter::Opencode)),
            ),
        ]
        .into()
    }

    #[test]
    fn an_agent_acp_adapter_serves_is_named_by_its_adapter() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "[agents.work]\nadapter = \"codex\"\n").unwrap();

        let settings = load(&path).unwrap();

        assert_eq!(
            settings.agents,
            [(
                "work".to_string(),
                Agent::Adapter(AdapterAgent::new(Adapter::Codex))
            )]
            .into()
        );
    }

    #[test]
    fn an_agent_acp_adapter_serves_may_name_its_program_model_mode_and_arguments() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(
            &path,
            "[agents.planner]\nadapter = \"claude\"\nprogram = \"/opt/claude\"\nmodel = \"opus\"\npermission_mode = \"plan\"\nargs = [\"--verbose\"]\n",
        )
        .unwrap();

        let settings = load(&path).unwrap();

        assert_eq!(
            settings.agents["planner"],
            Agent::Adapter(AdapterAgent {
                program: Some("/opt/claude".into()),
                model: Some("opus".into()),
                permission_mode: Some("plan".into()),
                args: vec!["--verbose".into()],
                ..AdapterAgent::new(Adapter::Claude)
            })
        );
    }

    #[test]
    fn an_unknown_default_profile_is_refused_instead_of_falling_back() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(
            &path,
            "default_profile = \"missing\"\n[agents.work]\nadapter = \"claude\"\n",
        )
        .unwrap();
        let error = load(&path).unwrap_err();
        assert!(error.contains("default_profile"), "{error}");
    }

    #[test]
    fn a_permission_mode_is_refused_for_an_agent_that_has_none() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(
            &path,
            "[agents.work]\nadapter = \"codex\"\npermission_mode = \"plan\"\n",
        )
        .unwrap();

        let error = load(&path).unwrap_err();

        assert!(error.contains("work"), "{error}");
        assert!(error.contains("permission_mode"), "{error}");
    }

    #[test]
    fn unsupported_pi_and_opencode_settings_are_refused_before_launch() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        for (provider, field, value) in [
            ("pi", "home", "/private/account"),
            ("opencode", "home", "/private/account"),
            ("opencode", "model", "provider/model"),
        ] {
            std::fs::write(
                &path,
                format!("[agents.work]\nadapter='{provider}'\n{field}='{value}'\n"),
            )
            .unwrap();
            let error = load(&path).unwrap_err();
            assert!(error.contains(field), "{error}");
        }
    }

    #[test]
    fn pi_and_opencode_are_available_without_a_custom_acp_command() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        let settings = load(&path).unwrap();
        assert_eq!(
            settings
                .agents
                .keys()
                .map(String::as_str)
                .collect::<Vec<_>>(),
            ["claude", "codex", "opencode", "pi"]
        );
        for provider in ["pi", "opencode"] {
            std::fs::write(&path, format!("[agents.work]\nadapter='{provider}'\nprogram='/native program'\nargs=['one value', '$HOME; literal']\n")).unwrap();
            let settings = load(&path).unwrap();
            let Agent::Adapter(agent) = &settings.agents["work"] else {
                panic!("expected a managed adapter");
            };
            assert_eq!(agent.adapter.name(), provider);
            assert_eq!(agent.program.as_deref(), Some("/native program"));
            assert_eq!(agent.args, ["one value", "$HOME; literal"]);
        }
    }

    #[test]
    fn with_no_settings_file_the_four_builtin_agents_run_through_acp_adapter() {
        let dir = tempfile::tempdir().unwrap();

        let settings = load(&dir.path().join("settings.toml")).unwrap();

        assert_eq!(settings.agents, through_acp_adapter());
        assert_eq!(
            settings.sessions.max_entry,
            adroit_session_host::run::MAX_ENTRY
        );
    }

    #[test]
    fn the_most_a_session_message_may_hold_is_set_in_bytes() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "[sessions]\nmax_entry = 1048576\n").unwrap();

        let settings = load(&path).unwrap();

        assert_eq!(settings.sessions.max_entry, 1 << 20);
        assert_eq!(settings.agents, through_acp_adapter());
    }

    #[test]
    fn a_stopped_session_is_kept_thirty_days_unless_set_otherwise() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "[sessions]\nkept_days = 7\n").unwrap();

        assert_eq!(load(&path).unwrap().sessions.kept_days, 7);
        assert_eq!(Settings::default().sessions.kept_days, 30);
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
    fn a_settings_file_that_does_not_read_is_an_error_naming_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.toml");
        std::fs::write(&path, "[agents.claude]\ncommand = \"not a list\"\n").unwrap();

        let error = load(&path).unwrap_err();

        assert!(error.contains(&path.display().to_string()), "{error}");
    }

    #[test]
    fn the_settings_file_is_under_xdg_config_home_when_it_is_absolute() {
        assert_eq!(
            default_path(Some("/x/config".into()), Some("/home/me".into())),
            Some(PathBuf::from("/x/config/adroit-next/settings.toml"))
        );
        assert_eq!(
            default_path(Some("relative".into()), Some("/home/me".into())),
            Some(PathBuf::from("/home/me/.config/adroit-next/settings.toml"))
        );
        assert_eq!(default_path(None, None), None);
    }
}
