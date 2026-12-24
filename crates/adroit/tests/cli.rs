//! The adroit program as it is run: a session host and the server as
//! two processes, reached by a client of this user.

mod common;

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::process::{Child, Command};
use std::time::Duration;

use adroit_link::{Identity, byte_stream, connect, local};
use adroit_protocol::session::{Lines, SessionReply, SessionRequest, line};
use adroit_protocol::sessions::{KeptSession, SessionsReply, SessionsRequest};
use tokio::net::UnixStream;

/// A child process killed when the test ends, however it ends.
struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn adroit(args: &[&str]) -> Running {
    Running(
        Command::new(env!("CARGO_BIN_EXE_adroit"))
            .args(args)
            .spawn()
            .unwrap(),
    )
}

async fn wait_for(path: &Path) {
    for _ in 0..250 {
        if path.exists() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("{} never appeared", path.display());
}

#[tokio::test]
async fn a_client_reaches_a_session_host_through_the_server() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let sessions = state.join("sessions");
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    let _server = adroit(&[
        "serve",
        "--no-listen",
        "--no-listen-web",
        "--state",
        state.to_str().unwrap(),
    ]);
    wait_for(&state.join(local::SOCKET_FILE)).await;
    let socket = sessions.join("s1.sock");
    let mut host = Command::new(env!("CARGO_BIN_EXE_adroit"))
        .args(["session-host", "--startup-stdin", "--socket"])
        .arg(&socket)
        .arg("--log")
        .arg(sessions.join("s1.jsonl"))
        // Set for the agent of an Adroit session, which may run these tests.
        .env_remove("ADROIT_HOST_RECORD")
        .env_remove("ADROIT_HOST_INSTANCE")
        .env_remove("ADROIT_SESSION_SECRET")
        .env_remove("ADROIT_CORRESPONDENCE_DIR")
        .env_remove("ADROIT_CONVERSATION_CODE")
        .stdin(std::process::Stdio::piped())
        .spawn()
        .unwrap();
    {
        use std::io::Write;
        let startup = adroit_sessions::startup::HostStartup {
            agent: serde_json::from_value(serde_json::json!({
                "id": "fake",
                "kind": "acp",
                "command": ["perl", agent],
            }))
            .unwrap(),
            meta: None,
        };
        let mut stdin = host.stdin.take().unwrap();
        stdin.write_all(&startup.bytes().unwrap()).unwrap();
    }
    let _host = Running(host);
    wait_for(&socket).await;

    let stream = UnixStream::connect(state.join(local::SOCKET_FILE))
        .await
        .unwrap();
    let (read, write) = byte_stream(stream);
    let server = local::server_in(&state).unwrap();
    let connection = connect(read, write, &Identity::generate(), server)
        .await
        .unwrap();
    let mut stream = Session::open(&connection, "s1");
    stream.send(SessionRequest::Subscribe { from: 1 }).await;
    let message = stream.next().await;

    let SessionReply::Hello { acp, .. } = serde_json::from_slice(&message).unwrap() else {
        panic!("expected hello");
    };
    assert_eq!((acp.protocol, acp.sdk.as_str()), (2, "5.6.1"));
}

async fn link(state: &Path) -> adroit_link::Connection {
    wait_for(&state.join(local::SOCKET_FILE)).await;
    // A server that was just restarted may not listen yet on the socket its
    // predecessor left.
    let mut stream = None;
    for _ in 0..250 {
        if let Ok(connected) = UnixStream::connect(state.join(local::SOCKET_FILE)).await {
            stream = Some(connected);
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let stream = stream.expect("the server listens");
    let (read, write) = byte_stream(stream);
    connect(
        read,
        write,
        &Identity::generate(),
        local::server_in(state).unwrap(),
    )
    .await
    .unwrap()
}

/// A client's end of a `session/<id>` stream.
struct Session {
    stream: adroit_link::Stream,
    lines: Lines,
    read: VecDeque<Vec<u8>>,
}

impl Session {
    fn open(connection: &adroit_link::Connection, id: &str) -> Self {
        Self {
            stream: connection.open(format!("session/{id}")).unwrap(),
            lines: Lines::default(),
            read: VecDeque::new(),
        }
    }

    async fn send(&self, request: SessionRequest) {
        self.stream.send(line(&request).unwrap()).await.unwrap();
    }

    /// The next line the session host sent.
    async fn next(&mut self) -> Vec<u8> {
        while self.read.is_empty() {
            let message = next(&mut self.stream).await;
            self.read.extend(self.lines.push(&message));
        }
        self.read.pop_front().unwrap()
    }
}

async fn next(stream: &mut adroit_link::Stream) -> Vec<u8> {
    tokio::time::timeout(Duration::from_secs(10), stream.recv())
        .await
        .expect("an answer in time")
        .unwrap()
        .expect("the stream stays open")
}

#[tokio::test]
async fn a_client_whose_agent_needs_a_sign_in_is_told_so_rather_than_of_a_failure() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let agent = Path::new(env!("CARGO_MANIFEST_DIR")).join("../session-host/tests/fake-agent.pl");
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        format!(
            "[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, \"refuse\"]\n",
            agent.display().to_string()
        ),
    )
    .unwrap();
    let _server = adroit(&[
        "serve",
        "--no-listen",
        "--no-listen-web",
        "--state",
        state.to_str().unwrap(),
        "--settings",
        settings.to_str().unwrap(),
    ]);
    let connection = link(&state).await;
    let mut sessions = connection.open("sessions").unwrap();
    sessions
        .send(
            serde_json::to_vec(&SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: dir.path().display().to_string(),
                agent: "fake".into(),
                resume: None,
                worktree: None,
                from: None,
            })
            .unwrap(),
        )
        .await
        .unwrap();

    let reply: SessionsReply = serde_json::from_slice(&next(&mut sessions).await).unwrap();

    let SessionsReply::SignInRequired { reason } = reply else {
        panic!("expected a sign-in to be asked for, got {reply:?}");
    };
    assert!(reason.contains("no session for you"), "{reason}");
}

#[tokio::test]
async fn a_client_starts_a_session_of_an_agent_from_the_settings_and_prompts_it() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        format!(
            "[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}]\n",
            agent.display().to_string()
        ),
    )
    .unwrap();
    let _server = adroit(&[
        "serve",
        "--no-listen",
        "--no-listen-web",
        "--state",
        state.to_str().unwrap(),
        "--settings",
        settings.to_str().unwrap(),
    ]);
    let connection = link(&state).await;
    let mut catalog = connection.open("sessions").unwrap();
    catalog
        .send(
            serde_json::to_vec(&SessionsRequest::Kept {
                agent: "fake".into(),
                cwd: dir.path().display().to_string(),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let SessionsReply::Kept {
        sessions: native_history,
    } = serde_json::from_slice(&next(&mut catalog).await).unwrap()
    else {
        panic!("expected native history");
    };
    let profile_revision = native_history[0].profile_revision.clone();
    assert!(profile_revision.is_some());

    let mut sessions = connection.open("sessions").unwrap();
    sessions
        .send(
            serde_json::to_vec(&SessionsRequest::Start {
                options_cwd: None,
                profile_revision: profile_revision.clone(),
                config_options: Vec::new(),
                cwd: dir.path().display().to_string(),
                agent: "fake".into(),
                resume: None,
                worktree: None,
                from: None,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let reply: SessionsReply = serde_json::from_slice(&next(&mut sessions).await).unwrap();
    let SessionsReply::Started { session } = reply else {
        panic!("expected started, got {reply:?}");
    };
    let mut stream = Session::open(&connection, &session.id);
    stream.send(SessionRequest::Subscribe { from: 1 }).await;
    let hello: SessionReply = serde_json::from_slice(&stream.next().await).unwrap();
    assert!(matches!(hello, SessionReply::Hello { .. }));
    stream.next().await;
    stream.send(SessionRequest::Acp {
            acp: serde_json::json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt", "params": {}}),
        }).await;
    stream.next().await;

    let update: SessionReply = serde_json::from_slice(&stream.next().await).unwrap();
    let SessionReply::Entry(update) = update else {
        panic!("expected the agent's update, got {update:?}");
    };
    assert_eq!(
        PathBuf::from(update.acp["params"]["cwd"].as_str().unwrap()),
        dir.path().canonicalize().unwrap()
    );

    let mut rename = connection.open("sessions").unwrap();
    rename
        .send(
            serde_json::to_vec(&SessionsRequest::Rename {
                id: session.id.clone(),
                title: "Fix the login".into(),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let renamed: SessionsReply = serde_json::from_slice(&next(&mut rename).await).unwrap();
    assert!(
        matches!(renamed, SessionsReply::Renamed {session} if session.title.as_deref() == Some("Fix the login"))
    );
    let mut stop = connection.open("sessions").unwrap();
    stop.send(
        serde_json::to_vec(&SessionsRequest::Stop {
            id: session.id.clone(),
        })
        .unwrap(),
    )
    .await
    .unwrap();
    let stopped: SessionsReply = serde_json::from_slice(&next(&mut stop).await).unwrap();
    assert_eq!(
        stopped,
        SessionsReply::Stopped {
            id: session.id.clone()
        }
    );
    let mut archived = Session::open(&connection, &session.id);
    archived.send(SessionRequest::Subscribe { from: 1 }).await;
    let hello: SessionReply = serde_json::from_slice(&archived.next().await).unwrap();
    let SessionReply::Hello {
        session: kept,
        read_only,
        ..
    } = hello
    else {
        panic!("no archived hello")
    };
    assert!(read_only);
    let mut remembered = false;
    loop {
        let reply: SessionReply = serde_json::from_slice(&archived.next().await).unwrap();
        match reply {
            SessionReply::Entry(entry) if entry.acp["params"]["text"] == "thinking" => {
                remembered = true
            }
            SessionReply::CaughtUp { .. } => break,
            _ => {}
        }
    }
    assert!(remembered);
    let mut resume = connection.open("sessions").unwrap();
    resume
        .send(
            serde_json::to_vec(&SessionsRequest::Start {
                options_cwd: None,
                profile_revision: profile_revision.clone(),
                config_options: Vec::new(),
                cwd: session.cwd,
                agent: session.agent,
                resume: Some(kept.clone()),
                worktree: None,
                from: None,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let resumed: SessionsReply = serde_json::from_slice(&next(&mut resume).await).unwrap();
    let SessionsReply::Started { session: resumed } = resumed else {
        panic!("session was not continued")
    };
    assert_eq!(resumed.title.as_deref(), Some("Fix the login"));
    assert!(session.code.is_some());
    assert_eq!(resumed.code, session.code);
    let mut continued = Session::open(&connection, &resumed.id);
    continued.send(SessionRequest::Subscribe { from: 1 }).await;
    let hello: SessionReply = serde_json::from_slice(&continued.next().await).unwrap();
    assert!(matches!(hello, SessionReply::Hello {session, read_only:false, ..} if session == kept));
    let replayed: SessionReply = serde_json::from_slice(&continued.next().await).unwrap();
    assert!(
        matches!(replayed, SessionReply::Entry(entry) if entry.acp["params"]["said"] == "before")
    );
    let saved_handshake = std::fs::read(
        state
            .join("sessions")
            .join(format!("{}.host.json", resumed.id)),
    )
    .unwrap();
    // A host started by the previous version has no handshake sidecar.
    std::fs::remove_file(
        state
            .join("sessions")
            .join(format!("{}.host.json", resumed.id)),
    )
    .unwrap();
    let mut again = connection.open("sessions").unwrap();
    again
        .send(
            serde_json::to_vec(&SessionsRequest::Start {
                options_cwd: None,
                profile_revision: profile_revision.clone(),
                config_options: Vec::new(),
                cwd: resumed.cwd.clone(),
                agent: resumed.agent.clone(),
                resume: Some(kept.clone()),
                worktree: None,
                from: None,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let reused: SessionsReply = serde_json::from_slice(&next(&mut again).await).unwrap();
    assert!(matches!(reused, SessionsReply::Started {session} if session.id == resumed.id));
    let mut stop = connection.open("sessions").unwrap();
    stop.send(
        serde_json::to_vec(&SessionsRequest::Stop {
            id: resumed.id.clone(),
        })
        .unwrap(),
    )
    .await
    .unwrap();
    let stopped: SessionsReply = serde_json::from_slice(&next(&mut stop).await).unwrap();
    assert!(matches!(stopped, SessionsReply::Stopped { .. }));
    let migrated: serde_json::Value = serde_json::from_slice(
        &std::fs::read(
            state
                .join("sessions")
                .join(format!("{}.host.json", resumed.id)),
        )
        .unwrap(),
    )
    .unwrap();
    let before: serde_json::Value = serde_json::from_slice(&saved_handshake).unwrap();
    assert_eq!(migrated["initialized"], before["initialized"]);
    let mut archived = Session::open(&connection, &resumed.id);
    archived.send(SessionRequest::Subscribe { from: 1 }).await;
    assert!(matches!(
        serde_json::from_slice::<SessionReply>(&archived.next().await).unwrap(),
        SessionReply::Hello {
            read_only: true,
            ..
        }
    ));
    // Continuing an older row inherits that row's current name, not the newest row's.
    let mut rename = connection.open("sessions").unwrap();
    rename
        .send(
            serde_json::to_vec(&SessionsRequest::Rename {
                id: session.id.clone(),
                title: "New name on the original".into(),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    assert!(matches!(
        serde_json::from_slice::<SessionsReply>(&next(&mut rename).await).unwrap(),
        SessionsReply::Renamed { .. }
    ));
    let mut resume = connection.open("sessions").unwrap();
    resume
        .send(
            serde_json::to_vec(&SessionsRequest::Resume {
                id: session.id,
                config_options: Vec::new(),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let SessionsReply::Started { session } =
        serde_json::from_slice::<SessionsReply>(&next(&mut resume).await).unwrap()
    else {
        panic!("original session was not continued")
    };
    assert_eq!(session.title.as_deref(), Some("New name on the original"));
    assert_eq!(session.code, resumed.code);
    let code = session.code.clone().unwrap();
    let mut by_code = Session::open(&connection, &code);
    by_code
        .send(SessionRequest::Subscribe { from: u64::MAX })
        .await;
    assert!(matches!(
        serde_json::from_slice::<SessionReply>(&by_code.next().await).unwrap(),
        SessionReply::Hello {
            read_only: false,
            ..
        }
    ));
    let mut stop = connection.open("sessions").unwrap();
    stop.send(serde_json::to_vec(&SessionsRequest::Stop { id: code }).unwrap())
        .await
        .unwrap();
    assert!(matches!(
        serde_json::from_slice::<SessionsReply>(&next(&mut stop).await).unwrap(),
        SessionsReply::Stopped { .. }
    ));
    // The agent's own history outlives the cached Adroit records.
    for entry in std::fs::read_dir(state.join("sessions")).unwrap() {
        let path = entry.unwrap().path();
        if path
            .extension()
            .is_some_and(|extension| extension == "json")
            && !path.file_name().unwrap().to_string_lossy().starts_with('.')
        {
            std::fs::remove_file(path).unwrap();
        }
    }
    let mut resume = connection.open("sessions").unwrap();
    resume
        .send(
            serde_json::to_vec(&SessionsRequest::Start {
                options_cwd: None,
                profile_revision: profile_revision.clone(),
                config_options: Vec::new(),
                cwd: session.cwd,
                agent: session.agent,
                resume: Some(kept),
                worktree: None,
                from: None,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let SessionsReply::Started { session: restored } =
        serde_json::from_slice::<SessionsReply>(&next(&mut resume).await).unwrap()
    else {
        panic!("agent history was not continued")
    };
    assert_eq!(restored.code, session.code);
    let mut stop = connection.open("sessions").unwrap();
    stop.send(serde_json::to_vec(&SessionsRequest::Stop { id: restored.id }).unwrap())
        .await
        .unwrap();
    assert!(matches!(
        serde_json::from_slice::<SessionsReply>(&next(&mut stop).await).unwrap(),
        SessionsReply::Stopped { .. }
    ));
}

#[tokio::test]
async fn with_no_agent_set_up_claude_code_runs_through_acp_adapter_inside_the_session_host() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    // `claude` on the path is a stand-in that echoes each prompt.
    let bin = dir.path().join("bin");
    std::fs::create_dir(&bin).unwrap();
    std::os::unix::fs::symlink(
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../session-host/tests/fake-claude.pl"),
        bin.join("claude"),
    )
    .unwrap();
    let path = std::env::join_paths(
        std::iter::once(bin).chain(std::env::split_paths(&std::env::var_os("PATH").unwrap())),
    )
    .unwrap();
    let _server = Running(
        Command::new(env!("CARGO_BIN_EXE_adroit"))
            .args(["serve", "--no-listen", "--no-listen-web", "--state"])
            .arg(&state)
            .arg("--settings")
            .arg(dir.path().join("none.toml"))
            .env("PATH", path)
            .env("CLAUDE_CONFIG_DIR", dir.path().join("claude"))
            .spawn()
            .unwrap(),
    );
    let connection = link(&state).await;

    let mut sessions = connection.open("sessions").unwrap();
    sessions
        .send(
            serde_json::to_vec(&SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: dir.path().display().to_string(),
                agent: "claude".into(),
                resume: None,
                worktree: None,
                from: None,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let reply: SessionsReply = serde_json::from_slice(&next(&mut sessions).await).unwrap();
    let SessionsReply::Started { session } = reply else {
        panic!("expected started, got {reply:?}");
    };
    let session_id = session.id.clone();
    let mut stream = Session::open(&connection, &session.id);
    stream.send(SessionRequest::Subscribe { from: 1 }).await;
    let hello: SessionReply = serde_json::from_slice(&stream.next().await).unwrap();
    let SessionReply::Hello { acp, session, .. } = hello else {
        panic!("expected hello, got {hello:?}");
    };
    assert_eq!((acp.protocol, acp.sdk.as_str()), (2, "5.6.1"));
    stream
        .send(SessionRequest::Acp {
            acp: serde_json::json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt", "params": {
                "sessionId": session,
                "prompt": [{"type": "text", "text": "hi"}],
            }}),
        })
        .await;

    while !String::from_utf8(stream.next().await)
        .unwrap()
        .contains("echo: hi")
    {}

    // Nothing else ends its session host: the stand-in never quits.
    let mut release = connection.open("sessions").unwrap();
    release
        .send(serde_json::to_vec(&SessionsRequest::Release { id: session_id }).unwrap())
        .await
        .unwrap();
    let released: SessionsReply = serde_json::from_slice(&next(&mut release).await).unwrap();
    assert!(
        matches!(released, SessionsReply::Released { .. }),
        "{released:?}"
    );
}

#[tokio::test]
async fn a_stopped_session_is_listed_as_not_running() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        format!(
            "[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}]\n",
            agent.display().to_string()
        ),
    )
    .unwrap();
    let _server = adroit(&[
        "serve",
        "--no-listen",
        "--no-listen-web",
        "--state",
        state.to_str().unwrap(),
        "--settings",
        settings.to_str().unwrap(),
    ]);
    let connection = link(&state).await;
    let ask = async |request: SessionsRequest| -> SessionsReply {
        let mut stream = connection.open("sessions").unwrap();
        stream
            .send(serde_json::to_vec(&request).unwrap())
            .await
            .unwrap();
        serde_json::from_slice(&next(&mut stream).await).unwrap()
    };
    let SessionsReply::Started { session } = ask(SessionsRequest::Start {
        options_cwd: None,
        profile_revision: None,
        config_options: Vec::new(),
        cwd: dir.path().display().to_string(),
        agent: "fake".into(),
        resume: None,
        worktree: None,
        from: None,
    })
    .await
    else {
        panic!("expected started");
    };

    let stream = connection.open(format!("session/{}", session.id)).unwrap();
    stream
        .send(line(&SessionRequest::Stop).unwrap())
        .await
        .unwrap();

    let mut running = true;
    for _ in 0..250 {
        let SessionsReply::Sessions { sessions, .. } = ask(SessionsRequest::List).await else {
            panic!("expected the list");
        };
        running = sessions[0].running;
        if !running {
            assert_eq!(
                sessions[0].state,
                Some(adroit_protocol::sessions::SessionState::Stopped)
            );
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!running);
}

#[tokio::test]
async fn a_session_whose_agent_asks_for_permission_is_listed_as_waiting_until_answered() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        format!(
            "[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}]\n",
            agent.display().to_string()
        ),
    )
    .unwrap();
    let _server = adroit(&[
        "serve",
        "--no-listen",
        "--no-listen-web",
        "--state",
        state.to_str().unwrap(),
        "--settings",
        settings.to_str().unwrap(),
    ]);
    let connection = link(&state).await;
    let ask = async |request: SessionsRequest| -> SessionsReply {
        let mut stream = connection.open("sessions").unwrap();
        stream
            .send(serde_json::to_vec(&request).unwrap())
            .await
            .unwrap();
        serde_json::from_slice(&next(&mut stream).await).unwrap()
    };
    let waiting = async || -> bool {
        let SessionsReply::Sessions { sessions, .. } = ask(SessionsRequest::List).await else {
            panic!("expected the list");
        };
        sessions[0].waiting
    };
    let SessionsReply::Started { session } = ask(SessionsRequest::Start {
        options_cwd: None,
        profile_revision: None,
        config_options: Vec::new(),
        cwd: dir.path().display().to_string(),
        agent: "fake".into(),
        resume: None,
        worktree: None,
        from: None,
    })
    .await
    else {
        panic!("expected started");
    };
    assert!(!session.waiting);
    let mut stream = Session::open(&connection, &session.id);
    stream.send(SessionRequest::Subscribe { from: 1 }).await;
    stream.next().await;
    stream.next().await;
    stream.send(SessionRequest::Acp {
            acp: serde_json::json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt", "params": {}}),
        }).await;
    for _ in 0..2 {
        stream.next().await;
    }
    let SessionReply::Entry(permission) =
        serde_json::from_slice::<SessionReply>(&stream.next().await).unwrap()
    else {
        panic!("expected permission question");
    };
    assert_eq!(permission.acp["method"], "session/request_permission");

    assert!(waiting().await);

    stream.send(SessionRequest::Acp {
            acp: serde_json::json!({"jsonrpc": "2.0", "id": permission.acp["id"], "result": {"outcome": {"outcome": "selected"}}}),
        }).await;
    stream.next().await;
    assert!(!waiting().await);
}

#[tokio::test]
async fn a_session_host_runs_from_a_copy_that_outlives_a_restart_while_stale_copies_go() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        format!(
            "[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}]\n",
            agent.display().to_string()
        ),
    )
    .unwrap();
    let serve = || {
        adroit(&[
            "serve",
            "--no-listen",
            "--no-listen-web",
            "--state",
            state.to_str().unwrap(),
            "--settings",
            settings.to_str().unwrap(),
        ])
    };
    let server = serve();
    let connection = link(&state).await;
    let mut stream = connection.open("sessions").unwrap();
    stream
        .send(
            serde_json::to_vec(&SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: dir.path().display().to_string(),
                agent: "fake".into(),
                resume: None,
                worktree: None,
                from: None,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let SessionsReply::Started { session } =
        serde_json::from_slice(&next(&mut stream).await).unwrap()
    else {
        panic!("expected started");
    };
    let record: serde_json::Value = serde_json::from_slice(
        &std::fs::read(state.join("sessions").join(format!("{}.json", session.id))).unwrap(),
    )
    .unwrap();
    let copy = PathBuf::from(record["host"].as_str().unwrap());
    assert!(copy.starts_with(state.join("hosts")), "{}", copy.display());
    let stale = state.join("hosts").join("stale");
    std::fs::create_dir(&stale).unwrap();
    std::fs::write(stale.join("adroit"), "old").unwrap();
    drop(connection);
    drop(server);

    let _server = serve();
    let connection = link(&state).await;

    let mut stream = connection.open("sessions").unwrap();
    stream
        .send(serde_json::to_vec(&SessionsRequest::List).unwrap())
        .await
        .unwrap();
    let SessionsReply::Sessions { sessions, .. } =
        serde_json::from_slice(&next(&mut stream).await).unwrap()
    else {
        panic!("expected the list");
    };
    assert!(sessions[0].running, "the session outlives its server");
    assert!(copy.exists());
    assert!(!stale.exists());
}

#[tokio::test]
async fn the_sessions_command_lists_each_session_with_its_state() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        format!(
            "[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}]\n",
            agent.display().to_string()
        ),
    )
    .unwrap();
    let _server = adroit(&[
        "serve",
        "--no-listen",
        "--no-listen-web",
        "--state",
        state.to_str().unwrap(),
        "--settings",
        settings.to_str().unwrap(),
    ]);
    let connection = link(&state).await;
    let mut stream = connection.open("sessions").unwrap();
    stream
        .send(
            serde_json::to_vec(&SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: dir.path().display().to_string(),
                agent: "fake".into(),
                resume: None,
                worktree: None,
                from: None,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let SessionsReply::Started { session } =
        serde_json::from_slice(&next(&mut stream).await).unwrap()
    else {
        panic!("expected started");
    };

    let output = Command::new(env!("CARGO_BIN_EXE_adroit"))
        .args(["sessions", "--state", state.to_str().unwrap()])
        .output()
        .unwrap();

    assert!(output.status.success());
    let listed = String::from_utf8(output.stdout).unwrap();
    assert_eq!(
        listed,
        format!(
            "{} [{}]  idle  fake  {}\n",
            session.id,
            session.code.as_deref().unwrap(),
            dir.path().display()
        )
    );
}

#[tokio::test]
async fn the_release_command_stops_a_session_and_names_it_to_continue_elsewhere() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        format!(
            "[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}]\n",
            agent.display().to_string()
        ),
    )
    .unwrap();
    let _server = adroit(&[
        "serve",
        "--no-listen",
        "--no-listen-web",
        "--state",
        state.to_str().unwrap(),
        "--settings",
        settings.to_str().unwrap(),
    ]);
    let connection = link(&state).await;
    let mut stream = connection.open("sessions").unwrap();
    stream
        .send(
            serde_json::to_vec(&SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: dir.path().display().to_string(),
                agent: "fake".into(),
                resume: None,
                worktree: None,
                from: None,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let SessionsReply::Started { session } =
        serde_json::from_slice(&next(&mut stream).await).unwrap()
    else {
        panic!("expected started");
    };

    let output = Command::new(env!("CARGO_BIN_EXE_adroit"))
        .args(["release", "--state", state.to_str().unwrap(), &session.id])
        .output()
        .unwrap();

    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let released: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(
        released,
        serde_json::json!({"agent": "fake", "cwd": dir.path().display().to_string(), "session": "fake-1"})
    );
    let listed = Command::new(env!("CARGO_BIN_EXE_adroit"))
        .args(["sessions", "--state", state.to_str().unwrap()])
        .output()
        .unwrap();
    assert_eq!(
        String::from_utf8(listed.stdout).unwrap(),
        format!(
            "{} [{}]  released  fake  {}\n",
            session.id,
            session.code.as_deref().unwrap(),
            dir.path().display()
        )
    );
}

#[tokio::test]
async fn a_client_continues_a_session_the_agent_kept_in_the_folder() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        format!(
            "[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}]\n",
            agent.display().to_string()
        ),
    )
    .unwrap();
    let _server = adroit(&[
        "serve",
        "--no-listen",
        "--no-listen-web",
        "--state",
        state.to_str().unwrap(),
        "--settings",
        settings.to_str().unwrap(),
    ]);
    let connection = link(&state).await;
    let cwd = dir.path().canonicalize().unwrap().display().to_string();

    let mut asking = connection.open("sessions").unwrap();
    asking
        .send(
            serde_json::to_vec(&SessionsRequest::Kept {
                agent: "fake".into(),
                cwd: cwd.clone(),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let reply: SessionsReply = serde_json::from_slice(&next(&mut asking).await).unwrap();
    let SessionsReply::Kept { sessions: ref kept } = reply else {
        panic!("expected kept, got {reply:?}");
    };
    let profile_revision = kept[0].profile_revision.clone();
    assert!(profile_revision.is_some());
    assert_eq!(
        reply,
        SessionsReply::Kept {
            sessions: vec![KeptSession {
                profile_revision: profile_revision.clone(),
                id: "kept-1".into(),
                title: Some("earlier".into()),
                updated_at: None,
            }]
        }
    );

    let mut starting = connection.open("sessions").unwrap();
    starting
        .send(
            serde_json::to_vec(&SessionsRequest::Start {
                options_cwd: None,
                profile_revision,
                config_options: Vec::new(),
                cwd,
                agent: "fake".into(),
                resume: Some("kept-1".into()),
                worktree: None,
                from: None,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let reply: SessionsReply = serde_json::from_slice(&next(&mut starting).await).unwrap();
    let SessionsReply::Started { session } = reply else {
        panic!("expected started, got {reply:?}");
    };
    let mut stream = Session::open(&connection, &session.id);
    stream.send(SessionRequest::Subscribe { from: 1 }).await;
    let hello: SessionReply = serde_json::from_slice(&stream.next().await).unwrap();
    assert!(matches!(hello, SessionReply::Hello { .. }));
    let replayed: SessionReply = serde_json::from_slice(&stream.next().await).unwrap();
    let SessionReply::Entry(replayed) = replayed else {
        panic!("expected the replayed update, got {replayed:?}");
    };
    assert_eq!(replayed.acp["params"]["said"], "before");
}

#[tokio::test]
async fn an_idle_session_sleeps_and_wakes_on_the_same_open_stream_and_session_id() {
    sleep_and_wake(false, false).await;
}

#[tokio::test]
async fn opening_a_sleeping_session_replays_without_waking_until_new_input() {
    sleep_and_wake(true, false).await;
}

#[tokio::test]
async fn stopping_a_sleeping_stream_does_not_restore_a_deleted_workspace() {
    sleep_and_wake(false, true).await;
}

async fn sleep_and_wake(reopen: bool, stop: bool) {
    struct StopHost(PathBuf);
    impl Drop for StopHost {
        fn drop(&mut self) {
            use std::io::Write;
            if let Ok(mut host) = std::os::unix::net::UnixStream::connect(&self.0) {
                let _ = host.set_write_timeout(Some(Duration::from_secs(1)));
                let _ = host.write_all(b"{\"op\":\"stop\"}\n");
            }
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    let settings = dir.path().join("settings.toml");
    std::fs::write(&settings, format!("keep_awake = false\n[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, \"checkpoint\", \"idle\"]\n[sessions]\nidle_seconds = 1\n", agent.display().to_string())).unwrap();
    let _server = adroit(&[
        "serve",
        "--no-listen",
        "--no-listen-web",
        "--state",
        state.to_str().unwrap(),
        "--settings",
        settings.to_str().unwrap(),
    ]);
    let connection = link(&state).await;
    let workspace = dir.path().join("workspace");
    std::fs::create_dir(&workspace).unwrap();
    let ask = async |request: SessionsRequest| -> SessionsReply {
        let mut stream = connection.open("sessions").unwrap();
        stream
            .send(serde_json::to_vec(&request).unwrap())
            .await
            .unwrap();
        serde_json::from_slice(&next(&mut stream).await).unwrap()
    };
    let SessionsReply::Started { session } = ask(SessionsRequest::Start {
        options_cwd: None,
        profile_revision: None,
        config_options: Vec::new(),
        cwd: workspace.display().to_string(),
        agent: "fake".into(),
        resume: None,
        worktree: None,
        from: None,
    })
    .await
    else {
        panic!("expected session");
    };
    let _stop = StopHost(state.join("sessions").join(format!("{}.sock", session.id)));
    let mut stream = Session::open(&connection, &session.id);
    stream.send(SessionRequest::Subscribe { from: 1 }).await;
    let mut through = 0;
    loop {
        let reply: SessionReply = serde_json::from_slice(&stream.next().await).unwrap();
        if let SessionReply::Entry(entry) = &reply {
            through = entry.seq;
        }
        if matches!(reply, SessionReply::CaughtUp { .. }) {
            break;
        }
    }
    let mut observer = Session::open(&connection, &session.id);
    observer
        .send(SessionRequest::Subscribe { from: through + 1 })
        .await;
    loop {
        let reply: SessionReply = serde_json::from_slice(&observer.next().await).unwrap();
        if matches!(reply, SessionReply::CaughtUp { .. }) {
            break;
        }
    }
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let SessionsReply::Sessions { sessions, .. } = ask(SessionsRequest::List).await else {
                panic!("expected sessions");
            };
            assert_eq!(sessions.len(), 1);
            if sessions[0].state == Some(adroit_protocol::sessions::SessionState::Sleeping) {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    })
    .await
    .expect("the idle host sleeps while its conversation stays open");
    stream.send(SessionRequest::Status).await;
    stream
        .send(SessionRequest::Earlier {
            before: through + 1,
            most: 1,
        })
        .await;
    stream
        .send(SessionRequest::Standing {
            before: through + 1,
        })
        .await;
    let mut answered = Vec::new();
    while answered.len() < 3 {
        match serde_json::from_slice(&stream.next().await).unwrap() {
            SessionReply::Status { .. } => answered.push("status"),
            SessionReply::Earlier { .. } => answered.push("earlier"),
            SessionReply::Standing { .. } => answered.push("standing"),
            _ => {}
        }
    }
    assert_eq!(answered, ["status", "earlier", "standing"]);
    let SessionsReply::Sessions { sessions, .. } = ask(SessionsRequest::List).await else {
        panic!("expected sessions");
    };
    assert_eq!(
        sessions[0].state,
        Some(adroit_protocol::sessions::SessionState::Sleeping),
        "reading a parked stream does not wake it"
    );
    if stop {
        std::fs::remove_dir(&workspace).unwrap();
        stream.send(SessionRequest::Stop).await;
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                let SessionsReply::Sessions { sessions, .. } = ask(SessionsRequest::List).await
                else {
                    panic!("expected sessions");
                };
                if sessions[0].state == Some(adroit_protocol::sessions::SessionState::Stopped) {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();
        assert!(
            !state
                .join("sessions")
                .join(format!("{}.sleeping.json", session.id))
                .exists()
        );
        return;
    }
    if reopen {
        drop(observer);
        observer = Session::open(&connection, &session.id);
        observer
            .send(SessionRequest::Subscribe { from: through + 1 })
            .await;
        loop {
            let reply: SessionReply = serde_json::from_slice(&observer.next().await).unwrap();
            if matches!(reply, SessionReply::CaughtUp { .. }) {
                break;
            }
        }
        drop(stream);
        stream = Session::open(&connection, &session.id);
        stream.send(SessionRequest::Subscribe { from: 1 }).await;
        loop {
            let reply: SessionReply = serde_json::from_slice(&stream.next().await).unwrap();
            if let SessionReply::Hello { read_only, .. } = reply {
                assert!(!read_only, "sleeping sessions remain writable");
            }
            if matches!(reply, SessionReply::CaughtUp { .. }) {
                break;
            }
        }
        stream.send(SessionRequest::Standing { before: 1 }).await;
        assert_eq!(
            serde_json::from_slice::<SessionReply>(&stream.next().await).unwrap(),
            SessionReply::Standing {
                entries: Vec::new()
            }
        );
        stream
            .send(SessionRequest::Acp {
                acp: serde_json::json!({"jsonrpc":"2.0","id":41,"method":"initialize","params":{}}),
            })
            .await;
        loop {
            let reply: SessionReply = serde_json::from_slice(&stream.next().await).unwrap();
            if let SessionReply::Acp { acp } = reply
                && acp["id"] == 41
            {
                assert!(acp.get("error").is_none());
                break;
            }
        }
        let SessionsReply::Sessions { sessions, .. } = ask(SessionsRequest::List).await else {
            panic!("expected sessions");
        };
        assert_eq!(
            sessions[0].state,
            Some(adroit_protocol::sessions::SessionState::Sleeping)
        );
    }
    stream.send(SessionRequest::Acp { acp:serde_json::json!({"jsonrpc":"2.0","id":42,"method":"session/prompt","params":{"sessionId":"fake-1","prompt":[{"type":"text","text":"wake"}]}}) }).await;
    let question = loop {
        let reply: SessionReply = serde_json::from_slice(&stream.next().await).unwrap();
        if let SessionReply::Entry(entry) = reply {
            assert!(entry.seq > through, "waking never repeats an entry");
            through = entry.seq;
            assert_ne!(
                entry.acp["params"]["said"], "before",
                "native history is not replayed again"
            );
            if entry.acp["method"] == "session/request_permission" {
                break entry.acp["id"].clone();
            }
        }
    };
    loop {
        let reply: SessionReply = serde_json::from_slice(&observer.next().await).unwrap();
        if let SessionReply::Entry(entry) = reply
            && entry.acp["method"] == "session/request_permission"
        {
            assert_eq!(
                entry.acp["id"], question,
                "every watcher follows the externally woken host"
            );
            break;
        }
    }
    stream.send(SessionRequest::Acp { acp:serde_json::json!({"jsonrpc":"2.0","id":question,"result":{"outcome":{"outcome":"selected"}}}) }).await;
    loop {
        let reply: SessionReply = serde_json::from_slice(&stream.next().await).unwrap();
        if let SessionReply::Acp { acp } = reply
            && acp["id"] == 42
        {
            assert!(acp.get("error").is_none());
            break;
        }
    }
    let SessionsReply::Sessions { sessions, .. } = ask(SessionsRequest::List).await else {
        panic!("expected sessions");
    };
    assert_eq!(sessions.len(), 1);
    assert_eq!(sessions[0].id, session.id);
    assert_eq!(sessions[0].code, session.code);
    assert!(sessions[0].running);
    assert!(matches!(
        ask(SessionsRequest::Stop {
            id: session.id.clone()
        })
        .await,
        SessionsReply::Stopped { .. }
    ));
    assert!(
        !state
            .join("sessions")
            .join(format!("{}.sleeping.json", session.id))
            .exists()
    );
}
