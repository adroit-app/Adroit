//! The MCP server a session's agent is given, run as the agent runs it, with
//! the server and its sessions running.

mod common;

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use adroit_link::local;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{ChildStdin, ChildStdout};

/// A child process killed when the test ends, however it ends.
struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// The `adroit-next mcp` an agent runs, spoken to as the agent would.
struct Mcp {
    _child: tokio::process::Child,
    to: ChildStdin,
    from: Lines<BufReader<ChildStdout>>,
    asked: u64,
}

impl Mcp {
    fn run(state: &Path, session: &str) -> Self {
        let mut child = tokio::process::Command::new(env!("CARGO_BIN_EXE_adroit-next"))
            .args(["mcp", "--state", state.to_str().unwrap()])
            .env("ADROIT_SESSION_SECRET", session)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        Self {
            to: child.stdin.take().unwrap(),
            from: BufReader::new(child.stdout.take().unwrap()).lines(),
            _child: child,
            asked: 0,
        }
    }

    async fn ask(&mut self, method: &str, params: Value) -> Value {
        self.asked += 1;
        let request =
            json!({"jsonrpc": "2.0", "id": self.asked, "method": method, "params": params});
        self.to
            .write_all(format!("{request}\n").as_bytes())
            .await
            .unwrap();
        let line = tokio::time::timeout(Duration::from_secs(10), self.from.next_line())
            .await
            .expect("an answer in time")
            .unwrap()
            .expect("the server stays up");
        let answer: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(answer["id"], self.asked);
        answer["result"].clone()
    }

    /// What the tool `name` answered, and whether it failed.
    async fn call(&mut self, name: &str, arguments: Value) -> (String, bool) {
        let result = self
            .ask("tools/call", json!({"name": name, "arguments": arguments}))
            .await;
        (
            result["content"][0]["text"].as_str().unwrap().to_string(),
            result["isError"] == true,
        )
    }
}

async fn wait_for(what: impl Fn() -> bool, waited: &str) {
    for _ in 0..250 {
        if what() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("{waited} never happened");
}

#[tokio::test]
async fn an_agent_starts_a_session_reads_it_lists_it_and_stops_it() {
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
            "[agents.fake]\ncommand = [\"perl\", {:?}, \"idle-query\"]\nacp_sdk = \"test\"\n",
            agent.display().to_string()
        ),
    )
    .unwrap();
    let mut _server = Running(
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
        || state.join(local::SOCKET_FILE).exists(),
        "the server listening",
    )
    .await;
    let calling = tokio::net::UnixListener::bind(state.join("sessions/calling.sock")).unwrap();
    tokio::spawn(async move {
        while let Ok((socket, _)) = calling.accept().await {
            drop(socket);
        }
    });
    let caller = adroit_link::Identity::generate();
    let secret: String = caller
        .secret()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    std::fs::write(
        state.join("sessions/calling.json"),
        json!({
            "id": "calling", "agent": "fake", "cwd": dir.path(),
            "started": u64::MAX, "pid": std::process::id(), "mcp_secret": secret,
        })
        .to_string(),
    )
    .unwrap();
    let mut mcp = Mcp::run(&state, &secret);
    let initialized = mcp
        .ask(
            "initialize",
            json!({"protocolVersion": "2025-06-18", "capabilities": {}}),
        )
        .await;
    assert_eq!(initialized["serverInfo"]["name"], "adroit");

    let (started, failed) = mcp
        .call(
            "start_session",
            json!({"prompt": "Hello there", "cwd": dir.path(), "agent": "fake"}),
        )
        .await;
    assert!(!failed, "{started}");
    let id = serde_json::from_str::<Value>(&started).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();

    let log = state.join("sessions").join(format!("{id}.jsonl"));
    wait_for(
        || std::fs::read_to_string(&log).is_ok_and(|logged| logged.contains(r#""mcp":["adroit"]"#)),
        "the agent naming the adroit MCP server it was given",
    )
    .await;
    let (read, _) = mcp.call("read_session", json!({"id": id})).await;
    let read: Value = serde_json::from_str(&read).unwrap();
    assert_eq!(read.as_array().unwrap().len(), 1);
    assert_eq!(read[0]["from"], "user");
    let text = read[0]["text"].as_str().unwrap();
    assert!(text.starts_with("Adroit peer message."));
    assert!(text.contains("\"session\":\"calling\""));
    assert!(text.ends_with("\n\nHello there"));
    let (listed, _) = mcp.call("sessions", json!({})).await;
    let listed: Value = serde_json::from_str(&listed).unwrap();
    let code = listed[0]["code"]
        .as_str()
        .expect("sessions have a short code");
    assert_eq!(code.len(), 4);
    let opened_by =
        json!({"code": listed[1]["code"], "session": "calling", "name": null, "cwd": dir.path()});
    assert_eq!(listed[0]["opened_by"], opened_by);
    assert_eq!(listed[1]["opened_by"], Value::Null);
    assert!(listed[1].get("opened_by").is_some());
    assert_eq!(
        listed[0],
        json!({"id": id, "code": code, "cwd": dir.path(), "agent": "fake", "state": "waiting on the user", "yours": false, "opened_by": opened_by})
    );
    assert_eq!(listed[1]["id"], "calling");
    assert_eq!(listed[1]["yours"], true);

    let (stopped, failed) = mcp.call("stop_session", json!({"id": code})).await;
    assert!(!failed, "{stopped}");
    let (listed, _) = mcp.call("sessions", json!({})).await;
    assert_eq!(
        serde_json::from_str::<Value>(&listed).unwrap()[0]["opened_by"],
        opened_by
    );
    assert_eq!(
        serde_json::from_str::<Value>(&listed).unwrap()[0]["state"],
        "released"
    );
    _server.0.kill().unwrap();
    _server.0.wait().unwrap();
    assert_eq!(
        mcp.ask("tools/call", json!({"name":"sessions", "arguments":{}}))
            .await,
        Value::Null
    );
    _server = Running(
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
    // The socket pathname can survive a stopped server; wait for the new
    // process to accept connections rather than only for its pathname.
    for _ in 0..250 {
        let reply = mcp
            .ask("tools/call", json!({"name":"sessions", "arguments":{}}))
            .await;
        if reply["isError"] == false {
            let listed: Value =
                serde_json::from_str(reply["content"][0]["text"].as_str().unwrap()).unwrap();
            assert_eq!(listed[0]["opened_by"], opened_by);
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the same MCP process did not reconnect after the server restarted");
}

#[test]
fn a_session_id_without_its_private_credential_cannot_run_the_mcp_server() {
    let dir = tempfile::tempdir().unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_adroit-next"))
        .args(["mcp", "--state", dir.path().to_str().unwrap()])
        .env("ADROIT_SESSION", "someone-else")
        .env_remove("ADROIT_SESSION_SECRET")
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("credential is missing"));
}

#[tokio::test]
async fn an_agent_reads_a_conversation_larger_than_one_link_message() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let agent = Path::new(env!("CARGO_MANIFEST_DIR")).join("../session-host/tests/fake-agent.pl");
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        format!(
            "[agents.fake]\ncommand = [\"perl\", {:?}, \"words=18\", \"idle-query\"]\nacp_sdk = \"test\"\n",
            agent.display().to_string()
        ),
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
        || state.join(local::SOCKET_FILE).exists(),
        "the server listening",
    )
    .await;
    let calling = tokio::net::UnixListener::bind(state.join("sessions/calling.sock")).unwrap();
    tokio::spawn(async move {
        while let Ok((socket, _)) = calling.accept().await {
            drop(socket);
        }
    });
    let secret: String = adroit_link::Identity::generate()
        .secret()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    std::fs::write(
        state.join("sessions/calling.json"),
        json!({
            "id": "calling", "agent": "fake", "cwd": dir.path(), "started": u64::MAX,
            "pid": std::process::id(), "mcp_secret": secret,
        })
        .to_string(),
    )
    .unwrap();
    let mut mcp = Mcp::run(&state, &secret);
    let (started, failed) = mcp
        .call(
            "start_session",
            json!({"prompt":"hello", "cwd":dir.path(), "agent":"fake"}),
        )
        .await;
    assert!(!failed, "{started}");
    let id = serde_json::from_str::<Value>(&started).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let log = state.join("sessions").join(format!("{id}.jsonl"));
    wait_for(
        || {
            std::fs::read_to_string(&log)
                .is_ok_and(|logged| logged.contains("session/request_permission"))
        },
        "the large answer finishing",
    )
    .await;
    let (read, failed) = mcp.call("read_session", json!({"id":id})).await;
    assert!(!failed, "{read}");
    let messages: Value = serde_json::from_str(&read).unwrap();
    assert_eq!(messages[1]["text"].as_str().unwrap().len(), 18 << 20);
    let (_, failed) = mcp.call("stop_session", json!({"id":id})).await;
    assert!(!failed);
}

#[tokio::test]
async fn an_agent_discovers_tools_before_its_session_host_is_ready() {
    let dir = tempfile::tempdir().unwrap();
    let secret: String = adroit_link::Identity::generate()
        .secret()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let mut mcp = Mcp::run(dir.path(), &secret);
    let initialized = mcp
        .ask("initialize", json!({"protocolVersion":"2025-06-18"}))
        .await;
    assert_eq!(initialized["serverInfo"]["name"], "adroit");
    let listed = mcp.ask("tools/list", json!({})).await;
    assert!(
        listed["tools"]
            .as_array()
            .unwrap()
            .iter()
            .any(|tool| tool["name"] == "sessions")
    );
    let unavailable = mcp
        .ask("tools/call", json!({"name":"sessions", "arguments":{}}))
        .await;
    assert_eq!(unavailable, Value::Null);
}
