//! A native continuation uses the same conversation without concurrent writers.
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::Arc;
use std::time::Duration;

use adroit_protocol::sessions::{Fetched, SessionsReply, SessionsRequest};
use adroit_sessions::sessions::Sessions;
use adroit_sessions::worktrees::{Boxed, Worktrees};
use adroit_term::{Host, Start};
use felis_protocol::codec::{self, WireCodec};
use felis_protocol::frame::Frame;
use felis_protocol::messages::InputMsg;

const EXE: &str = env!("CARGO_BIN_EXE_adroit");

async fn native_link(state: &State) -> adroit_link::Connection {
    use adroit_link::{Identity, byte_stream, connect, local};
    for _ in 0..250 {
        if let Ok(stream) =
            tokio::net::UnixStream::connect(state.dir.path().join(local::SOCKET_FILE)).await
            && let Ok(server) = local::server_in(state.dir.path())
        {
            let (read, write) = byte_stream(stream);
            if let Ok(link) = connect(read, write, &Identity::generate(), server).await {
                return link;
            }
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the native handoff server never listened");
}

async fn native_ask(link: &adroit_link::Connection, request: SessionsRequest) -> SessionsReply {
    let mut stream = link.open("sessions").unwrap();
    stream
        .send(&serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    serde_json::from_slice(&stream.recv().await.unwrap().unwrap()).unwrap()
}

fn native_server(state: &State) -> Coordinator {
    Coordinator(
        Command::new(EXE)
            .args(["serve", "--no-listen", "--no-listen-web", "--state"])
            .arg(state.dir.path())
            .arg("--settings")
            .arg(state.dir.path().join("no-settings.toml"))
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap(),
    )
}

/// Whether the session `id` could be deleted, and was.
async fn deleted(sessions: &Sessions, id: &str) -> bool {
    let request = SessionsRequest::Forget {
        id: id.into(),
        more: vec![],
    };
    matches!(
        sessions.answer(request).await,
        SessionsReply::Forgotten { .. }
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_machine_opens_and_recovers_native_terminals_without_exposing_provider_commands() {
    let state = State::new().await;
    let source = state.session().await;
    let original = state
        .sessions
        .list()
        .await
        .unwrap()
        .into_iter()
        .find(|session| session.id == source)
        .unwrap();
    let server = native_server(&state);
    let link = native_link(&state).await;
    assert_eq!(
        native_ask(&link, SessionsRequest::NativeStatus { id: source.clone() }).await,
        SessionsReply::Native {
            id: source.clone(),
            terminal: None
        }
    );
    assert!(matches!(
        native_ask(
            &link,
            SessionsRequest::Native {
                id: source.clone(),
                cols: 0,
                rows: 24
            }
        )
        .await,
        SessionsReply::Refused { .. }
    ));
    let reply = native_ask(
        &link,
        SessionsRequest::Native {
            id: source.clone(),
            cols: 80,
            rows: 24,
        },
    )
    .await;
    let SessionsReply::Native {
        terminal: Some(terminal),
        ..
    } = reply
    else {
        panic!("{reply:?}");
    };
    eventually("native interface started", async || {
        state.events().contains("native-started")
    })
    .await;
    assert!(state.events().contains("account-preserved"));
    let return_request = SessionsRequest::ReturnNative {
        id: source.clone(),
        terminal: terminal.clone(),
    };
    assert!(matches!(
        native_ask(&link, return_request.clone()).await,
        SessionsReply::Refused { .. }
    ));
    drop(link);
    drop(server);
    let server = native_server(&state);
    let link = native_link(&state).await;
    assert_eq!(
        native_ask(&link, SessionsRequest::NativeStatus { id: source.clone() }).await,
        SessionsReply::Native {
            id: source.clone(),
            terminal: Some(terminal.clone())
        }
    );
    std::fs::write(state.dir.path().join("exit-native"), "exit").unwrap();
    eventually("native interface ended", async || {
        state.events().contains("native-ended")
    })
    .await;
    drop(link);
    drop(server);
    let _server = native_server(&state);
    let link = native_link(&state).await;
    assert_eq!(
        native_ask(&link, SessionsRequest::NativeStatus { id: source.clone() }).await,
        SessionsReply::Native {
            id: source.clone(),
            terminal: Some(terminal)
        }
    );
    let mut resumed = None;
    eventually("native return", async || {
        let reply = native_ask(&link, return_request.clone()).await;
        if let SessionsReply::Started { session } = reply {
            resumed = Some(session);
            true
        } else {
            false
        }
    })
    .await;
    let resumed = resumed.unwrap();
    assert_eq!(resumed.code, original.code);
    assert!(
        std::fs::read_to_string(state.sessions.dir.join(format!("{}.jsonl", resumed.id)))
            .unwrap()
            .contains("native history retained")
    );
    assert_eq!(
        native_ask(&link, SessionsRequest::NativeStatus { id: source.clone() }).await,
        SessionsReply::Native {
            id: source,
            terminal: None
        }
    );
}

fn sessions_in(dir: &Path) -> Sessions {
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/native-agent.pl");
    Sessions {
        profile_source: None,
        default_profile: None,
        correspondence: None,
        grouping: None,
        dir: dir.join("sessions"),
        host: vec![EXE.into(), "session-host".into()],
        agents: [(
            "test".into(),
            serde_json::from_value(serde_json::json!({
                "id": "test",
                "kind": "acp",
                "command": ["perl", script, "acp", dir],
            }))
            .unwrap(),
        )]
        .into(),
        max_entry: 1 << 20,
        worktrees: Arc::new(NoWorktrees),
        surroundings: None,
        asked: Default::default(),
        archive: Default::default(),
        plans: Default::default(),
    }
}

struct NoWorktrees;
impl Worktrees for NoWorktrees {
    fn create<'a>(
        &'a self,
        _: &'a str,
        _: &'a str,
        _: Option<&'a Fetched>,
    ) -> Boxed<'a, Result<String, String>> {
        Box::pin(async { Err("this test creates no worktree".into()) })
    }
    fn remove<'a>(&'a self, _: &'a str) -> Boxed<'a, Result<(), String>> {
        Box::pin(async { Err("this test removes no worktree".into()) })
    }
}

struct State {
    dir: tempfile::TempDir,
    sessions: Sessions,
    terminals: Host,
    terminal_host: Child,
}

impl State {
    async fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        let sessions_dir = dir.path().join("sessions");
        std::fs::create_dir(&sessions_dir).unwrap();
        std::fs::create_dir(dir.path().join("work")).unwrap();
        let sessions = sessions_in(dir.path());
        let socket = dir.path().join("terminals/host.sock");
        let terminal_host = Command::new(EXE)
            .args(["terminal-host", "--socket"])
            .arg(&socket)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let terminals = Host::new(socket);
        let state = Self {
            dir,
            sessions,
            terminals,
            terminal_host,
        };
        eventually("terminal host", async || state.terminals.answers().await).await;
        state
    }

    async fn session(&self) -> String {
        let session = self
            .sessions
            .start(self.dir.path().join("work").to_str().unwrap(), "test", None)
            .await
            .unwrap();
        eventually("initial ACP idle", async || {
            // The launch snapshot starts idle; only the agent's notification
            // establishes the boundary. A status probe would itself be a client
            // that native preparation must wait to disconnect.
            std::fs::read_to_string(self.sessions.dir.join(format!("{}.jsonl", session.id)))
                .unwrap_or_default()
                .split_inclusive('\n')
                .filter(|line| line.ends_with('\n'))
                .filter_map(|line| {
                    serde_json::from_str::<adroit_protocol::session::Entry>(line).ok()
                })
                .any(|entry| {
                    let acp = entry.acp;
                    acp["method"] == "session/update"
                        && acp["params"]["sessionId"] == "native-1"
                        && acp["params"]["update"]["sessionUpdate"] == "state_update"
                        && acp["params"]["update"]["state"] == "idle"
                        && acp["params"]["update"]["background"]
                            .as_array()
                            .is_some_and(Vec::is_empty)
                })
        })
        .await;
        session.id
    }

    fn events(&self) -> String {
        std::fs::read_to_string(self.dir.path().join("events")).unwrap_or_default()
    }

    async fn resume(&self, id: &str) -> adroit_protocol::sessions::Session {
        for _ in 0..250 {
            if let SessionsReply::Started { session } = self
                .sessions
                .answer(SessionsRequest::Resume {
                    id: id.into(),
                    config_options: Vec::new(),
                })
                .await
            {
                return session;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("the native writer never released its conversation");
    }
}

impl Drop for State {
    fn drop(&mut self) {
        let _ = std::fs::write(self.dir.path().join("exit-native"), "exit");
        let _ = std::fs::write(self.dir.path().join("release-initial-idle"), "release");
        let terminals = self.terminals.clone();
        let sessions = self.sessions.clone();
        std::thread::spawn(move || {
            tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap()
                .block_on(async {
                    let _ = terminals.stop().await;
                    for session in sessions.list().await.unwrap_or_default() {
                        let _ = sessions
                            .answer(SessionsRequest::Stop { id: session.id })
                            .await;
                    }
                });
        })
        .join()
        .unwrap();
        let _ = self.terminal_host.kill();
        let _ = self.terminal_host.wait();
    }
}

struct Coordinator(Child);
impl Coordinator {
    fn start(state: &State, source: &str, register: bool) -> Self {
        Self(
            Command::new(std::env::current_exe().unwrap())
                .args([
                    "--exact",
                    "fixture_native_prepare",
                    "--ignored",
                    "--nocapture",
                ])
                .env("ADROIT_NATIVE_TEST_DIR", state.dir.path())
                .env("ADROIT_NATIVE_TEST_SOURCE", source)
                .env(
                    "ADROIT_NATIVE_TEST_REGISTER",
                    if register { "1" } else { "0" },
                )
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::inherit())
                .spawn()
                .unwrap(),
        )
    }
    fn kill(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}
impl Drop for Coordinator {
    fn drop(&mut self) {
        self.kill();
    }
}

#[test]
#[ignore = "a coordinator held in a separate process until its caller kills it"]
fn fixture_native_prepare() {
    let dir = PathBuf::from(std::env::var_os("ADROIT_NATIVE_TEST_DIR").unwrap());
    let source = std::env::var("ADROIT_NATIVE_TEST_SOURCE").unwrap();
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
        .unwrap();
    let sessions = sessions_in(&dir);
    let mut handoff = runtime.block_on(sessions.prepare_native(&source)).unwrap();
    place(
        &dir.join("native-launch.json"),
        &serde_json::to_vec(&handoff.terminal_command(Path::new(EXE)).unwrap()).unwrap(),
    );
    if std::env::var("ADROIT_NATIVE_TEST_REGISTER").unwrap() == "1" {
        let terminal = loop {
            if let Ok(terminal) = std::fs::read_to_string(dir.join("terminal-id")) {
                break terminal;
            }
            std::thread::sleep(Duration::from_millis(20));
        };
        handoff.registered(&terminal).unwrap();
        std::fs::write(dir.join("registered"), "ready").unwrap();
    }
    loop {
        std::thread::sleep(Duration::from_secs(1));
    }
}

/// Writes a file another process reads as soon as it exists, so that it never
/// finds one half written.
fn place(path: &Path, content: &[u8]) {
    let part = path.with_extension("part");
    std::fs::write(&part, content).unwrap();
    std::fs::rename(part, path).unwrap();
}

async fn pending_terminal(state: &State) -> u128 {
    let path = state.dir.path().join("native-launch.json");
    eventually("coordinator prepared", async || path.exists()).await;
    let command: Vec<String> = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    state
        .terminals
        .start(Start {
            command,
            cwd: state.dir.path().to_path_buf(),
            cols: 80,
            rows: 24,
            ..Start::default()
        })
        .await
        .unwrap()
        .id
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_coordinator_crash_before_registration_cannot_start_its_waiting_native_writer() {
    let state = State::new().await;
    let source = state.session().await;
    let mut coordinator = Coordinator::start(&state, &source, false);
    let terminal = pending_terminal(&state).await;
    assert!(!state.events().contains("native-started"));
    coordinator.kill();
    let resumed = state.resume(&source).await;
    eventually("unregistered terminal exited", async || {
        state
            .terminals
            .terminals()
            .await
            .unwrap()
            .iter()
            .all(|found| found.id != terminal || found.exited)
    })
    .await;
    assert!(!state.events().contains("native-started"));
    assert!(resumed.running);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_registered_native_terminal_keeps_its_lease_after_its_coordinator_dies() {
    let state = State::new().await;
    let source = state.session().await;
    let mut coordinator = Coordinator::start(&state, &source, true);
    let terminal = pending_terminal(&state).await;
    place(
        &state.dir.path().join("terminal-id"),
        adroit_term::name_of(terminal).as_bytes(),
    );
    eventually("coordinator registered", async || {
        state.dir.path().join("registered").exists()
    })
    .await;
    coordinator.kill();
    eventually("native writer after coordinator crash", async || {
        state.events().contains("native-started")
    })
    .await;
    assert!(
        state
            .sessions
            .start(state.dir.path().to_str().unwrap(), "test", Some("native-1"))
            .await
            .is_err()
    );
    std::fs::write(state.dir.path().join("exit-native"), "exit").unwrap();
    assert!(state.resume(&source).await.running);
    assert!(
        std::fs::read_dir(state.sessions.dir.join(".native-tui"))
            .unwrap()
            .next()
            .is_none()
    );
}

async fn eventually(phase: &str, mut predicate: impl AsyncFnMut() -> bool) {
    for _ in 0..250 {
        if predicate().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the expected native continuation state never arrived: {phase}");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_native_terminal_excludes_acp_writers_survives_ctrl_c_and_preserves_native_history() {
    let state = State::new().await;
    let original = state.session().await;
    let mut handoff = state.sessions.prepare_native(&original).await.unwrap();
    let command = handoff.terminal_command(Path::new(EXE)).unwrap();
    let private = std::fs::metadata(&command[3]).unwrap();
    assert_eq!(private.permissions().mode() & 0o077, 0);
    let terminal = state
        .terminals
        .start(Start {
            command,
            tags: vec![handoff.tag().to_string()],
            cwd: PathBuf::from(handoff.cwd()),
            cols: 80,
            rows: 24,
            ..Start::default()
        })
        .await
        .unwrap();
    handoff
        .registered(&adroit_term::name_of(terminal.id))
        .unwrap();
    drop(handoff);
    eventually("native interface started", async || {
        state.events().contains("native-started")
    })
    .await;
    assert!(state.events().contains("account-preserved"));
    assert!(
        state
            .sessions
            .cancel_native(&original, &adroit_term::name_of(terminal.id))
            .await
            .is_err()
    );
    assert!(
        !deleted(&state.sessions, &original).await,
        "a live native writer keeps its saved launch and conversation identity"
    );
    assert!(
        state
            .sessions
            .start(state.dir.path().to_str().unwrap(), "test", Some("native-1"))
            .await
            .is_err()
    );
    assert!(matches!(
        state
            .sessions
            .answer(SessionsRequest::Resume {
                id: original.clone(),
                config_options: Vec::new(),
            })
            .await,
        SessionsReply::Refused { .. }
    ));
    let mut attached = state.terminals.attach(terminal.id).await.unwrap();
    let message = InputMsg::KeyBytes(vec![3]);
    let frame = Frame {
        kind: InputMsg::KIND.as_u16(),
        body: &codec::encode(&message),
    }
    .encode()
    .unwrap();
    attached.keys.send(&frame).await.unwrap();
    eventually("native Ctrl+C event", async || {
        state.events().contains("native-interrupted")
    })
    .await;
    assert!(
        state
            .terminals
            .terminals()
            .await
            .unwrap()
            .iter()
            .any(|found| found.id == terminal.id && !found.exited)
    );
    assert!(
        state
            .sessions
            .start(state.dir.path().to_str().unwrap(), "test", Some("native-1"))
            .await
            .is_err()
    );
    std::fs::write(state.dir.path().join("exit-native"), "exit").unwrap();
    let resumed = state.resume(&original).await;
    assert!(resumed.running);
    assert_eq!(resumed.agent, "test");
    assert!(
        std::fs::read_to_string(state.sessions.dir.join(format!("{}.jsonl", resumed.id)))
            .unwrap()
            .contains("native history retained")
    );
    assert_eq!(state.events().matches("native-started").count(), 1);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn native_handoff_waits_for_the_agents_initial_idle_instead_of_the_launch_snapshot() {
    let state = State::new().await;
    std::fs::write(state.dir.path().join("hold-initial-idle"), "hold").unwrap();
    let session = state.session();
    tokio::pin!(session);
    tokio::select! {
        _ = &mut session => panic!("the native fixture returned before the agent's initial idle"),
        _ = eventually("the agent's opening reply", async || state.events().contains("acp-opened-before-idle")) => {},
    }
    assert!(
        tokio::time::timeout(Duration::from_millis(200), &mut session)
            .await
            .is_err(),
        "the agent is still holding its initial idle notification"
    );
    std::fs::write(state.dir.path().join("release-initial-idle"), "release").unwrap();
    let id = session.await;
    let handoff = state.sessions.prepare_native(&id).await.unwrap();
    drop(handoff);
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn abandoning_a_committed_handoff_revokes_a_terminal_that_starts_late() {
    let state = State::new().await;
    let original = state.session().await;
    let handoff = state.sessions.prepare_native(&original).await.unwrap();
    let command = handoff.terminal_command(Path::new(EXE)).unwrap();
    drop(handoff);
    let resumed = state.resume(&original).await;
    let terminal = state
        .terminals
        .start(Start {
            command,
            cwd: state.dir.path().to_path_buf(),
            cols: 80,
            rows: 24,
            ..Start::default()
        })
        .await
        .unwrap();
    eventually("obsolete terminal exit", async || {
        state
            .terminals
            .terminals()
            .await
            .unwrap()
            .iter()
            .all(|found| found.id != terminal.id || found.exited)
    })
    .await;
    assert!(!state.events().contains("native-started"));
    assert!(
        state
            .sessions
            .list()
            .await
            .unwrap()
            .iter()
            .any(|found| found.id == resumed.id && found.running)
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_failed_native_runner_can_be_revoked_without_restarting_its_coordinator() {
    let state = State::new().await;
    let source = state.session().await;
    let mut handoff = state.sessions.prepare_native(&source).await.unwrap();
    let terminal = state
        .terminals
        .start(Start {
            command: handoff.terminal_command(Path::new(EXE)).unwrap(),
            cwd: PathBuf::from(handoff.cwd()),
            cols: 80,
            rows: 24,
            ..Start::default()
        })
        .await
        .unwrap();
    handoff
        .registered(&adroit_term::name_of(terminal.id))
        .unwrap();
    let work = state.dir.path().join("work");
    let hidden = state.dir.path().join("hidden-work");
    std::fs::rename(&work, &hidden).unwrap();
    drop(handoff);
    eventually("failed runner exited", async || {
        state
            .terminals
            .terminals()
            .await
            .unwrap()
            .iter()
            .all(|found| found.id != terminal.id || found.exited)
    })
    .await;
    std::fs::rename(hidden, work).unwrap();
    state
        .sessions
        .cancel_native(&source, &adroit_term::name_of(terminal.id))
        .await
        .unwrap();
    assert!(state.resume(&source).await.running);
    assert!(!state.events().contains("native-started"));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn retention_resolves_a_finished_native_generation_that_is_not_resumed() {
    let state = State::new().await;
    let source = state.session().await;
    let mut handoff = state.sessions.prepare_native(&source).await.unwrap();
    let terminal = state
        .terminals
        .start(Start {
            command: handoff.terminal_command(Path::new(EXE)).unwrap(),
            cwd: PathBuf::from(handoff.cwd()),
            cols: 80,
            rows: 24,
            ..Start::default()
        })
        .await
        .unwrap();
    handoff
        .registered(&adroit_term::name_of(terminal.id))
        .unwrap();
    drop(handoff);
    eventually("native writer started", async || {
        state.events().contains("native-started")
    })
    .await;
    std::fs::write(state.dir.path().join("exit-native"), "exit").unwrap();
    eventually("finished native terminal", async || {
        state
            .terminals
            .terminals()
            .await
            .unwrap()
            .iter()
            .all(|found| found.id != terminal.id || found.exited)
    })
    .await;
    eventually(
        "finished native generation retained no longer",
        async || deleted(&state.sessions, &source).await,
    )
    .await;
    assert!(
        std::fs::read_dir(state.sessions.dir.join(".native-tui"))
            .unwrap()
            .next()
            .is_none()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_a_window_input_for_the_associated_live_native_console_clears_the_relay_guard() {
    use adroit_delegation::{Party, Store};
    let state = State::new().await;
    let source = state.session().await;
    let recipient = state.sessions.party(&source).unwrap();
    let other = Party {
        code: "other".into(),
        session: "historical-other".into(),
        name: Some("Other conversation".into()),
        cwd: "/other".into(),
    };
    let store = Store::open(&state.dir.path().join("delegation")).unwrap();
    store
        .propose_relay(
            "historical-relay",
            &other,
            std::slice::from_ref(&recipient),
            "Previously approved user words",
            1,
        )
        .unwrap();
    store
        .approve_relay(
            "historical-relay",
            std::slice::from_ref(&recipient.code),
            std::slice::from_ref(&recipient),
            2,
        )
        .unwrap();
    let message = store.pending(&recipient.code).unwrap().remove(0);
    store.begin(&message.draft.id, "prior-host", 3).unwrap();
    store
        .accept(
            &message.draft.id,
            "prior-host",
            4,
            Some("historical-native"),
        )
        .unwrap();
    let can_propose = || {
        store.propose_relay(
            "next-proposal",
            &recipient,
            std::slice::from_ref(&other),
            "New direct user words",
            5,
        )
    };
    assert!(can_propose().is_err());
    let server = native_server(&state);
    let link = native_link(&state).await;
    let note = async |terminal: &str| {
        let mut stream = link.open("relays").unwrap();
        stream
            .send(serde_json::json!({"op":"wrote","terminal":terminal}).to_string())
            .await
            .unwrap();
        serde_json::from_slice::<adroit_protocol::relay::Reply>(
            &stream.recv().await.unwrap().unwrap(),
        )
        .unwrap()
    };
    assert_eq!(
        note("00000000000000000000000000000000").await,
        adroit_protocol::relay::Reply::Written { conversation: None }
    );
    assert!(can_propose().is_err());
    let native = native_ask(
        &link,
        SessionsRequest::Native {
            id: source.clone(),
            cols: 80,
            rows: 24,
        },
    )
    .await;
    let SessionsReply::Native {
        terminal: Some(terminal),
        ..
    } = native
    else {
        panic!("{native:?}")
    };
    eventually("native interface started", async || {
        state.events().contains("native-started")
    })
    .await;
    let input = link.open(format!("terminal/{terminal}")).unwrap();
    let body = InputMsg::KeyBytes(b"\r".to_vec());
    let frame = Frame {
        kind: InputMsg::KIND.as_u16(),
        body: &codec::encode(&body),
    }
    .encode()
    .unwrap();
    input.send(frame).await.unwrap();
    assert_eq!(
        note(&terminal).await,
        adroit_protocol::relay::Reply::Written {
            conversation: Some(recipient.code.clone())
        }
    );
    assert!(can_propose().is_ok());
    input.reset("the owned console input was recorded");
    drop(link);
    drop(server);
}
