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
        Command::new(env!("CARGO_BIN_EXE_adroit-next"))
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
        Command::new(env!("CARGO_BIN_EXE_adroit-next"))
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
