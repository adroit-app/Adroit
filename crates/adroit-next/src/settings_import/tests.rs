use super::*;

const OLD: &str = r#"
profile = "work"
zoom = 1.1
keep_awake = true
scratch_dir = "~/scratch"
rename_sessions = true

[[profiles]]
id = "work"
name = "Work"
agent = "claude"
home = "~/.claude-work"
[profiles.launch]
command = ["/opt/claude", "--verbose"]
via_shell = false
[profiles.launch.env]
[profiles.claude]
model = "opus"
permission_mode = "plan"
disallowed_tools = ["Bash"]

[[profiles]]
id = "codex"
name = "Codex"
agent = "codex"
[profiles.launch]
command = []
via_shell = true
[profiles.launch.env]
TOKEN = "x"
[profiles.codex]
model = ""
reasoning_effort = "high"

[delegation]
enabled = true

[picker]
ghq = false
roots = ["~/src"]

[shell]
command = ["fish"]
"#;

#[test]
fn what_the_new_settings_have_is_carried_and_each_profile_becomes_an_agent() {
    let imported = translate(OLD).unwrap();
    let new: toml::Table = toml::from_str(&imported.settings).unwrap();
    let expected: toml::Table = toml::from_str(
        r#"
        default_profile = "work"
        keep_awake = true
        scratch_dir = "~/scratch"
        [delegation]
        enabled = true
        [picker]
        ghq = false
        roots = ["~/src"]
        [agents.work]
        adapter = "claude"
        home = "~/.claude-work"
        program = "/opt/claude"
        args = ["--verbose"]
        model = "opus"
        permission_mode = "plan"
        [agents.codex]
        adapter = "codex"
        "#,
    )
    .unwrap();
    assert_eq!(new, expected);
}

#[test]
fn what_has_no_place_in_the_new_settings_is_told() {
    let imported = translate(OLD).unwrap();
    assert_eq!(
        imported.dropped,
        [
            "profiles.codex.codex.reasoning_effort",
            "profiles.codex.launch.env",
            "profiles.codex.launch.via_shell",
            "profiles.codex.name",
            "profiles.work.claude.disallowed_tools",
            "profiles.work.name",
            "rename_sessions",
            "shell",
            "zoom",
        ]
    );
}

#[test]
fn the_translation_is_settings_the_new_adroit_reads() {
    let imported = translate(OLD).unwrap();
    let settings: crate::settings::Settings = toml::from_str(&imported.settings).unwrap();
    assert_eq!(settings.agents.len(), 2);
}

#[test]
fn settings_that_are_not_toml_are_refused() {
    assert!(translate("profile = ").is_err());
}

#[test]
fn the_new_settings_are_written_where_none_are() {
    let folder = tempfile::tempdir().unwrap();
    let old = folder.path().join("old.toml");
    std::fs::write(&old, OLD).unwrap();
    let new = folder.path().join("adroit-next").join("settings.toml");
    let dropped = import(&old, &new).unwrap();
    assert!(dropped.contains(&"zoom".to_string()));
    let written: toml::Table = toml::from_str(&std::fs::read_to_string(&new).unwrap()).unwrap();
    assert_eq!(written["default_profile"].as_str(), Some("work"));
}

#[test]
fn settings_already_there_are_left_as_they_are() {
    let folder = tempfile::tempdir().unwrap();
    let old = folder.path().join("old.toml");
    std::fs::write(&old, OLD).unwrap();
    let new = folder.path().join("settings.toml");
    std::fs::write(&new, "keep_awake = false\n").unwrap();
    assert!(import(&old, &new).is_err());
    assert_eq!(
        std::fs::read_to_string(&new).unwrap(),
        "keep_awake = false\n"
    );
}

fn loaded(old: &str) -> (crate::settings::Settings, Vec<String>) {
    let folder = tempfile::tempdir().unwrap();
    let from = folder.path().join("old.toml");
    std::fs::write(&from, old).unwrap();
    let to = folder.path().join("settings.toml");
    let dropped = import(&from, &to).unwrap();
    (crate::settings::load_required(&to).unwrap(), dropped)
}

#[test]
fn what_an_agent_cannot_be_given_here_is_told_and_not_written() {
    let (settings, dropped) = loaded(
        r#"
        [[profiles]]
        id = "pi"
        agent = "pi"
        home = "/tmp/pi-account"
        [profiles.pi]
        model = "sonnet"

        [[profiles]]
        id = "open"
        agent = "opencode"
        home = "/tmp/open-account"
        [profiles.opencode]
        model = "anthropic/claude"
        "#,
    );
    assert_eq!(settings.agents.len(), 2);
    assert_eq!(
        dropped,
        [
            "profiles.open.home",
            "profiles.open.opencode.model",
            "profiles.pi.home"
        ]
    );
}

#[test]
fn without_a_profile_named_the_first_stays_the_default() {
    let (settings, _) = loaded(
        r#"
        [[profiles]]
        id = "work"
        agent = "claude"
        [[profiles]]
        id = "claude"
        agent = "claude"
        "#,
    );
    assert_eq!(settings.default_profile.as_deref(), Some("work"));
}

#[test]
fn a_setting_turned_off_is_told_too() {
    let (_, dropped) = loaded(
        r#"
        [[profiles]]
        id = "claude"
        agent = "claude"
        [profiles.launch]
        via_shell = false
        [profiles.claude]
        confirm_channel_warning = false
        "#,
    );
    assert_eq!(dropped, ["profiles.claude.claude.confirm_channel_warning"]);
}

#[test]
fn blank_words_of_a_command_are_left_out_as_the_old_adroit_did() {
    let imported = translate(
        r#"
        [[profiles]]
        id = "claude"
        agent = "claude"
        [profiles.launch]
        command = [" ", " /opt/claude ", "", "--verbose"]
        "#,
    )
    .unwrap();
    let new: toml::Table = toml::from_str(&imported.settings).unwrap();
    assert_eq!(
        new["agents"]["claude"]["program"].as_str(),
        Some("/opt/claude")
    );
    assert_eq!(
        new["agents"]["claude"]["args"],
        toml::Value::Array(vec!["--verbose".into()])
    );
}

#[test]
fn a_path_from_home_is_written_the_way_the_new_settings_read_one() {
    let imported = translate(
        r#"
        scratch_dir = "~scratch"
        [picker]
        roots = ["~src", "~/work", "/srv"]
        "#,
    )
    .unwrap();
    let new: toml::Table = toml::from_str(&imported.settings).unwrap();
    assert_eq!(new["scratch_dir"].as_str(), Some("~/scratch"));
    assert_eq!(
        new["picker"]["roots"],
        toml::Value::Array(vec!["~/src".into(), "~/work".into(), "/srv".into()])
    );
}
