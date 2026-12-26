//! The server run as the user's service, so it runs from login without a
//! terminal and starts again when it stops: a launchd agent on macOS, a
//! systemd user unit elsewhere.

use std::path::{Path, PathBuf};

/// The launchd label, and the systemd unit's name without its suffix.
const NAME: &str = "app.adroit.serve";
const UNIT: &str = "adroit.service";

const NOT_WRITTEN: &str = "the service is not written: run `adroit service enable`";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Platform {
    Launchd,
    Systemd,
}

impl Platform {
    pub(crate) fn current() -> Self {
        if cfg!(target_os = "macos") {
            Self::Launchd
        } else {
            Self::Systemd
        }
    }
}

/// What the service runs.
#[derive(Clone, Debug)]
pub(crate) struct Plan {
    pub(crate) program: PathBuf,
    pub(crate) state: PathBuf,
    /// The options `serve` is given besides its state folder.
    pub(crate) serve: Vec<String>,
    /// What of `enable`'s environment it runs with: the PATH, where the
    /// agents and the programs they run are found, and where settings are
    /// read.
    pub(crate) environment: Vec<(String, String)>,
    pub(crate) home: PathBuf,
    /// Where the user's systemd units are kept: `XDG_CONFIG_HOME`, or
    /// `~/.config`.
    pub(crate) config: PathBuf,
    /// The folder it runs in, so the paths `serve` is given mean what they
    /// meant where it was enabled.
    pub(crate) dir: PathBuf,
}

impl Plan {
    fn arguments(&self) -> Vec<String> {
        let mut arguments = vec![
            self.program.display().to_string(),
            "serve".into(),
            "--service".into(),
            "--state".into(),
            self.state.display().to_string(),
        ];
        arguments.extend(self.serve.iter().cloned());
        arguments
    }

    fn log(&self) -> PathBuf {
        self.state.join("serve.log")
    }
}

/// A service's definition, and where it is written.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Unit {
    pub(crate) file: PathBuf,
    pub(crate) text: String,
}

pub(crate) fn unit(plan: &Plan, platform: Platform) -> Unit {
    match platform {
        Platform::Launchd => launchd(plan),
        Platform::Systemd => systemd(plan),
    }
}

/// Where launchd finds this user's agent.
fn agent_file(home: &Path) -> PathBuf {
    home.join("Library/LaunchAgents")
        .join(format!("{NAME}.plist"))
}

fn launchd(plan: &Plan) -> Unit {
    let escape = |text: &str| {
        text.replace('&', "&amp;")
            .replace('<', "&lt;")
            .replace('>', "&gt;")
    };
    let arguments: String = plan
        .arguments()
        .iter()
        .map(|argument| format!("\t\t<string>{}</string>\n", escape(argument)))
        .collect();
    // launchd stops the agent's whole process group with it, which would take
    // the session hosts and the terminal host with the server.
    // It also holds back an agent of no stated type, and with it all its
    // sessions run: builds wait while processors are idle.
    let text = format!(
        "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n\
<!DOCTYPE plist PUBLIC \"-//Apple//DTD PLIST 1.0//EN\" \"http://www.apple.com/DTDs/PropertyList-1.0.dtd\">\n\
<plist version=\"1.0\">\n\
<dict>\n\
\t<key>Label</key>\n\
\t<string>{NAME}</string>\n\
\t<key>ProgramArguments</key>\n\
\t<array>\n\
{arguments}\
\t</array>\n\
\t<key>EnvironmentVariables</key>\n\
\t<dict>\n\
{environment}\
\t</dict>\n\
\t<key>WorkingDirectory</key>\n\
\t<string>{dir}</string>\n\
\t<key>RunAtLoad</key>\n\
\t<true/>\n\
\t<key>KeepAlive</key>\n\
\t<true/>\n\
\t<key>AbandonProcessGroup</key>\n\
\t<true/>\n\
\t<key>ProcessType</key>\n\
\t<string>Interactive</string>\n\
\t<key>StandardErrorPath</key>\n\
\t<string>{log}</string>\n\
</dict>\n\
</plist>\n",
        environment = plan
            .environment
            .iter()
            .map(|(name, value)| {
                format!(
                    "\t\t<key>{}</key>\n\t\t<string>{}</string>\n",
                    escape(name),
                    escape(value)
                )
            })
            .collect::<String>(),
        log = escape(&plan.log().display().to_string()),
        dir = escape(&plan.dir.display().to_string()),
    );
    Unit {
        file: agent_file(&plan.home),
        text,
    }
}

fn systemd_word(text: &str) -> String {
    let escaped = text
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('%', "%%")
        .replace('$', "$$");
    format!("\"{escaped}\"")
}

/// A path as a systemd setting takes it whole: as it is, but for its
/// specifiers.
fn systemd_path(path: &Path) -> String {
    path.display().to_string().replace('%', "%%")
}

fn systemd(plan: &Plan) -> Unit {
    let command = plan
        .arguments()
        .iter()
        .map(|argument| systemd_word(argument))
        .collect::<Vec<_>>()
        .join(" ");
    // systemd stops every process of the unit's control group with it, which
    // would take the session hosts and the terminal host with the server.
    let text = format!(
        "[Unit]\n\
Description=Adroit: this machine's sessions\n\
\n\
[Service]\n\
ExecStart={command}\n\
WorkingDirectory={dir}\n\
{environment}\
Restart=always\n\
RestartSec=2\n\
KillMode=process\n\
StandardError=append:{log}\n\
\n\
[Install]\n\
WantedBy=default.target\n",
        environment = plan
            .environment
            .iter()
            .map(|(name, value)| format!(
                "Environment={}\n",
                systemd_word(&format!("{name}={value}"))
            ))
            .collect::<String>(),
        log = systemd_path(&plan.log()),
        dir = systemd_path(&plan.dir),
    );
    Unit {
        file: plan.config.join("systemd/user").join(UNIT),
        text,
    }
}

/// Where the systemd user manager looks for this user's units: under its own
/// `XDG_CONFIG_HOME`, which a shell may set otherwise, or `~/.config`.
pub(crate) fn manager_config(run: &dyn Run, home: &Path) -> PathBuf {
    run.run("systemctl", &words(&["--user", "show-environment"]))
        .ok()
        .and_then(|told| {
            told.lines()
                .find_map(|line| line.strip_prefix("XDG_CONFIG_HOME=").map(PathBuf::from))
        })
        .filter(|dir| dir.is_absolute())
        .unwrap_or_else(|| home.join(".config"))
}

/// Runs the platform's service manager.
pub(crate) trait Run {
    fn run(&self, program: &str, args: &[String]) -> Result<String, String>;
}

/// The real service manager.
pub(crate) struct System;

impl Run for System {
    fn run(&self, program: &str, args: &[String]) -> Result<String, String> {
        let output = std::process::Command::new(program)
            .args(args)
            .output()
            .map_err(|error| format!("{program}: {error}"))?;
        if output.status.success() {
            Ok(String::from_utf8_lossy(&output.stdout).into_owned())
        } else {
            Err(format!(
                "{program} {}: {}",
                args.join(" "),
                String::from_utf8_lossy(&output.stderr).trim()
            ))
        }
    }
}

fn words(args: &[&str]) -> Vec<String> {
    args.iter().map(|arg| arg.to_string()).collect()
}

/// launchd's name for this user's agents.
fn domain() -> String {
    // SAFETY: getuid cannot fail and touches no memory.
    format!("gui/{}", unsafe { libc::getuid() })
}

/// Takes the agent `loaded` from launchd, and waits until it is gone.
fn unload(loaded: &str, run: &dyn Run) {
    let _ = run.run("launchctl", &words(&["bootout", loaded]));
    // bootout returns while launchd still holds the agent, and loading it
    // again before it is let go fails with an I/O error.
    for _ in 0..50 {
        if run.run("launchctl", &words(&["print", loaded])).is_err() {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(100));
    }
}

/// Has launchd run the agent `file` describes, in place of the one it holds.
/// It then starts at login too.
fn load(file: &Path, run: &dyn Run) -> Result<(), String> {
    let domain = domain();
    let agent = format!("{domain}/{NAME}");
    unload(&agent, run);
    // launchd refuses to load an agent `set_login` disabled.
    run.run("launchctl", &words(&["enable", &agent]))?;
    run.run(
        "launchctl",
        &words(&["bootstrap", &domain, &file.display().to_string()]),
    )
    .map(drop)
}

/// Whether launchd was told not to start the agent at login.
fn kept_from_login(run: &dyn Run) -> Result<bool, String> {
    Ok(disabled(&run.run(
        "launchctl",
        &words(&["print-disabled", &domain()]),
    )?))
}

/// Whether the service `name`, without its suffix, is one of the Adroit this
/// one replaces, whose program is gone with it, or this one's under the name
/// it was built under, which holds the addresses the server listens on.
fn replaced(name: &str, platform: Platform) -> bool {
    let (built_as, prefix, between) = match platform {
        Platform::Launchd => ("app.adroit-next.serve", "app.adroit.", '.'),
        Platform::Systemd => ("adroit-next", "adroit-", '-'),
    };
    name == built_as
        || name
            .strip_prefix(prefix)
            .and_then(|rest| rest.rsplit_once(between))
            .is_some_and(|(_, role)| ["daemon", "gateway", "host"].contains(&role))
}

/// Stops and removes the services the name Adroit was used for before.
pub(crate) fn retire(home: &Path, platform: Platform, run: &dyn Run) -> Result<(), String> {
    let (dir, suffix) = match platform {
        Platform::Launchd => (home.join("Library/LaunchAgents"), ".plist"),
        Platform::Systemd => (manager_config(run, home).join("systemd/user"), ".service"),
    };
    let entries = match std::fs::read_dir(&dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(format!("{}: {error}", dir.display())),
    };
    for entry in entries.flatten() {
        let file = entry.file_name().to_string_lossy().into_owned();
        let Some(name) = file
            .strip_suffix(suffix)
            .filter(|name| replaced(name, platform))
        else {
            continue;
        };
        match platform {
            Platform::Launchd => unload(&format!("{}/{name}", domain()), run),
            Platform::Systemd => {
                let _ = run.run("systemctl", &words(&["--user", "disable", "--now", &file]));
            }
        }
        std::fs::remove_file(entry.path())
            .map_err(|error| format!("{}: {error}", entry.path().display()))?;
    }
    Ok(())
}

/// Writes the service and starts it, or restarts it with what it now runs.
pub(crate) fn enable(unit: &Unit, platform: Platform, run: &dyn Run) -> Result<(), String> {
    write(&unit.file, &unit.text)?;
    match platform {
        // One loaded before runs what it was loaded with until it is
        // loaded again.
        Platform::Launchd => load(&unit.file, run)?,
        Platform::Systemd => {
            run.run("systemctl", &words(&["--user", "daemon-reload"]))?;
            run.run("systemctl", &words(&["--user", "enable", UNIT]))?;
            run.run("systemctl", &words(&["--user", "restart", UNIT]))?;
        }
    }
    Ok(())
}

/// Stops the service and removes it; the sessions it ran go on.
pub(crate) fn disable(unit: &Unit, platform: Platform, run: &dyn Run) -> Result<(), String> {
    match platform {
        Platform::Launchd => {
            let _ = run.run(
                "launchctl",
                &words(&["bootout", &format!("{}/{NAME}", domain())]),
            );
        }
        Platform::Systemd => {
            let _ = run.run("systemctl", &words(&["--user", "disable", "--now", UNIT]));
        }
    }
    match std::fs::remove_file(&unit.file) {
        Ok(()) => {}
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
        Err(error) => return Err(format!("{}: {error}", unit.file.display())),
    }
    if platform == Platform::Systemd {
        run.run("systemctl", &words(&["--user", "daemon-reload"]))?;
    }
    Ok(())
}

/// Restarts the running service, as when its program was updated.
pub(crate) fn restart(home: &Path, platform: Platform, run: &dyn Run) -> Result<(), String> {
    match platform {
        // Not `kickstart`: launchd binds an agent it loaded at login to the
        // program it found then, refuses the first start of an updated one and
        // tries again only 10 s later.
        Platform::Launchd => {
            let file = agent_file(home);
            if !file.exists() {
                return Err(NOT_WRITTEN.into());
            }
            let kept_from_login = kept_from_login(run)?;
            let loaded = load(&file, run);
            if kept_from_login {
                run.run(
                    "launchctl",
                    &words(&["disable", &format!("{}/{NAME}", domain())]),
                )?;
            }
            loaded
        }
        Platform::Systemd => run
            .run("systemctl", &words(&["--user", "restart", UNIT]))
            .map(drop),
    }
}

/// Sets whether the service, once written, starts at login; the server that
/// runs goes on either way.
pub(crate) fn set_login(
    unit: &Unit,
    platform: Platform,
    on: bool,
    run: &dyn Run,
) -> Result<(), String> {
    if !unit.file.exists() {
        return Err(NOT_WRITTEN.into());
    }
    let verb = if on { "enable" } else { "disable" };
    match platform {
        Platform::Launchd => run.run(
            "launchctl",
            &words(&[verb, &format!("{}/{NAME}", domain())]),
        ),
        Platform::Systemd => run.run("systemctl", &words(&["--user", verb, UNIT])),
    }
    .map(drop)
}

/// How the service stands with the platform's service manager.
#[derive(Clone, Copy, Debug, PartialEq, Eq, serde::Serialize)]
pub(crate) struct Status {
    pub(crate) written: bool,
    pub(crate) running: bool,
    /// Whether it starts at login.
    pub(crate) login: bool,
}

pub(crate) fn status(unit: &Unit, platform: Platform, run: &dyn Run) -> Result<Status, String> {
    let written = unit.file.exists();
    let running = match platform {
        Platform::Launchd => run
            .run(
                "launchctl",
                &words(&["print", &format!("{}/{NAME}", domain())]),
            )
            .is_ok_and(|told| told.contains("state = running")),
        Platform::Systemd => run
            .run("systemctl", &words(&["--user", "is-active", UNIT]))
            .is_ok_and(|told| told.trim() == "active"),
    };
    let login = written
        && match platform {
            Platform::Launchd => !kept_from_login(run)?,
            // Not `is-enabled`, which fails for a disabled unit as it does
            // when it cannot tell.
            Platform::Systemd => {
                let told = run.run(
                    "systemctl",
                    &words(&[
                        "--user",
                        "show",
                        "--property=UnitFileState",
                        "--value",
                        UNIT,
                    ]),
                )?;
                told.trim() == "enabled"
            }
        };
    Ok(Status {
        written,
        running,
        login,
    })
}

/// Whether launchd's list of overrides disables the agent, which it says as
/// `disabled`, or as `true` on older systems.
fn disabled(overrides: &str) -> bool {
    overrides
        .lines()
        .filter_map(|line| line.split_once("=>"))
        .any(|(name, value)| {
            name.trim().trim_matches('"') == NAME && ["disabled", "true"].contains(&value.trim())
        })
}

fn write(file: &Path, text: &str) -> Result<(), String> {
    if let Some(dir) = file.parent() {
        std::fs::create_dir_all(dir).map_err(|error| format!("{}: {error}", dir.display()))?;
    }
    std::fs::write(file, text).map_err(|error| format!("{}: {error}", file.display()))
}

#[cfg(test)]
mod tests {
    use std::cell::RefCell;

    use super::*;

    fn plan(home: &Path) -> Plan {
        Plan {
            program: "/opt/Adroit & Co/bin/adroit".into(),
            state: home.join("state"),
            serve: vec!["--listen".into(), "0.0.0.0:7413".into()],
            environment: vec![
                ("PATH".into(), "/usr/bin:/bin".into()),
                ("XDG_CONFIG_HOME".into(), "/c".into()),
            ],
            home: home.into(),
            config: home.join(".config"),
            dir: "/work/my repo".into(),
        }
    }

    #[derive(Default)]
    struct Recorded(RefCell<Vec<String>>);

    impl Run for Recorded {
        fn run(&self, program: &str, args: &[String]) -> Result<String, String> {
            self.0
                .borrow_mut()
                .push(format!("{program} {}", args.join(" ")));
            // Nothing is loaded: launchd has no agent to describe.
            if program == "launchctl" && args.first().is_some_and(|arg| arg == "print") {
                return Err("Could not find service".into());
            }
            Ok(String::new())
        }
    }

    #[test]
    fn launchd_runs_serve_as_an_agent_that_leaves_the_session_hosts_running() {
        let unit = unit(&plan(Path::new("/Users/u")), Platform::Launchd);
        assert_eq!(
            unit.file,
            Path::new("/Users/u/Library/LaunchAgents/app.adroit.serve.plist")
        );
        assert!(
            unit.text
                .contains("<string>/opt/Adroit &amp; Co/bin/adroit</string>\n\t\t<string>serve</string>\n\t\t<string>--service</string>\n\t\t<string>--state</string>\n\t\t<string>/Users/u/state</string>\n\t\t<string>--listen</string>")
        );
        assert!(
            unit.text
                .contains("<key>AbandonProcessGroup</key>\n\t<true/>")
        );
        assert!(unit.text.contains("<key>KeepAlive</key>\n\t<true/>"));
        assert!(unit.text.contains(
            "<key>PATH</key>\n\t\t<string>/usr/bin:/bin</string>\n\t\t<key>XDG_CONFIG_HOME</key>\n\t\t<string>/c</string>"
        ));
        assert!(
            unit.text
                .contains("<string>/Users/u/state/serve.log</string>")
        );
        assert!(
            unit.text
                .contains("<key>WorkingDirectory</key>\n\t<string>/work/my repo</string>")
        );
    }

    #[test]
    fn launchd_holds_back_neither_the_server_nor_what_its_sessions_run() {
        let unit = unit(&plan(Path::new("/Users/u")), Platform::Launchd);
        assert!(
            unit.text
                .contains("<key>ProcessType</key>\n\t<string>Interactive</string>")
        );
    }

    #[test]
    fn systemd_runs_serve_as_a_user_unit_that_leaves_the_session_hosts_running() {
        let unit = unit(&plan(Path::new("/home/u")), Platform::Systemd);
        assert_eq!(
            unit.file,
            Path::new("/home/u/.config/systemd/user/adroit.service")
        );
        assert!(unit.text.contains(
            "ExecStart=\"/opt/Adroit & Co/bin/adroit\" \"serve\" \"--service\" \"--state\" \"/home/u/state\" \"--listen\" \"0.0.0.0:7413\"\n"
        ));
        assert!(unit.text.contains("KillMode=process\n"));
        assert!(unit.text.contains("WorkingDirectory=/work/my repo\n"));
        assert!(unit.text.contains("Restart=always\n"));
        assert!(unit.text.contains("Environment=\"PATH=/usr/bin:/bin\"\n"));
        assert!(unit.text.contains("Environment=\"XDG_CONFIG_HOME=/c\"\n"));
    }

    struct Told(&'static str);

    impl Run for Told {
        fn run(&self, _: &str, _: &[String]) -> Result<String, String> {
            Ok(self.0.into())
        }
    }

    #[test]
    fn units_go_where_the_user_manager_looks_for_them() {
        let home = Path::new("/home/u");
        assert_eq!(
            manager_config(&Told("HOME=/home/u\nXDG_CONFIG_HOME=/home/u/cfg\n"), home),
            Path::new("/home/u/cfg")
        );
        assert_eq!(
            manager_config(&Told("HOME=/home/u\n"), home),
            Path::new("/home/u/.config")
        );
    }

    #[test]
    fn a_systemd_service_is_written_enabled_and_restarted_then_removed() {
        let home = tempfile::tempdir().unwrap();
        let unit = unit(&plan(home.path()), Platform::Systemd);
        let run = Recorded::default();
        enable(&unit, Platform::Systemd, &run).unwrap();
        assert_eq!(std::fs::read_to_string(&unit.file).unwrap(), unit.text);
        assert_eq!(
            *run.0.borrow(),
            [
                "systemctl --user daemon-reload",
                "systemctl --user enable adroit.service",
                "systemctl --user restart adroit.service",
            ]
        );
        run.0.borrow_mut().clear();
        disable(&unit, Platform::Systemd, &run).unwrap();
        assert!(!unit.file.exists());
        assert_eq!(
            *run.0.borrow(),
            [
                "systemctl --user disable --now adroit.service",
                "systemctl --user daemon-reload",
            ]
        );
    }

    #[test]
    fn a_launchd_agent_is_loaded_again_with_what_it_now_runs() {
        let home = tempfile::tempdir().unwrap();
        let unit = unit(&plan(home.path()), Platform::Launchd);
        let run = Recorded::default();
        enable(&unit, Platform::Launchd, &run).unwrap();
        let ran = run.0.borrow();
        assert!(ran[0].starts_with("launchctl bootout gui/"));
        assert!(ran[0].ends_with("/app.adroit.serve"));
        assert!(ran.last().unwrap().starts_with("launchctl bootstrap gui/"));
        assert!(ran.last().unwrap().ends_with("app.adroit.serve.plist"));
    }

    /// A service manager that says `overrides` of what starts at login.
    struct Manager {
        overrides: Result<&'static str, &'static str>,
        ran: RefCell<Vec<String>>,
    }

    impl Manager {
        fn saying(overrides: Result<&'static str, &'static str>) -> Self {
            Self {
                overrides,
                ran: RefCell::default(),
            }
        }
    }

    impl Run for Manager {
        fn run(&self, program: &str, args: &[String]) -> Result<String, String> {
            let ran = format!("{program} {}", args.join(" "));
            let asked = ran.contains("print-disabled") || ran.contains("UnitFileState");
            self.ran.borrow_mut().push(ran);
            if asked {
                return self.overrides.map(Into::into).map_err(Into::into);
            }
            Ok(String::new())
        }
    }

    #[test]
    fn a_service_kept_from_login_is_allowed_before_it_is_loaded() {
        // launchd refuses to load an agent that is disabled.
        let home = tempfile::tempdir().unwrap();
        let unit = unit(&plan(home.path()), Platform::Launchd);
        let run = Recorded::default();
        enable(&unit, Platform::Launchd, &run).unwrap();
        let ran = run.0.borrow();
        let at = |verb: &str| ran.iter().position(|one| one.starts_with(verb)).unwrap();
        assert!(at("launchctl enable gui/") < at("launchctl bootstrap gui/"));
    }

    #[test]
    fn whether_it_starts_at_login_changes_without_touching_the_running_server() {
        let gui = domain();
        let cases = [
            (
                Platform::Launchd,
                true,
                format!("launchctl enable {gui}/app.adroit.serve"),
            ),
            (
                Platform::Launchd,
                false,
                format!("launchctl disable {gui}/app.adroit.serve"),
            ),
            (
                Platform::Systemd,
                true,
                "systemctl --user enable adroit.service".into(),
            ),
            (
                Platform::Systemd,
                false,
                "systemctl --user disable adroit.service".into(),
            ),
        ];
        for (platform, on, expected) in cases {
            let home = tempfile::tempdir().unwrap();
            let unit = unit(&plan(home.path()), platform);
            write(&unit.file, "as enabled, with options").unwrap();
            let run = Recorded::default();

            set_login(&unit, platform, on, &run).unwrap();

            assert_eq!(*run.0.borrow(), [expected]);
            assert_eq!(
                std::fs::read_to_string(&unit.file).unwrap(),
                "as enabled, with options"
            );
        }
    }

    #[test]
    fn a_service_that_is_not_written_cannot_be_set_to_start_at_login() {
        let home = tempfile::tempdir().unwrap();
        for platform in [Platform::Launchd, Platform::Systemd] {
            let unit = unit(&plan(home.path()), platform);
            let run = Recorded::default();
            let why = set_login(&unit, platform, true, &run).unwrap_err();
            assert!(why.contains("adroit service enable"), "{why}");
            assert!(run.0.borrow().is_empty());
        }
    }

    #[test]
    fn a_written_service_starts_at_login_unless_the_manager_was_told_not_to() {
        let cases = [
            (Platform::Launchd, Ok("disabled services = {\n}"), true),
            (
                Platform::Launchd,
                Ok("\t\t\"app.adroit.serve\" => enabled\n"),
                true,
            ),
            (
                Platform::Launchd,
                Ok("\t\t\"app.adroit.serve\" => disabled\n"),
                false,
            ),
            // As macOS before 13 says it.
            (
                Platform::Launchd,
                Ok("\t\t\"app.adroit.serve\" => true\n"),
                false,
            ),
            (
                Platform::Launchd,
                Ok("\t\t\"app.adroit.serve.other\" => disabled\n"),
                true,
            ),
            (Platform::Systemd, Ok("enabled\n"), true),
            (Platform::Systemd, Ok("disabled\n"), false),
        ];
        for (platform, overrides, expected) in cases {
            let home = tempfile::tempdir().unwrap();
            let unit = unit(&plan(home.path()), platform);
            write(&unit.file, "").unwrap();
            let run = Manager::saying(overrides);
            assert_eq!(
                status(&unit, platform, &run).unwrap().login,
                expected,
                "{platform:?} {overrides:?}"
            );
        }
    }

    #[test]
    fn a_manager_that_does_not_answer_is_not_taken_to_start_it_at_login() {
        for platform in [Platform::Launchd, Platform::Systemd] {
            let home = tempfile::tempdir().unwrap();
            let unit = unit(&plan(home.path()), platform);
            write(&unit.file, "").unwrap();
            let run = Manager::saying(Err("Operation not permitted"));
            let why = status(&unit, platform, &run).unwrap_err();
            assert!(why.contains("Operation not permitted"), "{why}");
        }
    }

    #[test]
    fn a_service_that_is_not_written_does_not_start_at_login() {
        let home = tempfile::tempdir().unwrap();
        let unit = unit(&plan(home.path()), Platform::Launchd);
        let status = status(&unit, Platform::Launchd, &Manager::saying(Ok(""))).unwrap();
        assert!(!status.written);
        assert!(!status.login);
    }

    #[test]
    fn a_service_is_retired_where_the_manager_looks_for_it() {
        struct Elsewhere(PathBuf);
        impl Run for Elsewhere {
            fn run(&self, _: &str, _: &[String]) -> Result<String, String> {
                Ok(format!("XDG_CONFIG_HOME={}\n", self.0.display()))
            }
        }
        let home = tempfile::tempdir().unwrap();
        let config = home.path().join("elsewhere");
        let file = config.join("systemd/user/adroit-next.service");
        write(&file, "").unwrap();

        retire(home.path(), Platform::Systemd, &Elsewhere(config)).unwrap();

        assert!(!file.exists());
    }

    #[test]
    fn the_services_the_name_was_used_for_are_stopped_and_removed_and_no_other() {
        let home = tempfile::tempdir().unwrap();
        let cases = [
            (
                Platform::Launchd,
                "Library/LaunchAgents",
                [
                    "app.adroit-next.serve.plist",
                    "app.adroit.default.gateway.plist",
                    "app.adroit.work.host.plist",
                ],
                ["app.adroit.serve.plist", "app.adroit.chat.plist"],
            ),
            (
                Platform::Systemd,
                ".config/systemd/user",
                [
                    "adroit-next.service",
                    "adroit-default-gateway.service",
                    "adroit-work-daemon.service",
                ],
                ["adroit.service", "adroit-chat.service"],
            ),
        ];
        for (platform, dir, gone, kept) in cases {
            let dir = home.path().join(dir);
            std::fs::create_dir_all(&dir).unwrap();
            for file in gone.iter().chain(&kept) {
                std::fs::write(dir.join(file), "").unwrap();
            }
            let run = Recorded::default();

            retire(home.path(), platform, &run).unwrap();

            let ran = run.0.borrow();
            for file in gone {
                assert!(!dir.join(file).exists(), "{file}");
                let name = file.strip_suffix(".plist").unwrap_or(file);
                assert!(
                    ran.iter().any(|one| one.ends_with(name)
                        && (one.contains("bootout") || one.contains("disable --now"))),
                    "{name}: {ran:?}"
                );
            }
            for file in kept {
                assert!(dir.join(file).exists(), "{file}");
                let name = file.strip_suffix(".plist").unwrap_or(file);
                assert!(
                    !ran.iter().any(|one| one.ends_with(&format!("/{name}"))
                        || one.ends_with(&format!(" {name}"))),
                    "{name}: {ran:?}"
                );
            }
        }
    }

    /// launchd, which still holds an agent for a while after `bootout`
    /// returns, and refuses to load it again until it has let it go.
    struct Unloading {
        ran: RefCell<Vec<String>>,
        held_for: std::cell::Cell<u32>,
    }

    impl Run for Unloading {
        fn run(&self, program: &str, args: &[String]) -> Result<String, String> {
            let command = format!("{program} {}", args.join(" "));
            self.ran.borrow_mut().push(command.clone());
            let held = self.held_for.get() > 0;
            if command.starts_with("launchctl print") {
                self.held_for.set(self.held_for.get().saturating_sub(1));
                return if held {
                    Ok("state = not running".into())
                } else {
                    Err("Could not find service".into())
                };
            }
            if command.starts_with("launchctl bootstrap") && held {
                return Err("Bootstrap failed: 5: Input/output error".into());
            }
            Ok(String::new())
        }
    }

    #[test]
    fn a_launchd_agent_is_loaded_again_only_once_launchd_has_let_the_old_one_go() {
        let home = tempfile::tempdir().unwrap();
        let unit = unit(&plan(home.path()), Platform::Launchd);
        let run = Unloading {
            ran: RefCell::default(),
            held_for: std::cell::Cell::new(3),
        };
        enable(&unit, Platform::Launchd, &run).unwrap();
        assert!(
            run.ran
                .borrow()
                .last()
                .unwrap()
                .starts_with("launchctl bootstrap")
        );
    }

    /// launchd holding a loaded agent, which it runs under the terms it was
    /// loaded with and refuses to load while it is disabled.
    struct Launchd {
        disabled: std::cell::Cell<bool>,
        loaded: std::cell::Cell<bool>,
        /// How often it was loaded since.
        loads: std::cell::Cell<u32>,
        refuses: bool,
    }

    impl Launchd {
        fn running(disabled: bool) -> Self {
            Self {
                disabled: disabled.into(),
                loaded: true.into(),
                loads: 0.into(),
                refuses: false,
            }
        }
    }

    impl Run for Launchd {
        fn run(&self, program: &str, args: &[String]) -> Result<String, String> {
            assert_eq!(program, "launchctl");
            match args[0].as_str() {
                "print-disabled" => {
                    let said = if self.disabled.get() {
                        "disabled"
                    } else {
                        "enabled"
                    };
                    return Ok(format!("\t\t\"{NAME}\" => {said}\n"));
                }
                "print" if !self.loaded.get() => return Err("Could not find service".into()),
                "enable" => self.disabled.set(false),
                "disable" => self.disabled.set(true),
                "bootout" => self.loaded.set(false),
                "bootstrap" => {
                    if self.refuses || self.disabled.get() || self.loaded.get() {
                        return Err("Bootstrap failed: 5: Input/output error".into());
                    }
                    assert!(Path::new(&args[2]).exists(), "{}", args[2]);
                    self.loaded.set(true);
                    self.loads.set(self.loads.get() + 1);
                }
                _ => {}
            }
            Ok(String::new())
        }
    }

    #[test]
    fn a_restarted_launchd_agent_is_loaded_again_and_starts_at_login_as_before() {
        for disabled in [false, true] {
            let home = tempfile::tempdir().unwrap();
            let unit = unit(&plan(home.path()), Platform::Launchd);
            write(&unit.file, "as enabled, with options").unwrap();
            let launchd = Launchd::running(disabled);

            restart(home.path(), Platform::Launchd, &launchd).unwrap();

            assert!(launchd.loaded.get());
            assert_eq!(launchd.loads.get(), 1);
            assert_eq!(launchd.disabled.get(), disabled);
            assert_eq!(
                std::fs::read_to_string(&unit.file).unwrap(),
                "as enabled, with options"
            );
        }
    }

    #[test]
    fn a_launchd_agent_that_cannot_be_loaded_again_is_still_kept_from_login() {
        let home = tempfile::tempdir().unwrap();
        let unit = unit(&plan(home.path()), Platform::Launchd);
        write(&unit.file, "").unwrap();
        let launchd = Launchd {
            refuses: true,
            ..Launchd::running(true)
        };

        let why = restart(home.path(), Platform::Launchd, &launchd).unwrap_err();

        assert!(why.contains("Bootstrap failed"), "{why}");
        assert!(launchd.disabled.get());
    }

    #[test]
    fn a_launchd_agent_whose_file_is_gone_is_left_running_rather_than_restarted() {
        let home = tempfile::tempdir().unwrap();
        let launchd = Launchd::running(false);

        let why = restart(home.path(), Platform::Launchd, &launchd).unwrap_err();

        assert!(why.contains("adroit service enable"), "{why}");
        assert!(launchd.loaded.get());
    }

    #[test]
    fn a_systemd_service_is_restarted_as_it_is() {
        let run = Recorded::default();
        restart(Path::new("/home/u"), Platform::Systemd, &run).unwrap();
        assert_eq!(*run.0.borrow(), ["systemctl --user restart adroit.service"]);
    }
}
