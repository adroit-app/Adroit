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
            .args([
                "mcp",
                "--state",
                state.to_str().unwrap(),
                "--session",
                session,
            ])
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
            "[agents.fake]\ncommand = [\"perl\", {:?}]\nacp_sdk = \"test\"\n",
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
    let mut mcp = Mcp::run(&state, "calling");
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

    let (read, _) = mcp.call("read_session", json!({"id": id})).await;
    assert_eq!(
        serde_json::from_str::<Value>(&read).unwrap(),
        json!([{"from": "user", "text": "Hello there"}])
    );
    let log = state.join("sessions").join(format!("{id}.jsonl"));
    wait_for(
        || std::fs::read_to_string(&log).is_ok_and(|logged| logged.contains(r#""mcp":["adroit"]"#)),
        "the agent naming the adroit MCP server it was given",
    )
    .await;
    let (listed, _) = mcp.call("sessions", json!({})).await;
    assert_eq!(
        serde_json::from_str::<Value>(&listed).unwrap(),
        json!([{"id": id, "cwd": dir.path(), "agent": "fake", "state": "waiting on the user", "yours": false}])
    );

    let (stopped, failed) = mcp.call("stop_session", json!({"id": id})).await;
    assert!(!failed, "{stopped}");
    let (listed, _) = mcp.call("sessions", json!({})).await;
    assert_eq!(
        serde_json::from_str::<Value>(&listed).unwrap()[0]["state"],
        "released"
    );
}
