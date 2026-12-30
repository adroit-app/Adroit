//! A session host run as it runs for real: over a Unix socket, with an agent
//! process on the other end of its standard input and output.

use std::path::{Path, PathBuf};
use std::time::Duration;

use adroit_chat::{AgentSpec, Kind};
use adroit_protocol::session::{AcpRevision, SessionReply, SessionRequest};
use adroit_session_host::run::{Config, run};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::net::UnixStream;
use tokio::net::unix::{OwnedReadHalf, OwnedWriteHalf};

struct Client {
    lines: Lines<BufReader<OwnedReadHalf>>,
    write: OwnedWriteHalf,
}

impl Client {
    async fn control(&mut self, request: Value) {
        self.write
            .write_all(&adroit_protocol::session::line(&request).unwrap())
            .await
            .unwrap();
    }

    async fn private(&mut self) -> Value {
        let line = tokio::time::timeout(Duration::from_secs(5), self.lines.next_line())
            .await
            .expect("a private reply in time")
            .unwrap()
            .expect("the connection stays open");
        serde_json::from_str(line.strip_prefix('\u{1e}').expect("a private reply")).unwrap()
    }

    async fn connect(socket: &Path) -> Self {
        for _ in 0..100 {
            if let Ok(stream) = UnixStream::connect(socket).await {
                let (read, write) = stream.into_split();
                return Self {
                    lines: BufReader::new(read).lines(),
                    write,
                };
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("the session host never listened on {}", socket.display());
    }

    async fn send(&mut self, request: SessionRequest) {
        let mut line = serde_json::to_vec(&request).unwrap();
        line.push(b'\n');
        self.write.write_all(&line).await.unwrap();
    }

    async fn next(&mut self) -> SessionReply {
        let line = tokio::time::timeout(Duration::from_secs(5), self.lines.next_line())
            .await
            .expect("a reply in time")
            .unwrap()
            .expect("the connection stays open");
        serde_json::from_str(&line).unwrap()
    }

    async fn subscribe(&mut self) {
        self.send(SessionRequest::Subscribe { from: 1 }).await;
        assert!(matches!(self.next().await, SessionReply::Hello { .. }));
        assert!(matches!(self.next().await, SessionReply::CaughtUp { .. }));
    }

    async fn idle_after(&mut self, previous: u64) {
        tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                self.send(SessionRequest::Status).await;
                if let SessionReply::Status {
                    last,
                    activity: Some(activity),
                    ..
                } = self.next().await
                    && last > previous
                    && activity.state == adroit_protocol::sessions::SessionState::Idle
                {
                    return;
                }
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .expect("the agent's idle notification reached the host");
    }

    /// The ACP message of the next entry.
    async fn entry(&mut self) -> Value {
        match self.next().await {
            SessionReply::Entry(entry) => entry.acp,
            other => panic!("expected an entry, got {other:?}"),
        }
    }
}

/// The agent adroit-chat describes as `agent`.
fn set_up(agent: Value) -> AgentSpec {
    AgentSpec::new(serde_json::from_value(agent).unwrap())
}

/// An ACP agent that runs `command`.
fn program(command: Vec<String>) -> AgentSpec {
    set_up(json!({ "id": "fake", "kind": "acp", "command": command }))
}

fn config(dir: &Path) -> Config {
    let agent: PathBuf = [env!("CARGO_MANIFEST_DIR"), "tests", "fake-agent.pl"]
        .iter()
        .collect();
    Config {
        socket: dir.join("session.sock"),
        log: dir.join("log.jsonl"),
        cap: u64::MAX,
        max_entry: adroit_session_host::run::MAX_ENTRY,
        agent: program(vec!["perl".into(), agent.display().to_string()]),
        cwd: None,
        resume: None,
        acp: AcpRevision {
            protocol: 2,
            sdk: "test".into(),
        },
        mcp_servers: Vec::new(),
        config_options: Vec::new(),
        startup_meta: None,
        keep_awake: false,
        hibernate: false,
        instance: None,
        checkpoint_after: None,
        checkpoint: None,
        checkpoint_cwd: None,
        correspondence: None,
        requests: None,
    }
}

#[tokio::test]
async fn peer_prompts_queue_between_turns_after_the_sender_disconnects() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config(dir.path());
    let args = args(&mut config);
    args.push("states".into());
    args.push("idle-query".into());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut observer = Client::connect(&socket).await;
    observer.subscribe().await;
    observer.send(SessionRequest::Acp { acp:json!({"id":"user","method":"session/prompt","params":{"sessionId":"fake-1","prompt":[]}}) }).await;
    async fn permission(client: &mut Client, expected: &str) -> Value {
        let mut prompts = Vec::new();
        loop {
            if let SessionReply::Entry(entry) = client.next().await {
                if entry.acp["method"] == "session/prompt" {
                    prompts.push(entry.acp["params"]["prompt"].clone());
                }
                if entry.acp["method"] == "session/request_permission" {
                    assert_eq!(prompts.len(), 1, "only one prompt per turn: {prompts:?}");
                    if expected != "user" {
                        assert_eq!(prompts[0][0]["text"], expected);
                    }
                    return entry.acp["id"].clone();
                }
            }
        }
    }
    let mut question = permission(&mut observer, "user").await;
    let mut sender = Client::connect(&socket).await;
    for id in ["one", "two"] {
        sender.send(SessionRequest::Enqueue { acp:json!({"id":id,"method":"session/prompt","params":{"sessionId":"fake-1","prompt":[{"type":"text","text":id}]}}) }).await;
        assert_eq!(
            sender.next().await,
            SessionReply::Enqueued { id: json!(id) }
        );
    }
    drop(sender);
    let logged = std::fs::read_to_string(dir.path().join("log.jsonl")).unwrap();
    assert!(!logged.contains("\"one\""));
    assert!(!logged.contains("\"two\""));
    for expected in ["one", "two"] {
        observer
            .send(SessionRequest::Acp {
                acp: json!({"id":question,"result":{"outcome":{"outcome":"cancelled"}}}),
            })
            .await;
        question = permission(&mut observer, expected).await;
    }
    observer.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn two_clients_see_one_turn_and_only_the_first_answer_counts() {
    let dir = tempfile::tempdir().unwrap();
    let config = config(dir.path());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut desk = Client::connect(&socket).await;
    let mut phone = Client::connect(&socket).await;
    desk.subscribe().await;
    phone.subscribe().await;

    desk.send(SessionRequest::Acp {
        acp: json!({"jsonrpc": "2.0", "id": 41, "method": "session/prompt", "params": {}}),
    })
    .await;

    let mut questions = Vec::new();
    for client in [&mut desk, &mut phone] {
        assert_eq!(client.entry().await["method"], "session/prompt");
        assert_eq!(client.entry().await["method"], "session/update");
        let question = client.entry().await;
        assert_eq!(question["method"], "session/request_permission");
        questions.push(question["id"].clone());
    }
    assert_eq!(questions[0], questions[1]);
    assert_ne!(questions[0], json!("p1"));
    let answer = json!({"jsonrpc": "2.0", "id": questions[0], "result": {"outcome": {"outcome": "selected"}}});
    phone
        .send(SessionRequest::Acp {
            acp: answer.clone(),
        })
        .await;
    assert_eq!(desk.entry().await, answer);
    assert_eq!(phone.entry().await, answer);
    desk.send(SessionRequest::Acp {
        acp: answer.clone(),
    })
    .await;

    // The agent ends the turn once the first answer reaches it, which may be
    // before or after the host has turned the late answer away.
    let replies = [desk.next().await, desk.next().await];
    assert!(replies.contains(&SessionReply::AlreadyAnswered {
        id: questions[0].clone()
    }));
    assert!(replies.contains(&SessionReply::Acp {
        acp: json!({"jsonrpc": "2.0", "id": 41, "result": {"stopReason": "end_turn"}})
    }));
    host.abort();
}

#[tokio::test]
async fn a_client_that_comes_later_is_sent_what_it_missed() {
    let dir = tempfile::tempdir().unwrap();
    let config = config(dir.path());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut desk = Client::connect(&socket).await;
    desk.subscribe().await;
    desk.send(SessionRequest::Acp {
        acp: json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt", "params": {}}),
    })
    .await;
    for _ in 0..3 {
        desk.entry().await;
    }

    let mut phone = Client::connect(&socket).await;
    phone.send(SessionRequest::Subscribe { from: 2 }).await;

    assert!(matches!(phone.next().await, SessionReply::Hello { .. }));
    assert_eq!(phone.entry().await["method"], "session/update");
    assert_eq!(phone.entry().await["method"], "session/request_permission");
    assert_eq!(phone.next().await, SessionReply::CaughtUp { last: 3 });
    host.abort();
}

#[tokio::test]
async fn an_acp_agent_runs_the_program_it_is_set_up_with_and_its_environment() {
    let dir = tempfile::tempdir().unwrap();
    let fake = args(&mut config(dir.path())).clone();
    let config = Config {
        agent: set_up(json!({
            "id": "work", "kind": "acp", "command": ["no-such-program", fake[1]],
            "program": fake[0], "env": { "FAKE_ACCOUNT": "work" }
        })),
        ..config(dir.path())
    };
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut desk = Client::connect(&socket).await;
    desk.subscribe().await;
    desk.send(SessionRequest::Acp {
        acp: json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt", "params": {}}),
    })
    .await;
    desk.entry().await;

    let update = desk.entry().await;

    assert_eq!(update["params"]["account"], "work");
    host.abort();
}

#[tokio::test]
async fn the_agent_runs_in_the_session_s_workspace() {
    let dir = tempfile::tempdir().unwrap();
    let workspace = dir.path().join("workspace");
    std::fs::create_dir(&workspace).unwrap();
    let config = Config {
        cwd: Some(workspace.clone()),
        resume: None,
        ..config(dir.path())
    };
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut desk = Client::connect(&socket).await;
    desk.subscribe().await;
    desk.send(SessionRequest::Acp {
        acp: json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt", "params": {}}),
    })
    .await;
    desk.entry().await;

    let update = desk.entry().await;

    assert_eq!(
        PathBuf::from(update["params"]["cwd"].as_str().unwrap()),
        workspace.canonicalize().unwrap()
    );
    host.abort();
}

#[tokio::test]
async fn a_client_that_stops_the_session_ends_the_host_for_every_client() {
    let dir = tempfile::tempdir().unwrap();
    let config = config(dir.path());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut desk = Client::connect(&socket).await;
    let mut phone = Client::connect(&socket).await;
    desk.subscribe().await;
    phone.subscribe().await;

    desk.send(SessionRequest::Stop).await;

    let ended = tokio::time::timeout(Duration::from_secs(5), host)
        .await
        .expect("the host ends in time")
        .unwrap();
    assert!(ended.is_ok(), "{ended:?}");
    assert!(!socket.exists());
    let line = tokio::time::timeout(Duration::from_secs(5), phone.lines.next_line())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(line, None);
}

#[tokio::test]
async fn the_socket_goes_only_once_a_stopped_session_s_agent_has_ended() {
    let dir = tempfile::tempdir().unwrap();
    let pid = dir.path().join("agent.pid");
    let fake = args(&mut config(dir.path())).clone();
    let config = Config {
        agent: program(vec![
            "sh".into(),
            "-c".into(),
            format!("echo $$ > {}; exec \"$@\"", pid.display()),
            "agent".into(),
            fake[0].clone(),
            fake[1].clone(),
        ]),
        ..config(dir.path())
    };
    let socket = config.socket.clone();
    let _host = tokio::spawn(run(config));
    let mut desk = Client::connect(&socket).await;

    desk.send(SessionRequest::Stop).await;
    while socket.exists() {
        tokio::time::sleep(Duration::from_millis(1)).await;
    }

    let pid = std::fs::read_to_string(&pid).unwrap();
    let alive = std::process::Command::new("kill")
        .args(["-0", pid.trim()])
        .stderr(std::process::Stdio::null())
        .status()
        .unwrap()
        .success();
    assert!(!alive, "the agent {} still runs", pid.trim());
}

#[tokio::test]
async fn a_client_that_ends_its_side_after_asking_is_still_answered_then_let_go() {
    let dir = tempfile::tempdir().unwrap();
    tokio::spawn(run(config(dir.path())));
    let mut client = Client::connect(&dir.path().join("session.sock")).await;

    client.send(SessionRequest::Status).await;
    client.write.shutdown().await.unwrap();

    assert!(matches!(client.next().await, SessionReply::Status { .. }));
    let end = tokio::time::timeout(Duration::from_secs(5), client.lines.next_line())
        .await
        .expect("the host lets the client go");
    assert!(matches!(end, Ok(None)));
}

#[tokio::test]
async fn a_client_that_falls_too_far_behind_is_let_go_while_the_session_goes_on() {
    let dir = tempfile::tempdir().unwrap();
    tokio::spawn(run(Config {
        cap: 1024,
        ..config(dir.path())
    }));
    let socket = dir.path().join("session.sock");
    let mut slow = Client::connect(&socket).await;
    slow.subscribe().await;
    let mut other = Client::connect(&socket).await;

    // Far more than the socket holds and the host queues for one client.
    let note = json!({"jsonrpc": "2.0", "method": "note", "params": {"pad": "x".repeat(200)}});
    for _ in 0..2000 {
        other.send(SessionRequest::Acp { acp: note.clone() }).await;
    }
    other.send(SessionRequest::Status).await;
    assert!(matches!(other.next().await, SessionReply::Status { .. }));

    let ended = tokio::time::timeout(Duration::from_secs(10), async {
        while let Ok(Some(_)) = slow.lines.next_line().await {}
    })
    .await;
    assert!(ended.is_ok(), "the slow client was never let go");
}

#[tokio::test]
async fn a_client_is_replayed_an_entry_larger_than_the_log_holds() {
    let dir = tempfile::tempdir().unwrap();
    tokio::spawn(run(Config {
        cap: 64,
        ..config(dir.path())
    }));
    let socket = dir.path().join("session.sock");
    let mut writer = Client::connect(&socket).await;
    let note = json!({"jsonrpc": "2.0", "method": "note", "params": {"pad": "x".repeat(1000)}});
    writer.send(SessionRequest::Acp { acp: note.clone() }).await;
    writer.send(SessionRequest::Status).await;
    assert!(matches!(writer.next().await, SessionReply::Status { .. }));

    let mut reader = Client::connect(&socket).await;
    // Asked together, so the second is handled before any of the replay is
    // written.
    reader.send(SessionRequest::Subscribe { from: 1 }).await;
    reader.send(SessionRequest::Status).await;

    assert!(matches!(reader.next().await, SessionReply::Hello { .. }));
    assert_eq!(reader.entry().await, note);
    assert!(matches!(reader.next().await, SessionReply::CaughtUp { .. }));
    assert!(matches!(reader.next().await, SessionReply::Status { .. }));
}

/// `config` with the fake agent run in `mode` (see fake-agent.pl).
fn config_in_mode(dir: &Path, mode: &str) -> Config {
    let mut config = config(dir);
    args(&mut config).push(mode.into());
    config
}

/// The fake agent's arguments in `config`.
fn args(config: &mut Config) -> &mut Vec<String> {
    let Kind::Acp { command } = &mut config.agent.agent.kind else {
        panic!("expected a program");
    };
    command
}

#[tokio::test]
async fn adroit_chat_runs_claude_code_inside_the_host_and_claude_answers_through_it() {
    let dir = tempfile::tempdir().unwrap();
    let program: PathBuf = [env!("CARGO_MANIFEST_DIR"), "tests", "fake-claude.pl"]
        .iter()
        .collect();
    let mut claude = set_up(json!({
        "id": "claude", "kind": "claude", "program": program,
        "configDir": dir.path().join("claude"),
    }));
    claude.permission_helper = vec!["true".into()];
    let config = Config {
        agent: claude,
        cwd: Some(dir.path().to_path_buf()),
        resume: None,
        ..config(dir.path())
    };
    let socket = config.socket.clone();
    tokio::spawn(run(config));
    let mut desk = Client::connect(&socket).await;
    desk.send(SessionRequest::Subscribe { from: 1 }).await;
    let SessionReply::Hello { session, .. } = desk.next().await else {
        panic!("expected hello");
    };

    desk.send(SessionRequest::Acp {
        acp: json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt", "params": {
            "sessionId": session,
            "prompt": [{"type": "text", "text": "hi"}],
        }}),
    })
    .await;

    loop {
        let reply = desk.next().await;
        if serde_json::to_string(&reply).unwrap().contains("echo: hi") {
            break;
        }
    }
}

#[tokio::test]
async fn the_host_opens_the_agent_s_session_and_logs_what_the_agent_told_meanwhile() {
    let dir = tempfile::tempdir().unwrap();
    tokio::spawn(run(config_in_mode(dir.path(), "notify")));
    let mut client = Client::connect(&dir.path().join("session.sock")).await;

    client.send(SessionRequest::Subscribe { from: 1 }).await;

    let SessionReply::Hello { session, .. } = client.next().await else {
        panic!("expected hello");
    };
    assert_eq!(session, "fake-1");
    assert_eq!(client.entry().await["params"]["update"], "commands");
    assert_eq!(client.next().await, SessionReply::CaughtUp { last: 1 });
}

#[tokio::test]
async fn a_client_s_initialize_is_answered_with_what_the_agent_answered_the_host() {
    let dir = tempfile::tempdir().unwrap();
    tokio::spawn(run(config(dir.path())));
    let mut client = Client::connect(&dir.path().join("session.sock")).await;

    client
        .send(SessionRequest::Acp {
            acp: json!({"jsonrpc": "2.0", "id": 7, "method": "initialize",
                "params": {"protocolVersion": 2, "info": {"name": "window", "version": "0"}, "capabilities": {}}}),
        })
        .await;

    let SessionReply::Acp { acp } = client.next().await else {
        panic!("expected the answer");
    };
    assert_eq!(acp["id"], 7);
    assert_eq!(acp["result"]["agentInfo"]["name"], "fake");
    client.send(SessionRequest::Status).await;
    assert_eq!(
        client.next().await,
        SessionReply::Status {
            waiting: false,
            last: 0,
            activity: Some(adroit_protocol::sessions::SessionActivity {
                state: adroit_protocol::sessions::SessionState::Idle,
                completed: 0,
                background: false,
                cancelled: None,
                ending: None,
            }),
            standing: true,
        }
    );
}

#[tokio::test]
async fn a_host_whose_agent_opens_no_session_ends_with_why_and_never_listens() {
    let dir = tempfile::tempdir().unwrap();

    let ended = tokio::time::timeout(
        Duration::from_secs(5),
        run(config_in_mode(dir.path(), "refuse")),
    )
    .await
    .expect("the host ends");

    let error = ended.unwrap_err().to_string();
    assert!(error.contains("no session for you"), "{error}");
    assert!(!dir.path().join("session.sock").exists());
}

#[tokio::test]
async fn an_agent_that_stops_reading_holds_up_no_client_and_the_session_still_stops() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config(dir.path());
    args(&mut config).push("deaf".into());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut prompter = Client::connect(&socket).await;
    let mut other = Client::connect(&socket).await;

    // Far more than the agent's input pipe holds.
    let prompt = json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt",
        "params": {"sessionId": "fake-1", "prompt": [{"type": "text", "text": "x".repeat(1 << 20)}]}});
    prompter.send(SessionRequest::Acp { acp: prompt }).await;
    other.send(SessionRequest::Status).await;

    assert!(matches!(other.next().await, SessionReply::Status { .. }));
    other.send(SessionRequest::Stop).await;
    tokio::time::timeout(Duration::from_secs(5), host)
        .await
        .expect("the session stops")
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn an_agent_that_takes_no_more_input_ends_the_session_rather_than_have_it_held() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config(dir.path());
    args(&mut config).push("deaf".into());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut prompter = Client::connect(&socket).await;
    let prompt = json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt",
        "params": {"sessionId": "fake-1", "prompt": [{"type": "text", "text": "x".repeat(1 << 20)}]}});

    let flood = async {
        loop {
            let mut line = serde_json::to_vec(&SessionRequest::Acp {
                acp: prompt.clone(),
            })
            .unwrap();
            line.push(b'\n');
            if prompter.write.write_all(&line).await.is_err() {
                return std::future::pending::<()>().await;
            }
        }
    };
    let ended = tokio::time::timeout(Duration::from_secs(60), async {
        tokio::select! {
            ended = host => ended,
            () = flood => unreachable!(),
        }
    })
    .await
    .expect("the session ends")
    .unwrap();

    assert!(ended.is_err(), "{ended:?}");
}

#[tokio::test]
async fn a_message_from_the_agent_longer_than_an_entry_may_be_ends_the_session() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = Config {
        max_entry: 4096,
        ..config(dir.path())
    };
    args(&mut config).push("big=8192".into());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut desk = Client::connect(&socket).await;
    desk.subscribe().await;

    desk.send(SessionRequest::Acp {
        acp: json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt", "params": {}}),
    })
    .await;

    assert_eq!(desk.entry().await["method"], "session/prompt");
    let ended = tokio::time::timeout(Duration::from_secs(5), host)
        .await
        .expect("the session ends")
        .unwrap();
    assert!(ended.is_err(), "{ended:?}");
}

#[tokio::test]
async fn a_client_that_sends_a_line_longer_than_an_entry_may_be_is_let_go_and_the_session_goes_on()
{
    let dir = tempfile::tempdir().unwrap();
    tokio::spawn(run(Config {
        max_entry: 4096,
        ..config(dir.path())
    }));
    let socket = dir.path().join("session.sock");
    let mut flooder = Client::connect(&socket).await;
    let mut other = Client::connect(&socket).await;

    // Never ended, so a host that reads whole lines would hold all of it.
    let _ = flooder.write.write_all(&vec![b'x'; 1 << 20]).await;

    let end = tokio::time::timeout(Duration::from_secs(5), flooder.lines.next_line())
        .await
        .expect("the host lets the client go");
    assert!(matches!(end, Ok(None) | Err(_)), "{end:?}");
    other.send(SessionRequest::Status).await;
    assert!(matches!(other.next().await, SessionReply::Status { .. }));
}

#[tokio::test]
async fn the_sessions_the_agent_kept_in_a_folder_are_listed() {
    let dir = tempfile::tempdir().unwrap();
    let config = config(dir.path());

    let kept = adroit_session_host::run::kept(config.agent, dir.path())
        .await
        .unwrap();

    assert_eq!(
        kept,
        vec![json!({"sessionId": "kept-1", "cwd": dir.path(), "title": "earlier"})]
    );
}

#[tokio::test]
async fn a_session_continued_starts_with_what_the_agent_replays_of_it() {
    let dir = tempfile::tempdir().unwrap();
    let config = Config {
        resume: Some("kept-1".into()),
        ..config(dir.path())
    };
    let socket = config.socket.clone();
    tokio::spawn(run(config));

    let mut client = Client::connect(&socket).await;
    client.send(SessionRequest::Subscribe { from: 1 }).await;
    assert!(matches!(client.next().await, SessionReply::Hello { .. }));

    assert_eq!(
        client.entry().await,
        json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "kept-1", "said": "before"}})
    );
}

#[tokio::test]
async fn v2_turn_state_is_saved_after_acceptance_and_when_no_prompt_client_remains() {
    use adroit_protocol::sessions::SessionState;
    let dir = tempfile::tempdir().unwrap();
    let config = config_in_mode(dir.path(), "states");
    let socket = config.socket.clone();
    let metadata = config.log.with_extension("host.json");
    let host = tokio::spawn(run(config));
    let mut client = Client::connect(&socket).await;
    client.send(SessionRequest::Subscribe { from: 1 }).await;
    assert!(matches!(client.next().await, SessionReply::Hello { .. }));
    assert!(matches!(client.next().await, SessionReply::CaughtUp { .. }));
    client.send(SessionRequest::Acp {acp:json!({"jsonrpc":"2.0","id":1,"method":"session/prompt","params":{"sessionId":"fake-1","prompt":[]}})}).await;
    let question = loop {
        if let SessionReply::Entry(entry) = client.next().await
            && entry.acp["method"] == "session/request_permission"
        {
            break entry.acp["id"].clone();
        }
    };
    drop(client);
    let mut other = Client::connect(&socket).await;
    other.send(SessionRequest::Status).await;
    assert!(
        matches!(other.next().await, SessionReply::Status {activity:Some(activity), ..} if activity.state == SessionState::Waiting && activity.completed == 0)
    );
    other
        .send(SessionRequest::Acp {
            acp: json!({"jsonrpc":"2.0","id":question,"result":{}}),
        })
        .await;
    let activity = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            other.send(SessionRequest::Status).await;
            if let SessionReply::Status {
                activity: Some(activity),
                ..
            } = other.next().await
                && activity.state == SessionState::Idle
                && activity.completed > 0
            {
                break activity;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    let saved: Value = serde_json::from_slice(&std::fs::read(metadata).unwrap()).unwrap();
    assert_eq!(saved["activity"], serde_json::to_value(activity).unwrap());
    other.send(SessionRequest::Stop).await;
    tokio::time::timeout(Duration::from_secs(5), host)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
}

#[tokio::test]
async fn a_managed_connection_acknowledges_input_without_logging_its_private_controls() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config(dir.path());
    config.max_entry = 1024;
    let socket = config.socket.clone();
    let log = config.log.clone();
    let host = tokio::spawn(run(config));
    let mut client = Client::connect(&socket).await;
    let send = |value: &Value| {
        let mut bytes = serde_json::to_vec(value).unwrap();
        bytes.push(b'\n');
        bytes
    };
    client
        .write
        .write_all(&send(&json!({"op":"host_attach","version":1})))
        .await
        .unwrap();
    let attached = client
        .lines
        .next_line()
        .await
        .unwrap()
        .expect("the host accepts managed forwarding");
    assert_eq!(
        serde_json::from_str::<Value>(attached.strip_prefix('\u{1e}').unwrap()).unwrap(),
        json!({"op":"host_attached","version":1,"max_entry":1024})
    );
    client
        .write
        .write_all(&send(
            &json!({"op":"host_forward","delivery":7,"request":{"op":"subscribe","from":1}}),
        ))
        .await
        .unwrap();
    assert!(matches!(client.next().await, SessionReply::Hello { .. }));
    assert!(matches!(client.next().await, SessionReply::CaughtUp { .. }));
    let accepted = client.lines.next_line().await.unwrap().unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(accepted.strip_prefix('\u{1e}').unwrap()).unwrap(),
        json!({"op":"host_accepted","delivery":7})
    );
    let mut request = json!({"op":"acp","acp":{"jsonrpc":"2.0","id":1,"method":"initialize","params":{},"pad":""}});
    let padding = 1024 - serde_json::to_vec(&request).unwrap().len();
    request["acp"]["pad"] = json!("x".repeat(padding));
    assert_eq!(serde_json::to_vec(&request).unwrap().len(), 1024);
    client
        .write
        .write_all(&send(
            &json!({"op":"host_forward","delivery":8,"request":request}),
        ))
        .await
        .unwrap();
    assert!(matches!(client.next().await,SessionReply::Acp {acp} if acp["id"]==1));
    let accepted = client.lines.next_line().await.unwrap().unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(accepted.strip_prefix('\u{1e}').unwrap()).unwrap(),
        json!({"op":"host_accepted","delivery":8})
    );
    client
        .write
        .write_all(&send(
            &json!({"op":"host_forward","delivery":9,"request":{"op":"stop"}}),
        ))
        .await
        .unwrap();
    host.await.unwrap().unwrap();
    assert!(std::fs::read(log).unwrap().is_empty());
}

#[tokio::test]
async fn a_managed_connection_cannot_flood_the_outbox_with_attachment_replies() {
    let dir = tempfile::tempdir().unwrap();
    let config = config(dir.path());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut client = Client::connect(&socket).await;
    let attach = b"{\"op\":\"host_attach\",\"version\":1}\n";
    client.write.write_all(attach).await.unwrap();
    assert!(client.lines.next_line().await.unwrap().is_some());
    client.write.write_all(attach).await.unwrap();
    assert!(client.lines.next_line().await.unwrap().is_none());
    let mut operator = Client::connect(&socket).await;
    operator.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_restored_host_keeps_its_log_title_and_unread_completion_without_native_replay() {
    use adroit_session_host::checkpoint::Checkpoint;
    use adroit_session_host::log::Log;
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "checkpoint");
    config.resume = Some("fake-1".into());
    let mut log = Log::open(config.log.clone(), u64::MAX).unwrap();
    log.append(
        1,
        json!({"method":"session/update","params":{"text":"already cached"}}),
    )
    .unwrap();
    drop(log);
    let metadata = config.log.with_extension("host.json");
    std::fs::write(
        &metadata,
        json!({"hello":{"session":"fake-1"},"title":"Kept title","title_revision":7,"activity":{"state":"idle","completed":1,"cancelled":12}})
            .to_string(),
    )
    .unwrap();
    let checkpoint = dir.path().join("checkpoint.json");
    Checkpoint::new("fake-1".into(), 1, "opaque".into())
        .unwrap()
        .write(&checkpoint)
        .unwrap();
    config.checkpoint = Some(checkpoint);
    let socket = config.socket.clone();
    let path = config.log.clone();
    let host = tokio::spawn(run(config));
    let mut client = Client::connect(&socket).await;
    client.send(SessionRequest::Subscribe { from: 1 }).await;
    assert!(
        matches!(client.next().await, SessionReply::Hello { session, .. } if session == "fake-1")
    );
    assert!(
        matches!(client.next().await, SessionReply::Entry(entry) if entry.seq == 1 && entry.acp["params"]["text"] == "already cached")
    );
    assert!(
        matches!(client.next().await, SessionReply::Entry(entry) if entry.seq == 2 && entry.acp["params"]["update"]["sessionUpdate"] == "config_option_update")
    );
    assert!(matches!(
        client.next().await,
        SessionReply::CaughtUp { last: 2 }
    ));
    let kept: Value = serde_json::from_slice(&std::fs::read(&metadata).unwrap()).unwrap();
    assert_eq!(kept["title"], "Kept title");
    assert_eq!(kept["title_revision"], 7);
    assert_eq!(kept["activity"]["completed"], 1);
    assert_eq!(kept["activity"]["cancelled"], 12);
    client.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
    let log = std::fs::read_to_string(path).unwrap();
    assert!(!log.contains("opaque"));
    assert!(!log.contains("before"));
}

#[tokio::test]
async fn a_checkpoint_is_restored_from_the_folder_as_its_session_was_opened_there() {
    use adroit_session_host::checkpoint::Checkpoint;
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "checkpoint");
    args(&mut config).push("moved".into());
    config.resume = Some("fake-1".into());
    std::fs::write(
        config.log.with_extension("host.json"),
        json!({"hello":{"session":"fake-1"}}).to_string(),
    )
    .unwrap();
    let checkpoint = dir.path().join("checkpoint.json");
    Checkpoint::new("fake-1".into(), 0, "opaque".into())
        .unwrap()
        .write(&checkpoint)
        .unwrap();
    config.checkpoint = Some(checkpoint);
    config.checkpoint_cwd = Some("/was//./here".into());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut client = Client::connect(&socket).await;
    client.send(SessionRequest::Subscribe { from: 1 }).await;
    assert!(
        matches!(client.next().await, SessionReply::Hello { session, .. } if session == "fake-1")
    );
    client.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_checkpoint_for_another_log_position_is_refused_before_starting_the_agent() {
    use adroit_session_host::checkpoint::Checkpoint;
    let dir = tempfile::tempdir().unwrap();
    let mut config = config(dir.path());
    config.agent = program(Vec::new());
    config.resume = Some("native".into());
    let path = dir.path().join("checkpoint.json");
    Checkpoint::new("native".into(), 1, "opaque".into())
        .unwrap()
        .write(&path)
        .unwrap();
    config.checkpoint = Some(path);
    assert!(
        run(config)
            .await
            .unwrap_err()
            .to_string()
            .contains("log position")
    );
}

#[tokio::test]
async fn an_unusable_socket_does_not_advance_the_log_before_checkpoint_restoration_can_retry() {
    use adroit_session_host::checkpoint::Checkpoint;
    use adroit_session_host::log::Log;
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "checkpoint");
    args(&mut config).push("restore-notify".into());
    config.resume = Some("fake-1".into());
    let mut log = Log::open(config.log.clone(), u64::MAX).unwrap();
    log.append(
        1,
        json!({"method":"session/update","params":{"text":"cached"}}),
    )
    .unwrap();
    drop(log);
    std::fs::write(
        config.log.with_extension("host.json"),
        json!({"hello":{"session":"fake-1"}}).to_string(),
    )
    .unwrap();
    let checkpoint = dir.path().join("checkpoint.json");
    Checkpoint::new("fake-1".into(), 1, "opaque".into())
        .unwrap()
        .write(&checkpoint)
        .unwrap();
    config.checkpoint = Some(checkpoint);
    std::fs::create_dir(&config.socket).unwrap();
    let path = config.log.clone();
    assert!(run(config).await.is_err());
    assert_eq!(Log::open(path, u64::MAX).unwrap().last(), 1);
}

#[tokio::test]
async fn retrying_an_interrupted_opening_retains_its_previous_completion_not_the_future_one() {
    use adroit_protocol::session::{Entry, host::Opening};
    use adroit_session_host::{checkpoint::Checkpoint, log::Log};
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "checkpoint");
    config.resume = Some("fake-1".into());
    let mut log = Log::open(config.log.clone(), u64::MAX).unwrap();
    for n in 1..=7 {
        log.append(n, json!({"method":"session/update","params":{"n":n}}))
            .unwrap();
    }
    drop(log);
    let bytes = std::fs::metadata(&config.log).unwrap().len();
    use std::io::Write;
    let mut file = std::fs::OpenOptions::new()
        .append(true)
        .open(&config.log)
        .unwrap();
    file.write_all(
        &adroit_protocol::session::line(&Entry {
            seq: 8,
            at: 8,
            acp: json!({"startup":"not committed"}),
        })
        .unwrap(),
    )
    .unwrap();
    drop(file);
    std::fs::write(
        config.log.with_extension("opening.json"),
        serde_json::to_vec(&Opening {
            version: 1,
            anchor: 7,
            bytes,
            last: 7,
            completed: 4,
            committed: None,
        })
        .unwrap(),
    )
    .unwrap();
    let metadata = config.log.with_extension("host.json");
    std::fs::write(
        &metadata,
        json!({"hello":{"session":"fake-1"},"activity":{"state":"idle","completed":9}}).to_string(),
    )
    .unwrap();
    let checkpoint = dir.path().join("checkpoint.json");
    Checkpoint::new("fake-1".into(), 7, "opaque".into())
        .unwrap()
        .write(&checkpoint)
        .unwrap();
    config.checkpoint = Some(checkpoint);
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut client = Client::connect(&socket).await;
    client.send(SessionRequest::Status).await;
    assert!(
        matches!(client.next().await, SessionReply::Status { activity: Some(activity), .. } if activity.completed == 4)
    );
    let saved: Value = serde_json::from_slice(&std::fs::read(metadata).unwrap()).unwrap();
    assert_eq!(saved["activity"]["completed"], 4);
    client.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_checkpoint_cannot_be_applied_to_another_conversations_log_at_the_same_position() {
    use adroit_session_host::{checkpoint::Checkpoint, log::Log};
    let dir = tempfile::tempdir().unwrap();
    let mut config = config(dir.path());
    config.agent = program(Vec::new());
    config.resume = Some("native-a".into());
    let mut log = Log::open(config.log.clone(), u64::MAX).unwrap();
    log.append(1, json!({"text":"conversation b"})).unwrap();
    drop(log);
    let metadata = config.log.with_extension("host.json");
    let original = json!({"hello":{"session":"native-b"},"title":"B"}).to_string();
    std::fs::write(&metadata, &original).unwrap();
    let checkpoint = dir.path().join("checkpoint.json");
    Checkpoint::new("native-a".into(), 1, "opaque".into())
        .unwrap()
        .write(&checkpoint)
        .unwrap();
    config.checkpoint = Some(checkpoint);
    let error = run(config).await.unwrap_err();
    assert!(error.to_string().contains("identity"), "{error}");
    assert_eq!(std::fs::read_to_string(metadata).unwrap(), original);
}

#[tokio::test]
async fn queued_requests_from_a_rejected_connection_do_not_reach_the_hub() {
    let dir = tempfile::tempdir().unwrap();
    let config = config(dir.path());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut rejected = Client::connect(&socket).await;
    rejected
        .write
        .write_all(b"{\"op\":\"host_fence\",\"epoch\":1}\n{\"op\":\"stop\"}\n")
        .await
        .unwrap();
    assert!(
        tokio::time::timeout(Duration::from_secs(5), rejected.lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .is_none()
    );
    let mut client = Client::connect(&socket).await;
    client.send(SessionRequest::Status).await;
    assert!(matches!(client.next().await, SessionReply::Status { .. }));
    client.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_native_continuation_is_private_and_fences_all_relays_until_its_controller_leaves() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "tui");
    args(&mut config).push("idle".into());
    let socket = config.socket.clone();
    let log = config.log.clone();
    let host = tokio::spawn(run(config));
    let mut relay = Client::connect(&socket).await;
    relay
        .control(json!({"op":"host_attach","version":1,"fence":true}))
        .await;
    assert_eq!(relay.private().await["op"], "host_attached");
    let mut controller = Client::connect(&socket).await;
    controller.idle_after(0).await;
    controller.control(json!({"op":"host_native_tui"})).await;
    let pause = relay.private().await;
    assert_eq!(pause["op"], "host_pause");
    assert!(
        tokio::time::timeout(Duration::from_millis(200), controller.lines.next_line())
            .await
            .is_err()
    );
    relay
        .control(json!({"op":"host_fence","epoch":pause["epoch"]}))
        .await;
    let prepared = controller.private().await;
    assert_eq!(prepared["op"], "host_native_tui_ready");
    assert_eq!(prepared["terminal"]["command"], "native-agent");
    assert_eq!(
        prepared["terminal"]["env"][0]["value"],
        "native-private-account"
    );
    assert!(
        !std::fs::read_to_string(&log)
            .unwrap()
            .contains("native-private-account")
    );
    let mut arriving = Client::connect(&socket).await;
    arriving
        .control(json!({"op":"host_attach","version":1,"fence":true}))
        .await;
    assert_eq!(arriving.private().await["op"], "host_attached");
    assert_eq!(arriving.private().await, pause);
    arriving
        .control(json!({"op":"host_fence","epoch":pause["epoch"]}))
        .await;
    drop(controller);
    assert_eq!(
        relay.private().await,
        json!({"op":"host_resume","epoch":pause["epoch"]})
    );
    assert_eq!(
        arriving.private().await,
        json!({"op":"host_resume","epoch":pause["epoch"]})
    );
    relay
        .control(json!({"op":"host_forward","delivery":1,"request":{"op":"stop"}}))
        .await;
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn in_flight_input_cancels_native_preparation_without_losing_the_input() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "tui");
    args(&mut config).push("idle".into());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut relay = Client::connect(&socket).await;
    relay
        .control(json!({"op":"host_attach","version":1,"fence":true}))
        .await;
    relay.private().await;
    let mut controller = Client::connect(&socket).await;
    controller.idle_after(0).await;
    controller.control(json!({"op":"host_native_tui"})).await;
    assert_eq!(relay.private().await["op"], "host_pause");
    relay.control(json!({"op":"host_forward","delivery":1,"request":{"op":"acp","acp":{"id":"initialize-again","method":"initialize","params":{}}}})).await;
    assert_eq!(controller.private().await["op"], "host_native_tui_refused");
    assert_eq!(relay.private().await["op"], "host_resume");
    let response = relay.next().await;
    assert!(matches!(response, SessionReply::Acp { acp } if acp["id"] == "initialize-again"));
    assert_eq!(relay.private().await["op"], "host_accepted");
    relay
        .control(json!({"op":"host_forward","delivery":2,"request":{"op":"stop"}}))
        .await;
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn native_preparation_waits_for_a_connection_that_is_no_relay_to_leave() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "tui");
    args(&mut config).push("idle".into());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut controller = Client::connect(&socket).await;
    controller.idle_after(0).await;
    let mut asking = Client::connect(&socket).await;
    asking.send(SessionRequest::Status).await;
    assert!(matches!(asking.next().await, SessionReply::Status { .. }));
    controller.control(json!({"op":"host_native_tui"})).await;
    let early =
        tokio::time::timeout(Duration::from_millis(200), controller.lines.next_line()).await;
    assert!(early.is_err(), "{early:?}");
    asking.send(SessionRequest::Status).await;
    assert!(matches!(asking.next().await, SessionReply::Status { .. }));
    drop(asking);
    assert_eq!(controller.private().await["op"], "host_native_tui_ready");
    controller.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn input_from_a_connection_that_is_no_relay_cancels_native_preparation() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "tui");
    args(&mut config).push("idle".into());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut controller = Client::connect(&socket).await;
    controller.idle_after(0).await;
    let mut writer = Client::connect(&socket).await;
    writer.send(SessionRequest::Status).await;
    assert!(matches!(writer.next().await, SessionReply::Status { .. }));
    controller.control(json!({"op":"host_native_tui"})).await;
    let early =
        tokio::time::timeout(Duration::from_millis(200), controller.lines.next_line()).await;
    assert!(early.is_err(), "{early:?}");
    writer
        .send(SessionRequest::Acp {
            acp: json!({"id":"initialize-again","method":"initialize","params":{}}),
        })
        .await;
    assert_eq!(controller.private().await["op"], "host_native_tui_refused");
    assert!(
        matches!(writer.next().await, SessionReply::Acp { acp } if acp["id"] == "initialize-again")
    );
    controller.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_connection_that_is_no_relay_does_not_keep_a_prepared_native_boundary_from_committing() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "tui");
    args(&mut config).push("idle".into());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut controller = Client::connect(&socket).await;
    controller.idle_after(0).await;
    controller.control(json!({"op":"host_native_tui"})).await;
    let prepared = controller.private().await;
    assert_eq!(prepared["op"], "host_native_tui_ready");
    let mut asking = Client::connect(&socket).await;
    asking.send(SessionRequest::Status).await;
    assert!(matches!(asking.next().await, SessionReply::Status { .. }));
    controller
        .control(json!({"op":"host_native_tui_commit","epoch":prepared["epoch"]}))
        .await;
    assert_eq!(
        controller.private().await,
        json!({"op":"host_native_tui_committed","epoch":prepared["epoch"]})
    );
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_native_boundary_commits_though_the_agent_answered_before_taking_the_whole_request() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "tui");
    // The request names the session, so it is larger than a pipe holds and is
    // still being written when the agent answers it.
    args(&mut config).extend([
        "idle".into(),
        "early-tui".into(),
        "session-bytes=1048576".into(),
    ]);
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut controller = Client::connect(&socket).await;
    controller.idle_after(0).await;
    controller.control(json!({"op":"host_native_tui"})).await;
    let prepared = controller.private().await;
    assert_eq!(prepared["op"], "host_native_tui_ready");
    controller
        .control(json!({"op":"host_native_tui_commit","epoch":prepared["epoch"]}))
        .await;
    assert_eq!(
        controller.private().await,
        json!({"op":"host_native_tui_committed","epoch":prepared["epoch"]})
    );
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_relay_without_input_fences_refuses_native_preparation_at_once() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "tui");
    args(&mut config).push("idle".into());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut controller = Client::connect(&socket).await;
    controller.idle_after(0).await;
    let mut relay = Client::connect(&socket).await;
    relay.control(json!({"op":"host_attach","version":1})).await;
    assert_eq!(relay.private().await["op"], "host_attached");
    controller.control(json!({"op":"host_native_tui"})).await;
    assert_eq!(controller.private().await["op"], "host_native_tui_refused");
    controller.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn only_the_controller_can_commit_its_current_idle_native_boundary() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "tui");
    args(&mut config).push("idle".into());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut controller = Client::connect(&socket).await;
    controller.idle_after(0).await;
    controller.control(json!({"op":"host_native_tui"})).await;
    let prepared = controller.private().await;
    assert_eq!(prepared["op"], "host_native_tui_ready");
    let mut intruder = Client::connect(&socket).await;
    intruder
        .control(json!({"op":"host_native_tui_commit","epoch":prepared["epoch"]}))
        .await;
    assert_eq!(intruder.private().await["op"], "host_native_tui_refused");
    drop(intruder);
    controller
        .control(json!({"op":"host_native_tui_commit","epoch":0}))
        .await;
    assert_eq!(controller.private().await["op"], "host_native_tui_refused");
    controller.control(json!({"op":"host_native_tui"})).await;
    let next = controller.private().await;
    assert_eq!(next["op"], "host_native_tui_ready");
    assert_ne!(next["epoch"], prepared["epoch"]);
    controller
        .control(json!({"op":"host_native_tui_commit","epoch":next["epoch"]}))
        .await;
    assert_eq!(
        controller.private().await,
        json!({"op":"host_native_tui_committed","epoch":next["epoch"]})
    );
    host.await.unwrap().unwrap();
    assert!(!socket.exists());
}

#[tokio::test]
async fn unsupported_or_non_idle_hosts_refuse_native_preparation() {
    for (mode, idle) in [("checkpoint", true), ("tui", false)] {
        let dir = tempfile::tempdir().unwrap();
        let mut config = config_in_mode(dir.path(), mode);
        if idle {
            args(&mut config).push("idle".into());
        }
        let socket = config.socket.clone();
        let host = tokio::spawn(run(config));
        let mut controller = Client::connect(&socket).await;
        controller.control(json!({"op":"host_native_tui"})).await;
        assert_eq!(controller.private().await["op"], "host_native_tui_refused");
        controller.send(SessionRequest::Stop).await;
        host.await.unwrap().unwrap();
    }
}

#[tokio::test]
async fn native_commit_confirmation_drains_after_a_backpressured_replay_before_the_host_ends() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "tui");
    args(&mut config).push("idle".into());
    args(&mut config).push("idle-delay=0.15".into());
    let mut log = adroit_session_host::log::Log::open(config.log.clone(), u64::MAX).unwrap();
    log.append(1, json!({"method":"session/update","params":{"sessionId":"fake-1","text":"x".repeat(4 * 1024 * 1024)}})).unwrap();
    drop(log);
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut controller = Client::connect(&socket).await;
    controller.idle_after(1).await;
    controller.control(json!({"op":"host_native_tui"})).await;
    let prepared = controller.private().await;
    assert_eq!(prepared["op"], "host_native_tui_ready", "{prepared}");
    controller.send(SessionRequest::Subscribe { from: 1 }).await;
    controller
        .control(json!({"op":"host_native_tui_commit","epoch":prepared["epoch"]}))
        .await;
    let confirmation = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let line = controller
                .lines
                .next_line()
                .await
                .unwrap()
                .expect("commit confirmation before EOF");
            if let Some(control) = line.strip_prefix('\u{1e}') {
                break serde_json::from_str::<Value>(control).unwrap();
            }
        }
    })
    .await
    .unwrap();
    assert_eq!(confirmation["op"], "host_native_tui_committed");
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_relay_violating_a_ready_native_pause_gets_no_acknowledgment_or_agent_input() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "tui");
    args(&mut config).push("idle".into());
    let socket = config.socket.clone();
    let log = config.log.clone();
    let host = tokio::spawn(run(config));
    let mut relay = Client::connect(&socket).await;
    relay
        .control(json!({"op":"host_attach","version":1,"fence":true}))
        .await;
    relay.private().await;
    let mut controller = Client::connect(&socket).await;
    controller.idle_after(0).await;
    controller.control(json!({"op":"host_native_tui"})).await;
    let pause = relay.private().await;
    relay
        .control(json!({"op":"host_fence","epoch":pause["epoch"]}))
        .await;
    let prepared = controller.private().await;
    assert_eq!(prepared["op"], "host_native_tui_ready");
    relay.control(json!({"op":"host_forward","delivery":1,"request":{"op":"acp","acp":{"id":"must-stay-held","method":"session/prompt","params":{"sessionId":"fake-1","prompt":[]}}}})).await;
    assert!(
        tokio::time::timeout(Duration::from_secs(5), relay.lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .is_none()
    );
    assert!(
        !std::fs::read_to_string(log)
            .unwrap()
            .contains("must-stay-held")
    );
    controller
        .control(json!({"op":"host_native_tui_commit","epoch":prepared["epoch"]}))
        .await;
    assert_eq!(
        controller.private().await["op"],
        "host_native_tui_committed"
    );
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn an_idle_host_checkpoints_only_after_every_managed_input_reaches_its_fence() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "checkpoint");
    args(&mut config).push("idle".into());
    config.checkpoint_after = Some(Duration::from_millis(300));
    let socket = config.socket.clone();
    let saved = config.log.with_extension("checkpoint.json");
    let host = tokio::spawn(run(config));
    let mut client = Client::connect(&socket).await;
    client
        .write
        .write_all(b"{\"op\":\"host_attach\",\"version\":1,\"fence\":true}\n")
        .await
        .unwrap();
    let attached = client.lines.next_line().await.unwrap().unwrap();
    assert!(attached.starts_with('\u{1e}'));
    let paused = tokio::time::timeout(Duration::from_secs(5), client.lines.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let paused: Value = serde_json::from_str(paused.strip_prefix('\u{1e}').unwrap()).unwrap();
    assert_eq!(paused["op"], "host_pause");
    assert!(
        !saved.exists(),
        "input must be fenced before taking a checkpoint"
    );
    let epoch = paused["epoch"].as_u64().unwrap();
    client
        .write
        .write_all(
            &adroit_protocol::session::line(&json!({"op":"host_fence","epoch":epoch})).unwrap(),
        )
        .await
        .unwrap();
    let resumed = tokio::time::timeout(Duration::from_secs(5), client.lines.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let resumed: Value = serde_json::from_str(resumed.strip_prefix('\u{1e}').unwrap()).unwrap();
    assert_eq!(resumed, json!({"op":"host_resume","epoch":epoch}));
    let saved = adroit_session_host::checkpoint::Checkpoint::read(&saved).unwrap();
    assert_eq!(saved.token(), "opaque");
    // No private checkpoint response becomes a conversation entry.
    assert!(
        !std::fs::read_to_string(dir.path().join("log.jsonl"))
            .unwrap()
            .contains("opaque")
    );
    client
        .write
        .write_all(b"{\"op\":\"host_forward\",\"delivery\":1,\"request\":{\"op\":\"stop\"}}\n")
        .await
        .unwrap();
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_fence_in_flight_when_new_input_cancels_preparation_keeps_its_client_connected() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "checkpoint");
    args(&mut config).push("idle".into());
    config.checkpoint_after = Some(Duration::from_millis(500));
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut client = Client::connect(&socket).await;
    client
        .write
        .write_all(b"{\"op\":\"host_attach\",\"version\":1,\"fence\":true}\n")
        .await
        .unwrap();
    client.lines.next_line().await.unwrap().unwrap();
    let paused = tokio::time::timeout(Duration::from_secs(5), client.lines.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let paused: Value = serde_json::from_str(paused.strip_prefix('\u{1e}').unwrap()).unwrap();
    let epoch = paused["epoch"].as_u64().unwrap();
    let frames = [
        json!({"op":"host_forward","delivery":1,"request":{"op":"acp","acp":{"id":"client-init","method":"initialize","params":{}}}}),
        json!({"op":"host_fence","epoch":epoch}),
        json!({"op":"host_forward","delivery":2,"request":{"op":"status"}}),
    ];
    let bytes: Vec<u8> = frames
        .iter()
        .flat_map(|frame| adroit_protocol::session::line(frame).unwrap())
        .collect();
    client.write.write_all(&bytes).await.unwrap();
    let resumed = client.lines.next_line().await.unwrap().unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(resumed.strip_prefix('\u{1e}').unwrap()).unwrap(),
        json!({"op":"host_resume","epoch":epoch})
    );
    assert!(matches!(client.next().await, SessionReply::Acp { .. }));
    client.lines.next_line().await.unwrap().unwrap(); // Input acceptance.
    assert!(matches!(client.next().await, SessionReply::Status { .. }));
    client.lines.next_line().await.unwrap().unwrap();
    client
        .write
        .write_all(b"{\"op\":\"host_forward\",\"delivery\":3,\"request\":{\"op\":\"stop\"}}\n")
        .await
        .unwrap();
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_restored_host_refuses_a_previous_hosts_answer_when_the_agent_reuses_a_question_id() {
    async fn question(client: &mut Client, id: u64) -> Value {
        client
            .send(SessionRequest::Acp {
                acp: json!({"jsonrpc":"2.0","id":id,"method":"session/prompt","params":{}}),
            })
            .await;
        loop {
            if let SessionReply::Entry(entry) = client.next().await
                && entry.acp["method"] == "session/request_permission"
            {
                return entry.acp["id"].clone();
            }
        }
    }
    async fn answer(client: &mut Client, id: Value, prompt: u64) {
        client
            .send(SessionRequest::Acp {
                acp: json!({"jsonrpc":"2.0","id":id,"result":{"outcome":{"outcome":"selected"}}}),
            })
            .await;
        loop {
            if let SessionReply::Acp { acp } = client.next().await
                && acp["id"] == prompt
            {
                assert!(acp.get("error").is_none());
                return;
            }
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let initial = config_in_mode(dir.path(), "checkpoint");
    let socket = initial.socket.clone();
    let log = initial.log.clone();
    let host = tokio::spawn(run(initial));
    let mut client = Client::connect(&socket).await;
    client.subscribe().await;
    let old = question(&mut client, 1).await;
    answer(&mut client, old.clone(), 1).await;
    client.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
    drop(client);
    let last = std::fs::read_to_string(&log)
        .unwrap()
        .lines()
        .last()
        .map(|line| {
            serde_json::from_str::<Value>(line).unwrap()["seq"]
                .as_u64()
                .unwrap()
        })
        .unwrap();
    let saved = log.with_extension("checkpoint.json");
    adroit_session_host::checkpoint::Checkpoint::new("fake-1".into(), last, "opaque".into())
        .unwrap()
        .write(&saved)
        .unwrap();
    let mut restored = config_in_mode(dir.path(), "checkpoint");
    restored.resume = Some("fake-1".into());
    restored.checkpoint = Some(saved);
    let host = tokio::spawn(run(restored));
    let mut client = Client::connect(&socket).await;
    client
        .send(SessionRequest::Subscribe { from: u64::MAX })
        .await;
    assert!(matches!(client.next().await, SessionReply::Hello { .. }));
    assert!(matches!(client.next().await, SessionReply::CaughtUp { .. }));
    let current = question(&mut client, 2).await;
    assert_ne!(old, current);
    client
        .send(SessionRequest::Acp {
            acp: json!({"jsonrpc":"2.0","id":old,"result":{"outcome":{"outcome":"selected"}}}),
        })
        .await;
    assert_eq!(
        client.next().await,
        SessionReply::AlreadyAnswered { id: old }
    );
    client.send(SessionRequest::Status).await;
    assert!(matches!(
        client.next().await,
        SessionReply::Status { waiting: true, .. }
    ));
    answer(&mut client, current, 2).await;
    client.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_sleeping_host_waits_for_the_relay_to_drain_before_committing_its_marker() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "checkpoint");
    args(&mut config).push("idle".into());
    config.hibernate = true;
    config.instance = Some("test-launch".into());
    config.checkpoint_after = Some(Duration::from_millis(300));
    let socket = config.socket.clone();
    let marker = config.log.with_extension("sleeping.json");
    let host = tokio::spawn(run(config));
    let mut client = Client::connect(&socket).await;
    client
        .write
        .write_all(b"{\"op\":\"host_attach\",\"version\":1,\"fence\":true,\"handoff\":true}\n")
        .await
        .unwrap();
    let attached = client.lines.next_line().await.unwrap().unwrap();
    let attached: Value = serde_json::from_str(attached.strip_prefix('\u{1e}').unwrap()).unwrap();
    assert_eq!(attached["handoff"], true);
    let paused = tokio::time::timeout(Duration::from_secs(5), client.lines.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let paused: Value = serde_json::from_str(paused.strip_prefix('\u{1e}').unwrap()).unwrap();
    assert_eq!(paused["op"], "host_pause");
    let epoch = paused["epoch"].as_u64().unwrap();
    client
        .write
        .write_all(
            &adroit_protocol::session::line(&json!({"op":"host_fence","epoch":epoch})).unwrap(),
        )
        .await
        .unwrap();
    let parked = tokio::time::timeout(Duration::from_secs(5), client.lines.next_line())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let parked: Value = serde_json::from_str(parked.strip_prefix('\u{1e}').unwrap()).unwrap();
    assert_eq!(parked["op"], "host_park");
    assert!(!marker.exists());
    assert!(!host.is_finished());
    client
        .write
        .write_all(
            &adroit_protocol::session::line(&json!({"op":"host_parked","epoch":epoch})).unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(5), host)
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
        adroit_session_host::run::End::Sleeping
    );
    let saved: adroit_protocol::session::host::Sleeping =
        serde_json::from_slice(&std::fs::read(marker).unwrap()).unwrap();
    saved.validate().unwrap();
    assert_eq!(saved.instance, "test-launch");
    assert_eq!(saved.session, "fake-1");
    assert_eq!(saved.through, parked["last"].as_u64().unwrap());
}

#[tokio::test]
async fn a_host_whose_agent_asked_the_user_does_not_go_to_sleep_by_itself() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "checkpoint");
    args(&mut config).extend(["idle".into(), "asks".into()]);
    config.hibernate = true;
    config.instance = Some("test-launch".into());
    config.checkpoint_after = Some(Duration::from_millis(100));
    let socket = config.socket.clone();
    let marker = config.log.with_extension("sleeping.json");
    let host = tokio::spawn(run(config));
    let mut client = Client::connect(&socket).await;
    client.send(SessionRequest::Status).await;
    assert!(matches!(
        client.next().await,
        SessionReply::Status { activity: Some(activity), .. }
            if activity.ending == Some(adroit_protocol::sessions::TurnEnding::Asked)
    ));
    drop(client);
    // Kept once its time to sleep came.
    let checkpoint = marker.with_file_name("log.checkpoint.json");
    for _ in 0..100 {
        if checkpoint.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(checkpoint.exists());
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!marker.exists());
    assert!(!host.is_finished());
    host.abort();
}

#[tokio::test]
async fn a_quiescent_host_sleeps_when_asked_though_it_would_never_sleep_on_its_own() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "checkpoint");
    args(&mut config).push("idle".into());
    config.hibernate = false;
    config.checkpoint_after = None;
    config.instance = Some("test-launch".into());
    let socket = config.socket.clone();
    let marker = config.log.with_extension("sleeping.json");
    let host = tokio::spawn(run(config));
    let mut relay = Client::connect(&socket).await;
    relay
        .control(json!({"op":"host_attach","version":1,"fence":true,"handoff":true}))
        .await;
    assert_eq!(relay.private().await["op"], "host_attached");
    let mut asker = Client::connect(&socket).await;
    asker.idle_after(0).await;

    asker.control(json!({"op":"host_sleep"})).await;

    let paused = relay.private().await;
    assert_eq!(paused["op"], "host_pause");
    relay
        .control(json!({"op":"host_fence","epoch":paused["epoch"]}))
        .await;
    let parked = relay.private().await;
    assert_eq!(parked["op"], "host_park");
    relay
        .control(json!({"op":"host_parked","epoch":paused["epoch"]}))
        .await;
    assert_eq!(asker.private().await, json!({"op":"host_slept"}));
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(5), host)
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
        adroit_session_host::run::End::Sleeping
    );
    let saved: adroit_protocol::session::host::Sleeping =
        serde_json::from_slice(&std::fs::read(marker).unwrap()).unwrap();
    assert_eq!(saved.instance, "test-launch");
    assert_eq!(saved.through, parked["last"].as_u64().unwrap());
}

#[tokio::test]
async fn asking_a_host_to_sleep_is_refused_while_its_agent_waits_on_an_answer() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "checkpoint");
    args(&mut config).push("idle".into());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut client = Client::connect(&socket).await;
    client.send(SessionRequest::Subscribe { from: 1 }).await;
    client
        .send(SessionRequest::Acp {
            acp: json!({"jsonrpc":"2.0","id":1,"method":"session/prompt","params":{}}),
        })
        .await;
    loop {
        if let SessionReply::Entry(entry) = client.next().await
            && entry.acp["method"] == "session/request_permission"
        {
            break;
        }
    }

    client.control(json!({"op":"host_sleep"})).await;

    let refused = loop {
        let line = tokio::time::timeout(Duration::from_secs(5), client.lines.next_line())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        if let Some(control) = line.strip_prefix('\u{1e}') {
            break serde_json::from_str::<Value>(control).unwrap();
        }
    };
    assert_eq!(refused["op"], "host_sleep_refused");
    assert!(
        refused["reason"].as_str().unwrap().contains("answer"),
        "{refused}"
    );
    client.send(SessionRequest::Stop).await;
    assert_eq!(
        host.await.unwrap().unwrap(),
        adroit_session_host::run::End::Ended
    );
}

#[tokio::test]
async fn asking_a_host_to_sleep_is_refused_while_its_agent_works_or_cannot_keep_its_place() {
    for (modes, said) in [
        (&["checkpoint"][..], "working"),
        (&["idle"][..], "keep its place"),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let mut config = config(dir.path());
        args(&mut config).extend(modes.iter().map(|mode| mode.to_string()));
        let socket = config.socket.clone();
        let host = tokio::spawn(run(config));
        let mut asker = Client::connect(&socket).await;
        asker.control(json!({"op":"host_sleep"})).await;
        let refused = asker.private().await;
        assert_eq!(refused["op"], "host_sleep_refused", "{modes:?}");
        assert!(
            refused["reason"].as_str().unwrap().contains(said),
            "{modes:?}: {refused}"
        );
        asker.send(SessionRequest::Stop).await;
        host.await.unwrap().unwrap();
    }
}

impl Client {
    async fn forward(&mut self, delivery: u64, acp: Value) {
        self.control(json!({
            "op":"host_forward","delivery":delivery,"request":{"op":"acp","acp":acp}
        }))
        .await;
    }

    async fn prompt(&mut self, id: u64) {
        self.forward(
            id,
            json!({"jsonrpc":"2.0","id":id,"method":"session/prompt","params":{}}),
        )
        .await;
        self.told(|line| line["acp"]["params"]["text"] == "thinking")
            .await;
    }

    async fn end_turn(&mut self, delivery: u64) {
        self.forward(
            delivery,
            json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"fake-1"}}),
        )
        .await;
    }

    /// The first line to come that `wanted` takes, whoever it is for.
    async fn told(&mut self, wanted: impl Fn(&Value) -> bool) -> Value {
        loop {
            let line = tokio::time::timeout(Duration::from_secs(10), self.lines.next_line())
                .await
                .expect("a line in time")
                .unwrap()
                .expect("the connection stays open");
            let line = serde_json::from_str(line.trim_start_matches('\u{1e}')).unwrap();
            if wanted(&line) {
                return line;
            }
        }
    }
}

/// A host that never sleeps by itself, and a relay that has started a turn.
async fn in_a_turn(
    dir: &Path,
) -> (
    PathBuf,
    tokio::task::JoinHandle<std::io::Result<adroit_session_host::run::End>>,
    Client,
) {
    let mut config = config_in_mode(dir, "checkpoint");
    args(&mut config).extend(["states".into(), "until-cancelled".into()]);
    config.hibernate = false;
    config.checkpoint_after = None;
    config.instance = Some("test-launch".into());
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut relay = Client::connect(&socket).await;
    relay
        .control(json!({"op":"host_attach","version":1,"fence":true,"handoff":true,"from":1}))
        .await;
    relay.prompt(1).await;
    (socket, host, relay)
}

async fn ask_to_sleep_after_the_turn(socket: &Path) -> Value {
    let mut asker = Client::connect(socket).await;
    asker
        .control(json!({"op":"host_sleep","after_turn":true}))
        .await;
    asker.private().await
}

#[tokio::test]
async fn an_agent_that_says_it_needs_the_user_leaves_its_session_waiting_once_the_turn_is_over() {
    use adroit_protocol::sessions::TurnEnding;
    let dir = tempfile::tempdir().unwrap();
    let config = config_in_mode(dir.path(), "states");
    let socket = config.socket.clone();
    let host = tokio::spawn(run(config));
    let mut agent = Client::connect(&socket).await;
    agent.control(json!({"op":"host_await_user"})).await;
    assert_eq!(agent.private().await["op"], "host_await_user_refused");

    let mut user = Client::connect(&socket).await;
    user.send(SessionRequest::Subscribe { from: 1 }).await;
    for (said, ending) in [(true, TurnEnding::Asked), (false, TurnEnding::Finished)] {
        user.send(SessionRequest::Acp {
            acp: json!({"jsonrpc":"2.0","id":1,"method":"session/prompt","params":{}}),
        })
        .await;
        let asked = user
            .told(|line| line["acp"]["method"] == "session/request_permission")
            .await;
        if said {
            agent.control(json!({"op":"host_await_user"})).await;
            assert_eq!(agent.private().await, json!({"op":"host_awaits_user"}));
        }
        user.send(SessionRequest::Acp {
            acp: json!({"jsonrpc":"2.0","id":asked["acp"]["id"],"result":{}}),
        })
        .await;
        user.told(|line| line["acp"]["params"]["update"]["state"] == "idle")
            .await;
        user.send(SessionRequest::Status).await;
        let status = user.told(|line| line["op"] == "status").await;
        assert_eq!(
            status["activity"]["ending"],
            serde_json::to_value(ending).unwrap()
        );
    }
    user.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_host_asked_in_the_middle_of_a_turn_sleeps_once_the_turn_is_over() {
    let dir = tempfile::tempdir().unwrap();
    let (socket, host, mut relay) = in_a_turn(dir.path()).await;
    let marker = dir.path().join("log.sleeping.json");

    assert_eq!(
        ask_to_sleep_after_the_turn(&socket).await,
        json!({"op":"host_sleep_planned"})
    );
    let early = tokio::time::timeout(
        Duration::from_secs(3),
        relay.told(|line| line["op"] == "host_pause"),
    )
    .await;
    assert!(early.is_err(), "the turn still runs: {early:?}");

    relay.end_turn(2).await;
    let paused = relay.told(|line| line["op"] == "host_pause").await;
    relay
        .control(json!({"op":"host_fence","epoch":paused["epoch"]}))
        .await;
    relay.told(|line| line["op"] == "host_park").await;
    assert!(!marker.exists());
    relay
        .control(json!({"op":"host_parked","epoch":paused["epoch"]}))
        .await;
    assert_eq!(
        tokio::time::timeout(Duration::from_secs(5), host)
            .await
            .unwrap()
            .unwrap()
            .unwrap(),
        adroit_session_host::run::End::Sleeping
    );
    assert!(marker.exists());
}

#[tokio::test]
async fn a_prompt_sent_after_a_sleep_was_planned_keeps_the_session_awake() {
    let dir = tempfile::tempdir().unwrap();
    let (socket, host, mut relay) = in_a_turn(dir.path()).await;
    assert_eq!(
        ask_to_sleep_after_the_turn(&socket).await["op"],
        "host_sleep_planned"
    );

    relay.prompt(2).await;
    relay.end_turn(3).await;

    let paused = tokio::time::timeout(
        Duration::from_secs(4),
        relay.told(|line| line["op"] == "host_pause"),
    )
    .await;
    assert!(paused.is_err(), "{paused:?}");
    relay
        .control(json!({"op":"host_forward","delivery":4,"request":{"op":"stop"}}))
        .await;
    assert_eq!(
        host.await.unwrap().unwrap(),
        adroit_session_host::run::End::Ended
    );
}

#[tokio::test]
async fn a_host_plans_no_sleep_while_it_waits_on_an_answer_or_its_agent_cannot_keep_its_place() {
    for (modes, said) in [
        (&["checkpoint", "idle"][..], "answer"),
        (&["idle"][..], "keep its place"),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let mut config = config(dir.path());
        args(&mut config).extend(modes.iter().map(|mode| mode.to_string()));
        let socket = config.socket.clone();
        let host = tokio::spawn(run(config));
        let mut client = Client::connect(&socket).await;
        client.send(SessionRequest::Subscribe { from: 1 }).await;
        client
            .send(SessionRequest::Acp {
                acp: json!({"jsonrpc":"2.0","id":1,"method":"session/prompt","params":{}}),
            })
            .await;
        client
            .told(|line| line["acp"]["method"] == "session/request_permission")
            .await;

        let refused = ask_to_sleep_after_the_turn(&socket).await;

        assert_eq!(refused["op"], "host_sleep_refused", "{modes:?}");
        assert!(
            refused["reason"].as_str().unwrap().contains(said),
            "{modes:?}: {refused}"
        );
        client.send(SessionRequest::Stop).await;
        host.await.unwrap().unwrap();
    }
}

/// Asks the host for a progress row that follows `file`; its private answer.
async fn show_progress(socket: &Path, file: &Path, total: u64) -> Value {
    let mut starter = Client::connect(socket).await;
    starter
        .control(json!({"op":"host_progress","title":"Convert","file":file,"total":total}))
        .await;
    starter.private().await
}

fn script(source: &str, file: &Path) -> tokio::process::Child {
    tokio::process::Command::new("sh")
        .args(["-c", source])
        .env("PROGRESS", file)
        .kill_on_drop(true)
        .spawn()
        .unwrap()
}

/// The status and progress of each entry about the row `id`, up to its end,
/// with when it was logged.
async fn row(client: &mut Client, id: &Value) -> Vec<(u64, String, Value)> {
    let mut told = Vec::new();
    loop {
        let SessionReply::Entry(entry) = client.next().await else {
            continue;
        };
        let update = &entry.acp["params"]["update"];
        if update["toolCallId"] != *id {
            continue;
        }
        assert_eq!(entry.acp["params"]["sessionId"], "fake-1");
        assert_eq!(update["title"], "Convert");
        let status = update["status"].as_str().unwrap().to_string();
        let over = status != "in_progress";
        told.push((
            entry.at,
            status,
            update["_meta"]["adroitChat"]["progress"].clone(),
        ));
        if over {
            return told;
        }
    }
}

#[tokio::test]
async fn a_shell_loop_moves_a_row_every_client_sees_until_it_says_it_is_done() {
    let dir = tempfile::tempdir().unwrap();
    let config = config_in_mode(dir.path(), "idle");
    let (socket, log) = (config.socket.clone(), config.log.clone());
    let host = tokio::spawn(run(config));
    let mut watcher = Client::connect(&socket).await;
    watcher.send(SessionRequest::Subscribe { from: 1 }).await;
    let file = dir.path().join("progress");

    let shown = show_progress(&socket, &file, 60).await;
    assert_eq!(shown["op"], "host_progress_shown");
    assert_eq!(shown["updated"], false);
    // Two loops append at once, as scripts that work in parallel do.
    let mut child = script(
        r#"
        work() {
            for n in $(seq 1 30); do
                printf '> %s-%s\n' "$1" "$n" >>"$PROGRESS"
                sleep 0.05
                if [ "$n" = 7 ]; then mark='!'; else mark='+'; fi
                printf '%s %s-%s\n' "$mark" "$1" "$n" >>"$PROGRESS"
            done
        }
        work a & work b & wait
        echo done >>"$PROGRESS"
        "#,
        &file,
    );
    let told = row(&mut watcher, &shown["id"]).await;
    assert!(child.wait().await.unwrap().success());

    let (_, first_status, first) = &told[0];
    assert_eq!(first_status, "in_progress");
    assert_eq!((&first["done"], &first["total"]), (&json!(0), &json!(60)));
    let (_, last_status, last) = told.last().unwrap();
    assert_eq!(last_status, "failed");
    assert_eq!((&last["done"], &last["failed"]), (&json!(58), &json!(2)));
    let mut failures: Vec<&str> = last["failures"]
        .as_array()
        .unwrap()
        .iter()
        .map(|name| name.as_str().unwrap())
        .collect();
    failures.sort_unstable();
    assert_eq!(failures, ["a-7", "b-7"]);
    assert_eq!(last.get("stopped"), None);

    let between = &told[1..told.len() - 1];
    assert!(!between.is_empty(), "the row moves while the script runs");
    assert!(
        between
            .iter()
            .any(|(_, _, progress)| progress["now"].is_string()),
        "{between:?}"
    );
    for pair in between.windows(2) {
        assert!(pair[1].0 - pair[0].0 >= 450, "{pair:?}");
    }

    // The row says nothing of the agent's turn, and the log keeps it.
    watcher.send(SessionRequest::Status).await;
    assert!(
        matches!(watcher.next().await, SessionReply::Status { activity: Some(activity), .. }
        if activity.state == adroit_protocol::sessions::SessionState::Idle && activity.completed == 0)
    );
    watcher.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
    let logged = std::fs::read_to_string(log).unwrap();
    assert_eq!(
        logged
            .lines()
            .filter(|line| line.contains("adroit-progress-"))
            .count(),
        told.len()
    );
}

#[tokio::test]
async fn a_session_that_stops_leaves_its_running_row_stopped_in_the_log_with_its_last_count() {
    let dir = tempfile::tempdir().unwrap();
    let config = config(dir.path());
    let (socket, log) = (config.socket.clone(), config.log.clone());
    let host = tokio::spawn(run(config));
    let mut watcher = Client::connect(&socket).await;
    watcher.subscribe().await;
    let file = dir.path().join("progress");
    show_progress(&socket, &file, 9).await;
    watcher.entry().await;
    script("printf '+ a\\n! b\\n' >>\"$PROGRESS\"", &file)
        .wait()
        .await
        .unwrap();
    watcher.entry().await;

    watcher.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();

    let logged = std::fs::read_to_string(log).unwrap();
    let last: Value = serde_json::from_str(logged.lines().last().unwrap()).unwrap();
    let update = &last["acp"]["params"]["update"];
    assert_eq!(update["status"], "failed");
    let progress = &update["_meta"]["adroitChat"]["progress"];
    assert_eq!(progress["stopped"], true);
    assert_eq!(
        (&progress["done"], &progress["failed"]),
        (&json!(1), &json!(1))
    );
}

#[tokio::test]
async fn an_idle_session_sleeps_only_once_its_running_row_has_ended() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = config_in_mode(dir.path(), "checkpoint");
    args(&mut config).push("idle".into());
    config.hibernate = true;
    config.checkpoint_after = Some(Duration::from_millis(300));
    let socket = config.socket.clone();
    let file = dir.path().join("progress");
    let host = tokio::spawn(run(config));
    show_progress(&socket, &file, 2).await;
    std::fs::write(&file, "+ a\n").unwrap();
    let mut asker = Client::connect(&socket).await;
    asker.control(json!({"op":"host_sleep"})).await;
    let refused = asker.private().await;
    assert_eq!(refused["op"], "host_sleep_refused");
    assert!(refused["reason"].as_str().unwrap().contains("progress row"));
    drop(asker);
    tokio::time::sleep(Duration::from_millis(1500)).await;
    assert!(
        !host.is_finished(),
        "the running row keeps the session awake"
    );

    std::fs::remove_file(&file).unwrap();
    let end = tokio::time::timeout(Duration::from_secs(10), host)
        .await
        .expect("the session sleeps once the row has ended")
        .unwrap()
        .unwrap();
    assert_eq!(end, adroit_session_host::run::End::Sleeping);
}

#[tokio::test]
async fn a_socket_a_client_finds_is_listening() {
    for _ in 0..5 {
        let dir = tempfile::tempdir().unwrap();
        let config = config(dir.path());
        let socket = config.socket.clone();
        // Connects the moment the socket appears, as the server does when it
        // asks whether a host it started is up.
        let finder = std::thread::spawn(move || {
            let deadline = std::time::Instant::now() + Duration::from_secs(10);
            while !socket.exists() {
                if std::time::Instant::now() > deadline {
                    return Err(std::io::ErrorKind::TimedOut);
                }
                std::thread::yield_now();
            }
            std::os::unix::net::UnixStream::connect(&socket)
                .map(drop)
                .map_err(|e| e.kind())
        });
        let host = tokio::spawn(run(config));
        let found = tokio::task::spawn_blocking(move || finder.join().unwrap())
            .await
            .unwrap();
        assert_eq!(found, Ok(()));
        host.abort();
    }
}

#[tokio::test]
async fn a_socket_as_long_as_a_socket_can_be_is_listened_on() {
    // The longest path a Unix socket can have on this system.
    let longest: usize = if cfg!(target_os = "macos") { 103 } else { 107 };
    let base = tempfile::tempdir().unwrap();
    let room = longest
        .checked_sub(base.path().as_os_str().len() + "/".len() + "/session.sock".len())
        .expect("a temporary folder short enough to pad");
    let dir = base.path().join("s".repeat(room));
    std::fs::create_dir(&dir).unwrap();
    let config = config(&dir);
    let socket = config.socket.clone();
    assert_eq!(socket.as_os_str().len(), longest);
    let host = tokio::spawn(run(config));
    let mut client = Client::connect(&socket).await;
    client.send(SessionRequest::Status).await;
    assert!(matches!(client.next().await, SessionReply::Status { .. }));
    host.abort();
}
