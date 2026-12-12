//! Native account operations use the session profile without opening a conversation.
mod common;
use std::io::Write;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

const EXE: &str = env!("CARGO_BIN_EXE_adroit-next");

/// The agent of `provider` set up under the id `work` with its own program,
/// account folder and arguments.
fn set_up(dir: &Path, provider: &str) -> serde_json::Value {
    let program = dir.join("native-account");
    std::fs::write(&program, include_bytes!("account-agent.pl")).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    let folder = if provider == "claude" {
        "configDir"
    } else {
        "home"
    };
    let mut agent = serde_json::json!({
        "id": "work",
        "kind": provider,
        "program": program,
        "args": ["--provider-setting", "one value"],
    });
    agent[folder] = serde_json::json!(dir.join("selected account"));
    agent
}

fn ambient(command: &mut Command, dir: &Path) {
    command.env("ACCOUNT_FIXTURE_LOG", dir.join("events.jsonl"));
    command.env("HOME", dir.join("machine-user"));
    command.env("CLAUDE_CONFIG_DIR", dir.join("ambient-claude"));
    command.env("CODEX_HOME", dir.join("ambient-codex"));
}

/// Asks a session host whether `agent` is signed in, telling it the agent
/// on its standard input as the server does.
fn account_status(dir: &Path, agent: serde_json::Value) -> std::process::Output {
    let mut command = Command::new(EXE);
    command
        .args(["session-host", "--account-status", "--startup-stdin"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    ambient(&mut command, dir);
    let mut child = command.spawn().unwrap();
    let startup = adroit_sessions::startup::HostStartup {
        agent: serde_json::from_value(agent).unwrap(),
        meta: None,
    };
    child
        .stdin
        .take()
        .unwrap()
        .write_all(&startup.bytes().unwrap())
        .unwrap();
    child.wait_with_output().unwrap()
}

/// The sign-in adroit-chat starts from a terminal for the agent set up as
/// `work`, in the settings a server of the state folder `state` runs with.
fn sign_in(dir: &Path, provider: &str) -> Command {
    let state = dir.join("state");
    std::fs::create_dir_all(&state).unwrap();
    let settings = dir.join("settings.toml");
    let agents = serde_json::json!({ "agents": [set_up(dir, provider)] });
    std::fs::write(&settings, toml::to_string(&agents).unwrap()).unwrap();
    std::fs::write(
        state.join("request-settings.json"),
        serde_json::to_vec(&settings).unwrap(),
    )
    .unwrap();
    let mut command = Command::new(EXE);
    command
        .arg(format!("--acp-{provider}-login"))
        .args(["--agent=work", "--login"])
        .env("ADROIT_STATE", &state);
    ambient(&mut command, dir);
    command
}

fn events(dir: &Path) -> Vec<serde_json::Value> {
    std::fs::read_to_string(dir.join("events.jsonl"))
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect()
}

fn selected(dir: &Path, provider: &str, event: &serde_json::Value) {
    assert_eq!(
        event[provider],
        dir.join("selected account").to_str().unwrap()
    );
    assert_eq!(event["home"], dir.join("machine-user").to_str().unwrap());
}

#[test]
fn native_account_status_uses_the_selected_home_and_arguments_without_a_conversation() {
    for provider in ["claude", "codex"] {
        let dir = tempfile::tempdir().unwrap();
        let output = account_status(dir.path(), set_up(dir.path(), provider));
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&output.stdout).unwrap(),
            "signed_out"
        );
        let events = events(dir.path());
        selected(dir.path(), provider, &events[0]);
        let methods: Vec<_> = events
            .iter()
            .filter_map(|event| event["method"].as_str())
            .collect();
        match provider {
            "claude" => assert!(methods.is_empty()),
            "codex" => {
                assert!(methods.contains(&"account/read"));
                assert!(
                    methods.iter().all(
                        |method| ["initialize", "initialized", "account/read"].contains(method)
                    )
                );
            }
            _ => unreachable!(),
        }
    }
}

#[test]
fn native_login_retains_the_account_terminal_input_and_native_exit_status() {
    for provider in ["claude", "codex"] {
        let dir = tempfile::tempdir().unwrap();
        let mut child = sign_in(dir.path(), provider)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child
            .stdin
            .take()
            .unwrap()
            .write_all(b"OWNED_TERMINAL_INPUT\n")
            .unwrap();
        let output = child.wait_with_output().unwrap();
        assert_eq!(
            output.status.code(),
            Some(23),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        assert_eq!(
            String::from_utf8(output.stdout).unwrap(),
            "Native login received its terminal input\n"
        );
        let events = events(dir.path());
        assert_eq!(events.len(), 2);
        assert_eq!(events[1]["loginInputReceived"], true);
        selected(dir.path(), provider, &events[0]);
        let expected = match provider {
            "claude" => serde_json::json!(["auth", "login", "--claudeai"]),
            _ => serde_json::json!(["login"]),
        };
        assert_eq!(events[0]["args"], expected);
    }
}

#[test]
fn an_unavailable_configured_program_is_unknown_without_falling_back_to_another_account() {
    let dir = tempfile::tempdir().unwrap();
    for provider in ["claude", "codex"] {
        let missing: PathBuf = dir.path().join("missing-native-program");
        let mut agent = set_up(dir.path(), provider);
        agent["program"] = serde_json::json!(missing);
        let output = account_status(dir.path(), agent);
        assert!(output.status.success());
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&output.stdout).unwrap(),
            "unknown"
        );
    }
}

struct TerminalFixture {
    host: adroit_term::Host,
    child: std::process::Child,
}

impl Drop for TerminalFixture {
    fn drop(&mut self) {
        let host = self.host.clone();
        let _ = std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(async {
                let _ = tokio::time::timeout(std::time::Duration::from_secs(3), host.stop()).await;
            });
        })
        .join();
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[tokio::test]
async fn native_login_keeps_a_real_felis_terminal_for_the_user() {
    use adroit_term::{Host, Start};
    use std::time::Duration;
    for provider in ["claude", "codex"] {
        let dir = tempfile::tempdir().unwrap();
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        let socket = dir.path().join("terminal.sock");
        let host = Host::new(&socket);
        let _fixture = TerminalFixture {
            host: host.clone(),
            child: Command::new(EXE)
                .args(["terminal-host", "--socket"])
                .arg(&socket)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .unwrap(),
        };
        tokio::time::timeout(Duration::from_secs(5), async {
            while !host.answers().await {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        let configured = sign_in(dir.path(), provider);
        let command = std::iter::once(configured.get_program())
            .chain(configured.get_args())
            .map(|arg| arg.to_str().unwrap().to_string())
            .collect();
        let env = configured
            .get_envs()
            .map(|(key, value)| {
                (
                    key.to_str().unwrap().to_string(),
                    value.unwrap().to_str().unwrap().to_string(),
                )
            })
            .collect();
        let terminal = host
            .start(Start {
                command,
                env,
                cwd: dir.path().to_path_buf(),
                cols: 80,
                rows: 24,
                ..Start::default()
            })
            .await
            .unwrap();
        host.input(terminal.id, "OWNED_TERMINAL_INPUT", &["enter".into()], None)
            .await
            .unwrap();
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if dir.path().join("events.jsonl").exists()
                    && events(dir.path())
                        .iter()
                        .any(|event| event["loginInputReceived"] == true)
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();
        let events = events(dir.path());
        selected(dir.path(), provider, &events[0]);
        assert_eq!(
            events[0]["tty"], true,
            "native login must retain the user's PTY"
        );
    }
}

async fn ask_profile(
    connection: &adroit_link::Connection,
    request: adroit_protocol::profiles::ProfilesRequest,
) -> adroit_protocol::profiles::ProfilesReply {
    let mut stream = connection.open("profiles").unwrap();
    stream
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let reply = tokio::time::timeout(std::time::Duration::from_secs(10), stream.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    serde_json::from_slice(&reply).unwrap()
}

#[tokio::test]
async fn profile_edits_and_account_operations_share_the_live_machine_snapshot() {
    use adroit_protocol::profiles::{Edit, ProfilesReply, ProfilesRequest};
    use std::time::Duration;
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let machine_home = dir.path().join("machine-user");
    std::fs::create_dir(&machine_home).unwrap();
    let program = dir.path().join("native-account");
    std::fs::write(&program, include_bytes!("account-agent.pl")).unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
    let settings = dir.path().join("settings.toml");
    std::fs::write(&settings, format!("keep_awake=false\ndefault_profile='work'\n[[agents]]\nid='work'\nkind='claude'\nprogram={:?}\nconfigDir={:?}\nargs=['--provider-setting', 'one value']\n", program.to_str().unwrap(), dir.path().join("account-A").to_str().unwrap())).unwrap();
    let host = adroit_term::Host::new(state.join("terminals/host.sock"));
    let mut server = Command::new(EXE);
    server
        .args(["serve", "--no-listen", "--no-listen-web", "--state"])
        .arg(&state)
        .arg("--settings")
        .arg(&settings)
        .env("HOME", &machine_home)
        .env("ACCOUNT_FIXTURE_LOG", dir.path().join("events.jsonl"))
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    let _server = TerminalFixture {
        host: host.clone(),
        child: server.spawn().unwrap(),
    };
    let stream = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if let Ok(stream) =
                tokio::net::UnixStream::connect(state.join(adroit_link::local::SOCKET_FILE)).await
            {
                break stream;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let (read, write) = adroit_link::byte_stream(stream);
    let connection = adroit_link::connect(
        read,
        write,
        &adroit_link::Identity::generate(),
        adroit_link::local::server_in(&state).unwrap(),
    )
    .await
    .unwrap();
    let ProfilesReply::Listed { catalog: before } =
        ask_profile(&connection, ProfilesRequest::List).await
    else {
        panic!("expected editable profiles");
    };
    let profile = &before.profiles[0];
    assert_eq!(profile.id, "work");
    assert!(
        matches!(ask_profile(&connection, ProfilesRequest::Status {profile: "work".into(), revision: profile.revision.clone()}).await, ProfilesReply::Status {status, ..} if status == "signed_out")
    );
    let mut definition = profile.definition.clone();
    definition["configDir"] = serde_json::json!(dir.path().join("account-B"));
    let ProfilesReply::Listed { catalog: after } = ask_profile(
        &connection,
        ProfilesRequest::Edit {
            revision: before.revision.clone(),
            change: Edit::Save {
                id: "work".into(),
                definition,
            },
        },
    )
    .await
    else {
        panic!("expected saved profiles");
    };
    let log = std::fs::read(dir.path().join("events.jsonl")).unwrap();
    for request in [
        ProfilesRequest::Status {
            profile: "work".into(),
            revision: profile.revision.clone(),
        },
        ProfilesRequest::Login {
            profile: "work".into(),
            revision: profile.revision.clone(),
            cols: 80,
            rows: 24,
        },
    ] {
        assert!(matches!(
            ask_profile(&connection, request).await,
            ProfilesReply::Refused { .. }
        ));
    }
    assert_eq!(std::fs::read(dir.path().join("events.jsonl")).unwrap(), log);
    assert!(!host.answers().await);
    assert!(matches!(
        ask_profile(
            &connection,
            ProfilesRequest::Edit {
                revision: before.revision,
                change: Edit::Remove { id: "work".into() }
            }
        )
        .await,
        ProfilesReply::Refused { .. }
    ));
    let ProfilesReply::Login { terminal } = ask_profile(
        &connection,
        ProfilesRequest::Login {
            profile: "work".into(),
            revision: after.profiles[0].revision.clone(),
            cols: 80,
            rows: 24,
        },
    )
    .await
    else {
        panic!("expected the selected account's login terminal");
    };
    host.input(
        adroit_term::id_of(&terminal.id).unwrap(),
        "OWNED_TERMINAL_INPUT",
        &["enter".into()],
        None,
    )
    .await
    .unwrap();
    tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            if events(dir.path())
                .iter()
                .any(|event| event["loginInputReceived"] == true)
            {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let events = events(dir.path());
    let login = events.iter().find(|event| event["tty"] == true).unwrap();
    assert_eq!(
        login["claude"],
        dir.path().join("account-B").to_str().unwrap()
    );
    assert_eq!(login["home"], machine_home.to_str().unwrap());
    assert_eq!(
        std::fs::read_dir(state.join("sessions"))
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
            .count(),
        0
    );
}
