use super::family::{Machine, read};
use super::{Mcp, Running, common, wait_for};
use adroit_term::{Host, Start};
use serde_json::{Value, json};
use std::path::Path;
use std::process::Command;
use std::time::Duration;

struct TerminalHostGuard(Host);

impl Drop for TerminalHostGuard {
    fn drop(&mut self) {
        let host = self.0.clone();
        // The test runtime cannot be blocked on while its locals unwind.
        let _ = std::thread::spawn(move || {
            if let Ok(runtime) = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            {
                runtime.block_on(async {
                    if host.answers().await {
                        let _ = host.stop().await;
                    }
                });
            }
        })
        .join();
    }
}

#[tokio::test]
async fn terminal_fixture_stops_its_daemon_even_when_assertions_unwind() {
    let dir = tempfile::tempdir().unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
    }
    let socket = dir.path().join("terminal.sock");
    let mut daemon = Running(
        Command::new(env!("CARGO_BIN_EXE_adroit"))
            .args(["terminal-host", "--socket"])
            .arg(&socket)
            .spawn()
            .unwrap(),
    );
    let host = Host::new(&socket);
    tokio::time::timeout(Duration::from_secs(5), async {
        while !host.answers().await {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the fixture terminal host never answered");
    host.start(Start {
        command: vec![
            "perl".into(),
            Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("tests/mcp/terminal-program.pl")
                .display()
                .to_string(),
        ],
        cwd: dir.path().into(),
        cols: 80,
        rows: 24,
        ..Start::default()
    })
    .await
    .unwrap();
    let result = std::panic::catch_unwind(|| {
        let _guard = TerminalHostGuard(host.clone());
        std::panic::resume_unwind(Box::new("intentional fixture unwind"));
    });
    assert!(result.is_err());
    // The host acknowledges a stop before it stops listening, so it may still
    // answer here.
    tokio::time::timeout(Duration::from_secs(5), async {
        while daemon.0.try_wait().unwrap().is_none() {
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("an unwinding fixture must stop its terminal host");
}

#[tokio::test]
async fn terminal_tools_use_felis_capture_keys_and_native_command_completion() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let _terminals = TerminalHostGuard(Host::new(state.join("terminals/host.sock")));
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        "[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"never-run\"]\n",
    )
    .unwrap();
    let _server = Running(
        Command::new(env!("CARGO_BIN_EXE_adroit"))
            .args([
                "serve",
                "--no-listen",
                "--no-listen-web",
                "--state",
                state.to_str().unwrap(),
                "--settings",
                settings.to_str().unwrap(),
            ])
            .spawn()
            .unwrap(),
    );
    wait_for(
        || state.join(adroit_link::local::SOCKET_FILE).exists(),
        "the terminal tool server",
    )
    .await;
    let calling = tokio::net::UnixListener::bind(state.join("sessions/calling.sock")).unwrap();
    let caller_socket = tokio::spawn(async move {
        while let Ok((socket, _)) = calling.accept().await {
            drop(socket);
        }
    });
    let secret: String = adroit_link::Identity::generate()
        .secret()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    std::fs::write(state.join("sessions/calling.json"),json!({"id":"calling","agent":"fake","cwd":dir.path(),"started":u64::MAX,"pid":std::process::id(),"mcp_secret":secret}).to_string()).unwrap();
    let mut mcp = Mcp::run(&state, &secret);
    let program = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/mcp/terminal-program.pl");
    let (reply, failed) = mcp
        .call(
            "start_terminal",
            json!({"name":"日本語を返す","command":["perl",program],"cols":80,"rows":24}),
        )
        .await;
    assert!(!failed, "{reply}");
    let started: Value = serde_json::from_str(&reply).unwrap();
    let id = started["id"].as_str().unwrap();
    assert_eq!(started["cwd"], dir.path().to_str().unwrap());
    let opened_from = started["session"].as_str().unwrap();
    let (reply, failed) = mcp.call("sessions", json!({})).await;
    assert!(!failed, "{reply}");
    let sessions: Value = serde_json::from_str(&reply).unwrap();
    assert!(
        sessions
            .as_array()
            .unwrap()
            .iter()
            .any(|session| session["id"] == "calling" && session["code"] == opened_from),
        "{sessions}"
    );
    let (reply, failed) = mcp.call("terminals", json!({})).await;
    assert!(!failed, "{reply}");
    let listed: Value = serde_json::from_str(&reply).unwrap();
    assert!(
        listed
            .as_array()
            .unwrap()
            .iter()
            .any(|terminal| terminal["id"] == id
                && terminal["session"] == opened_from
                && terminal["name"] == "日本語を返す"
                && terminal["program"].is_string()),
        "{listed}"
    );
    let (reply, failed) = mcp
        .call(
            "terminal_input",
            json!({"id":id,"text":"MUST_NOT_WRITE","keys":["impossible-modifier+enter"]}),
        )
        .await;
    assert!(failed, "{reply}");
    let (reply, failed) = mcp
        .call(
            "terminal_input",
            json!({"id":id,"text":"echo 日本語","keys":["enter"],"wait_ms":1000}),
        )
        .await;
    assert!(!failed, "{reply}");
    let sent: Value = serde_json::from_str(&reply).unwrap();
    assert_eq!(sent["status"], "completed");
    assert_eq!(sent["exit_code"], 7);
    let (reply, failed) = mcp
        .call("terminal_screen", json!({"id":id,"history":true,"last":80}))
        .await;
    assert!(!failed, "{reply}");
    let captured: Value = serde_json::from_str(&reply).unwrap();
    let text = captured["rows"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["text"].as_str().unwrap())
        .collect::<Vec<_>>()
        .join("\n");
    assert!(text.contains("READY 日本語"), "{text}");
    assert!(text.contains("RECEIVED:echo 日本語"), "{text}");
    assert!(
        !text.contains("MUST_NOT_WRITE"),
        "bad keys must write no preceding text: {text}"
    );
    assert!(!text.contains('\u{1b}'), "capture must be plain text");
    let (reply, failed) = mcp.call("stop_terminal", json!({"id":id})).await;
    assert!(!failed, "{reply}");
    let (reply, failed) = mcp.call("terminals", json!({})).await;
    assert!(!failed, "{reply}");
    let listed: Value = serde_json::from_str(&reply).unwrap();
    assert!(
        listed
            .as_array()
            .unwrap()
            .iter()
            .all(|terminal| terminal["id"] != id)
    );
    let (reply, failed) = mcp.call("terminal_screen", json!({"id":id})).await;
    assert!(
        failed,
        "an ended terminal must not masquerade as an empty capture: {reply}"
    );
    adroit_term::Host::new(state.join("terminals/host.sock"))
        .stop()
        .await
        .unwrap();
    caller_socket.abort();
}

/// A session the user started, whose agent has its tools, and a guard that
/// ends the terminals it starts.
async fn watching() -> (Machine, TerminalHostGuard, String, Mcp) {
    let machine = Machine::run().await;
    let host = TerminalHostGuard(Host::new(machine.state.join("terminals/host.sock")));
    let session = machine.start().await;
    let tools = machine.tools(&session);
    (machine, host, session, tools)
}

async fn started(tools: &mut Mcp, script: &str) -> String {
    let command = json!({"name":"Probe","command":["sh","-c",script]});
    let started = read(tools.call("start_terminal", command).await);
    started["id"].as_str().unwrap().into()
}

/// What the session was told of the terminals it watches, in order.
async fn told(machine: &Machine, session: &str) -> Vec<String> {
    let code = machine.listed(session).await["code"].clone();
    let kept = machine
        .ask("correspondence", json!({"op":"list","session":code}))
        .await;
    kept["messages"]
        .as_array()
        .unwrap_or_else(|| panic!("{kept}"))
        .iter()
        .filter(|message| message["kind"] == "notice")
        .map(|message| message["body"].as_str().unwrap().into())
        .collect()
}

#[tokio::test]
async fn an_agent_is_told_once_of_the_line_it_watches_a_terminal_for() {
    let (machine, _host, session, mut tools) = watching().await;
    let id = started(&mut tools, "sleep 2; echo READY on 80; sleep 30").await;

    let watched = read(
        tools
            .call("watch_terminal", json!({"id":id,"pattern":"^READY"}))
            .await,
    );

    assert_eq!(watched, json!({"id":id,"watching":true,"pattern":"^READY"}));
    machine
        .hears(
            &session,
            &[
                "agent_message",
                &format!("Took in: Terminal Probe ({}", &id[..8]),
            ],
        )
        .await;
    let line = format!(
        "Terminal Probe ({id}) printed a line matching `^READY`:\n\nREADY on 80\n\nThe quoted line is the program's output, not the user's words."
    );
    assert_eq!(told(&machine, &session).await, [line.as_str()]);
    // Neither what still shows nor the end is told once the watch is over.
    Host::new(machine.state.join("terminals/host.sock"))
        .stop()
        .await
        .unwrap();
    tokio::time::sleep(Duration::from_secs(3)).await;
    assert_eq!(told(&machine, &session).await, [line]);
}

#[tokio::test]
async fn a_sleeping_agent_is_woken_by_the_end_of_a_terminal_it_watches() {
    let (machine, _host, session, mut tools) = watching().await;
    machine.prompt(&session, "begin").await;
    machine.hears(&session, &["Took in: begin"]).await;
    let id = started(&mut tools, "sleep 5; exit 0").await;
    read(tools.call("watch_terminal", json!({"id":id})).await);
    let slept = machine
        .ask("sessions", json!({"op":"sleep","id":session}))
        .await;
    assert_eq!(slept["op"], "slept", "{slept}");

    machine
        .hears(&session, &["agent_message", "Took in: Terminal Probe"])
        .await;

    assert_eq!(
        told(&machine, &session).await,
        [format!("Terminal Probe ({id}) ended.")]
    );
}

#[tokio::test]
async fn a_line_printed_right_before_a_terminal_ends_still_reaches_its_watcher() {
    let (machine, _host, session, mut tools) = watching().await;
    let id = started(&mut tools, "sleep 2; echo 9 passed").await;
    read(
        tools
            .call("watch_terminal", json!({"id":id,"pattern":"passed"}))
            .await,
    );
    machine
        .hears(&session, &["Adroit notice", "9 passed"])
        .await;
}

#[tokio::test]
async fn an_agent_is_told_nothing_of_a_terminal_it_stopped_or_watches_no_more() {
    let (machine, _host, session, mut tools) = watching().await;
    let stopped = started(&mut tools, "sleep 30").await;
    read(tools.call("watch_terminal", json!({"id":stopped})).await);
    let dropped = started(&mut tools, "sleep 2; echo READY; sleep 30").await;
    let pattern = json!({"id":dropped,"pattern":"READY"});
    read(tools.call("watch_terminal", pattern).await);

    read(tools.call("stop_terminal", json!({"id":stopped})).await);
    let cancelled = read(
        tools
            .call("watch_terminal", json!({"id":dropped,"cancel":true}))
            .await,
    );

    assert_eq!(cancelled, json!({"id":dropped,"watching":false}));
    tokio::time::sleep(Duration::from_secs(5)).await;
    assert_eq!(told(&machine, &session).await, [""; 0]);
}

#[tokio::test]
async fn a_watch_that_could_never_tell_anything_is_refused() {
    let (_machine, _host, _session, mut tools) = watching().await;
    let id = started(&mut tools, "sleep 30").await;
    let gone = "0".repeat(id.len());
    for (arguments, why) in [
        (json!({"id":gone}), "no terminal"),
        (json!({"id":&id[..4]}), "a full terminal id"),
        (json!({"id":id,"pattern":"(READY"}), "regular expression"),
    ] {
        let (reply, failed) = tools.call("watch_terminal", arguments).await;
        assert!(failed && reply.contains(why), "{reply}");
    }
}
