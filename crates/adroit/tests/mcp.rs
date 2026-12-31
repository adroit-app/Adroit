//! The MCP server a session's agent is given, run as the agent runs it, with
//! the server and its sessions running.

mod common;
#[path = "mcp/family.rs"]
mod family;
#[path = "mcp/models.rs"]
mod models;
#[path = "mcp/moving.rs"]
mod moving;
#[path = "mcp/terminal_tools.rs"]
mod terminal_tools;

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

fn jj(cwd: &Path, args: &[&str]) -> String {
    let output = Command::new("jj")
        .args([
            "--config",
            "user.name=\"Native Test\"",
            "--config",
            "user.email=\"native@example.test\"",
        ])
        .args(args)
        .current_dir(cwd)
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "jj {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8(output.stdout).unwrap().trim().to_string()
}

/// The `adroit mcp` an agent runs, spoken to as the agent would.
struct Mcp {
    _child: tokio::process::Child,
    to: ChildStdin,
    from: Lines<BufReader<ChildStdout>>,
    asked: u64,
}

impl Mcp {
    fn run(state: &Path, session: &str) -> Self {
        let mut child = tokio::process::Command::new(env!("CARGO_BIN_EXE_adroit"))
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
    // The server names folders by their real path, and a temporary folder
    // on macOS is reached through a link.
    let project = dir.path().canonicalize().unwrap().join("project");
    jj(dir.path(), &["git", "init", "--colocate", "project"]);
    std::fs::write(project.join("base-marker"), "requested base\n").unwrap();
    jj(&project, &["describe", "-m", "base fixture"]);
    jj(&project, &["new", "-m", "later fixture"]);
    std::fs::write(project.join("base-marker"), "later working copy\n").unwrap();
    let base = jj(
        &project,
        &["log", "-r", "@-", "--no-graph", "-T", "commit_id"],
    );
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
    let catalog_agent = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/models-agent.pl");
    let catalog_log = dir.path().join("catalog.jsonl");
    std::fs::write(
        &settings,
        format!(
            "[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, \"idle-query\", \"edits=/src/edited.rs\"]\n[[agents]]\nid = \"catalog\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, {:?}, \"ok\"]\n[[agents]]\nid = \"unavailable\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, {:?}, \"fail\"]\n[[agents]]\nid = \"unsupported\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, {:?}, \"unsupported\"]\n",
            agent.display().to_string(), catalog_agent.display().to_string(), catalog_log.display().to_string(), catalog_agent.display().to_string(), catalog_log.display().to_string(), catalog_agent.display().to_string(), catalog_log.display().to_string()
        ),
    )
    .unwrap();
    let mut _server = Running(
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
            "id": "calling", "agent": "fake", "cwd": project,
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

    for arguments in [
        json!({"profile":"missing"}),
        json!({"profile":"catalog","cwd":"relative"}),
    ] {
        let (reply, failed) = mcp.call("models", arguments).await;
        assert!(failed, "{reply}");
        assert!(
            !catalog_log.exists(),
            "invalid filters must not start a probe"
        );
    }
    let (catalog, failed) = mcp
        .call("models", json!({"profile":"catalog","cwd":project}))
        .await;
    assert!(!failed, "{catalog}");
    let catalog: Value = serde_json::from_str(&catalog).unwrap();
    assert_eq!(
        catalog,
        json!({"profiles":[{"id":"catalog","agent":"catalog","options":{"_meta":{"opaque":"kept"},"configOptions":[{"configId":"native-model","type":"select","category":"model","currentValue":"native-large","options":[{"value":"native-large","name":"Large"}],"_meta":{"native":17}}]}}]})
    );
    let probe: Vec<Value> = std::fs::read_to_string(&catalog_log)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(
        probe
            .iter()
            .map(|request| request["method"].as_str().unwrap())
            .collect::<Vec<_>>(),
        ["initialize", "session/options"]
    );
    assert_eq!(probe[1]["params"]["cwd"], project.to_str().unwrap());
    let (listed, failed) = mcp.call("sessions", json!({})).await;
    assert!(!failed);
    assert_eq!(
        serde_json::from_str::<Value>(&listed)
            .unwrap()
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        std::fs::read_dir(state.join("sessions"))
            .unwrap()
            .filter_map(Result::ok)
            .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "jsonl"))
            .count(),
        0,
        "discovery must not create conversation history"
    );
    for (profile, has_error) in [("unavailable", true), ("unsupported", false)] {
        let (reply, failed) = mcp.call("models", json!({"profile":profile})).await;
        assert!(!failed, "{reply}");
        assert!(!reply.contains("PRIVATE_LAUNCH_SECRET"));
        let reply: Value = serde_json::from_str(&reply).unwrap();
        assert!(reply["profiles"][0]["options"].is_null());
        assert_eq!(reply["profiles"][0].get("error").is_some(), has_error);
    }

    for (extra, reason) in [
        (json!({"name":"bad\nname"}), "name"),
        (json!({"base":base}), "worktree"),
    ] {
        let mut arguments = json!({"prompt":"Must not start", "cwd":project, "agent":"fake"});
        arguments
            .as_object_mut()
            .unwrap()
            .extend(extra.as_object().unwrap().clone());
        let (reply, failed) = mcp.call("start_session", arguments).await;
        if !failed {
            let id: Value = serde_json::from_str(&reply).unwrap();
            mcp.call("stop_session", json!({"id":id["id"]})).await;
        }
        assert!(failed, "invalid startup choice was accepted: {reply}");
        assert!(reply.contains(reason), "{reply}");
        let (listed, _) = mcp.call("sessions", json!({})).await;
        assert_eq!(
            serde_json::from_str::<Value>(&listed)
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1,
            "invalid choices must not create a launch"
        );
    }

    let (started, failed) = mcp
        .call(
            "start_session",
            json!({"prompt": "Hello there", "cwd": project, "agent": "fake", "name": "Investigate retry 日本語", "worktree":"review-base", "base":base, "independent":true}),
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
    assert!(
        text.starts_with("Adroit peer message. Work request."),
        "{text}"
    );
    assert!(text.contains("\"session\":\"calling\""));
    assert!(text.ends_with("\n\nHello there"));
    let (listed, _) = mcp.call("sessions", json!({})).await;
    let listed: Value = serde_json::from_str(&listed).unwrap();
    let code = listed[0]["code"]
        .as_str()
        .expect("sessions have a short code");
    assert_eq!(code.len(), 4);
    let cwd = listed[0]["cwd"].as_str().unwrap();
    assert_ne!(Path::new(cwd), project);
    assert_eq!(
        std::fs::read_to_string(Path::new(cwd).join("base-marker")).unwrap(),
        "requested base\n"
    );
    assert_eq!(
        std::fs::read_to_string(project.join("base-marker")).unwrap(),
        "later working copy\n"
    );
    let opened_by =
        json!({"code": listed[1]["code"], "session": "calling", "name": null, "cwd": project});
    assert_eq!(
        serde_json::from_str::<Value>(&started).unwrap(),
        json!({"id":id,"code":code,"name":"Investigate retry 日本語","cwd":cwd,"child":false,"taken_up":true})
    );
    assert_eq!(listed[0]["opened_by"], opened_by);
    assert_eq!(listed[1]["opened_by"], Value::Null);
    assert!(listed[1].get("opened_by").is_some());
    assert_eq!(
        listed[0],
        json!({"id": id, "code": code, "cwd": cwd, "agent": "fake", "state": "waiting on the user", "yours": false, "opened_by": opened_by, "title": "Investigate retry 日本語", "edited": ["/src/edited.rs"]})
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
    let output = Command::new(env!("CARGO_BIN_EXE_adroit"))
        .args(["mcp", "--state", dir.path().to_str().unwrap()])
        .env("ADROIT_SESSION", "someone-else")
        .env_remove("ADROIT_SESSION_SECRET")
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert!(String::from_utf8_lossy(&output.stderr).contains("credential is missing"));
}

#[tokio::test]
async fn explicit_models_are_native_choices_and_fallbacks_receive_no_first_prompt() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let agent = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/startup-model-agent.pl");
    let accepted_log = dir.path().join("accepted.jsonl");
    let fallback_log = dir.path().join("fallback.jsonl");
    let context_log = dir.path().join("context.jsonl");
    let settings = dir.path().join("settings.toml");
    std::fs::write(&settings,format!("[[agents]]\nid = \"choose\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, {:?}, \"accept\"]\n[[agents]]\nid = \"fallback\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, {:?}, \"fallback\"]\n[[agents]]\nid = \"context\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, {:?}, \"context\"]\n",agent.display().to_string(),accepted_log.display().to_string(),agent.display().to_string(),fallback_log.display().to_string(),agent.display().to_string(),context_log.display().to_string())).unwrap();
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
        || state.join(local::SOCKET_FILE).exists(),
        "the model server listening",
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
    let project = dir.path().join("project");
    std::fs::write(state.join("sessions/calling.json"),json!({"id":"calling","agent":"choose","cwd":project,"started":u64::MAX,"pid":std::process::id(),"mcp_secret":secret}).to_string()).unwrap();
    let mut mcp = Mcp::run(&state, &secret);
    jj(dir.path(), &["git", "init", "--colocate", "project"]);
    std::fs::write(project.join("model-context"), "offered by base\n").unwrap();
    jj(&project, &["describe", "-m", "model context base"]);
    jj(&project, &["new", "-m", "later model context"]);
    std::fs::write(project.join("model-context"), "not offered here\n").unwrap();
    let base = jj(
        &project,
        &["log", "-r", "@-", "--no-graph", "-T", "commit_id"],
    );
    let (reply,failed) = mcp.call("start_session",json!({"profile":"context","cwd":project,"worktree":"model-base","base":base,"model":"base-only","permissions":"read_only","prompt":"Use the base's model"})).await;
    assert!(!failed, "the requested base offers this model: {reply}");
    let id = serde_json::from_str::<Value>(&reply).unwrap()["id"].clone();
    wait_for(
        || std::fs::read_to_string(&context_log).is_ok_and(|log| log.contains("session/prompt")),
        "the base model receiving its prompt",
    )
    .await;
    let trace: Vec<Value> = std::fs::read_to_string(&context_log)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let options_cwd = trace
        .iter()
        .find(|request| request["method"] == "session/options")
        .unwrap()["params"]["cwd"]
        .as_str()
        .unwrap();
    assert_ne!(Path::new(options_cwd), project);
    assert_eq!(
        std::fs::read_to_string(Path::new(options_cwd).join("model-context")).unwrap(),
        "offered by base\n"
    );
    let (reply, failed) = mcp.call("stop_session", json!({"id":id})).await;
    assert!(!failed, "{reply}");
    for method in ["session/options", "session/new"] {
        let request = trace
            .iter()
            .find(|request| request["method"] == method)
            .unwrap();
        assert_eq!(
            request["params"]["_meta"]["acpAdapter"]["permissions"],
            "read_only"
        );
    }
    let record: Value = serde_json::from_slice(
        &std::fs::read(
            state
                .join("sessions")
                .join(format!("{}.json", id.as_str().unwrap())),
        )
        .unwrap(),
    )
    .unwrap();
    assert_eq!(
        record["startup_meta"]["acpAdapter"]["permissions"],
        "read_only"
    );
    let stream = tokio::net::UnixStream::connect(state.join(local::SOCKET_FILE))
        .await
        .unwrap();
    let (read, write) = adroit_link::byte_stream(stream);
    let connection = adroit_link::connect(
        read,
        write,
        &adroit_link::Identity::generate(),
        local::server_in(&state).unwrap(),
    )
    .await
    .unwrap();
    let mut resume = connection.open("sessions").unwrap();
    resume
        .send(
            serde_json::to_vec(&adroit_protocol::sessions::SessionsRequest::Resume {
                id: id.as_str().unwrap().into(),
                config_options: Vec::new(),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let reply: adroit_protocol::sessions::SessionsReply =
        serde_json::from_slice(&resume.recv().await.unwrap().unwrap()).unwrap();
    let adroit_protocol::sessions::SessionsReply::Started { session: resumed } = reply else {
        panic!("the retained launch could not be resumed: {reply:?}");
    };
    let (reply, failed) = mcp.call("stop_session", json!({"id":resumed.id})).await;
    assert!(!failed, "{reply}");
    let trace: Vec<Value> = std::fs::read_to_string(&context_log)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let resumed_setup = trace
        .iter()
        .find(|request| request["method"] == "session/resume")
        .unwrap();
    assert_eq!(
        resumed_setup["params"]["_meta"]["acpAdapter"]["permissions"],
        "read_only"
    );
    let record: Value = serde_json::from_slice(
        &std::fs::read(state.join("sessions").join(format!("{}.json", resumed.id))).unwrap(),
    )
    .unwrap();
    assert_eq!(
        record["startup_meta"]["acpAdapter"]["permissions"],
        "read_only"
    );
    let (reply,failed) = mcp.call("start_session",json!({"profile":"context","cwd":project,"worktree":"model-invalid","base":base,"model":"not-offered","prompt":"Must not start"})).await;
    assert!(failed, "{reply}");
    let trace: Vec<Value> = std::fs::read_to_string(&context_log)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let refused_cwd = trace
        .iter()
        .rev()
        .find(|request| request["method"] == "session/options")
        .unwrap()["params"]["cwd"]
        .as_str()
        .unwrap();
    assert!(
        !Path::new(refused_cwd).exists(),
        "an invalid model must take back its new worktree"
    );
    let (reply, failed) = mcp
        .call(
            "start_session",
            json!({"profile":"choose","model":"native-small","prompt":"Work with Small"}),
        )
        .await;
    assert!(!failed, "{reply}");
    let id = serde_json::from_str::<Value>(&reply).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    wait_for(
        || std::fs::read_to_string(&accepted_log).is_ok_and(|log| log.contains("session/prompt")),
        "the chosen model's first prompt",
    )
    .await;
    let trace: Vec<Value> = std::fs::read_to_string(&accepted_log)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let setup = trace
        .iter()
        .find(|request| request["method"] == "session/new")
        .unwrap();
    assert_eq!(
        setup["params"]["configOptions"],
        json!([{"configId":"native-model","type":"id","value":"native-small"}])
    );
    assert!(
        trace
            .iter()
            .any(|request| request["method"] == "session/options")
    );
    let (reply, failed) = mcp.call("stop_session", json!({"id":id})).await;
    assert!(!failed, "{reply}");
    let (reply, failed) = mcp
        .call(
            "start_session",
            json!({"profile":"choose","model":"not-offered","prompt":"Must not start"}),
        )
        .await;
    assert!(failed, "{reply}");
    let (reply,failed) = mcp.call("start_session",json!({"profile":"fallback","model":"native-small","prompt":"Must not work with Large"})).await;
    assert!(
        failed,
        "a silently substituted model must not get the prompt: {reply}"
    );
    let (listed, failed) = mcp.call("sessions", json!({})).await;
    assert!(!failed);
    let listed: Value = serde_json::from_str(&listed).unwrap();
    let fallback = listed
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["agent"] == "fallback")
        .unwrap();
    assert!(
        reply.contains(fallback["id"].as_str().unwrap()),
        "an already-started launch must be identified: {reply}"
    );
    assert!(
        !std::fs::read_to_string(&fallback_log)
            .unwrap()
            .contains("session/prompt")
    );
    let (reply, failed) = mcp.call("stop_session", json!({"id":fallback["id"]})).await;
    assert!(!failed, "{reply}");
    assert_eq!(
        listed.as_array().unwrap().len(),
        5,
        "an unknown model creates no launch, including after the retained resume"
    );
    caller_socket.abort();
}

#[tokio::test]
async fn peer_profiles_use_the_machine_default_and_refuse_mismatches_before_launch() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let agent = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/profile-agent.pl");
    let settings = dir.path().join("settings.toml");
    std::fs::write(&settings,format!("default_profile = \"work\"\n[[agents]]\nid = \"private\"\nkind = \"acp\"\ncommand = [\"must-not-launch-the-callers-account\"]\n[[agents]]\nid = \"work\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, \"idle-query\"]\n",agent.display().to_string())).unwrap();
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
        || state.join(local::SOCKET_FILE).exists(),
        "the profile server listening",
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
    std::fs::write(state.join("sessions/calling.json"),json!({"id":"calling","agent":"private","cwd":dir.path(),"started":u64::MAX,"pid":std::process::id(),"mcp_secret":secret}).to_string()).unwrap();
    let mut mcp = Mcp::run(&state, &secret);
    for selectors in [
        json!({"profile":"missing"}),
        json!({"profile":"work","agent":"private"}),
        json!({"agent":"missing"}),
    ] {
        let mut arguments = json!({"prompt":"Must not start"});
        arguments
            .as_object_mut()
            .unwrap()
            .extend(selectors.as_object().unwrap().clone());
        let (reply, failed) = mcp.call("start_session", arguments).await;
        assert!(failed, "{reply}");
        assert_eq!(
            std::fs::read_dir(state.join("sessions"))
                .unwrap()
                .filter_map(Result::ok)
                .filter(|entry| !entry.file_name().to_string_lossy().starts_with('.'))
                .filter(|entry| entry.path().extension().is_some_and(|ext| ext == "json"))
                .count(),
            1,
            "refused selectors must leave no launch record"
        );
    }
    let mut retained = None;
    for selectors in [
        json!({}),
        json!({"profile":"work"}),
        json!({"profile":"work","agent":"work"}),
    ] {
        let mut arguments = json!({"prompt":"Use the selected account"});
        arguments
            .as_object_mut()
            .unwrap()
            .extend(selectors.as_object().unwrap().clone());
        let (reply, failed) = mcp.call("start_session", arguments).await;
        assert!(!failed, "{reply}");
        let id = serde_json::from_str::<Value>(&reply).unwrap()["id"]
            .as_str()
            .unwrap()
            .to_string();
        let record: Value = serde_json::from_slice(
            &std::fs::read(state.join("sessions").join(format!("{id}.json"))).unwrap(),
        )
        .unwrap();
        assert_eq!(record["agent"], "work");
        let log = state.join("sessions").join(format!("{id}.jsonl"));
        let delivered = tokio::time::timeout(Duration::from_secs(5), async {
            loop {
                if std::fs::read_to_string(&log)
                    .is_ok_and(|log| log.contains("session/request_permission"))
                {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await;
        assert!(
            delivered.is_ok(),
            "profile prompt not delivered for {selectors}: log={:?}, error={:?}",
            std::fs::read_to_string(&log),
            std::fs::read_to_string(log.with_extension("err"))
        );
        let (reply, failed) = mcp.call("stop_session", json!({"id":id})).await;
        assert!(!failed, "{reply}");
        retained = Some(id);
    }
    {
        let stream = tokio::net::UnixStream::connect(state.join(local::SOCKET_FILE))
            .await
            .unwrap();
        let (read, write) = adroit_link::byte_stream(stream);
        let connection = adroit_link::connect(
            read,
            write,
            &adroit_link::Identity::generate(),
            local::server_in(&state).unwrap(),
        )
        .await
        .unwrap();
        let mut kept = connection.open("sessions").unwrap();
        kept.send(
            serde_json::to_vec(&json!({"op":"kept","agent":"work","cwd":dir.path()})).unwrap(),
        )
        .await
        .unwrap();
        let kept: Value = serde_json::from_slice(&kept.recv().await.unwrap().unwrap()).unwrap();
        assert_eq!(kept["sessions"][0]["id"], "kept-shared", "{kept}");
        let revision = kept["sessions"][0]["profile_revision"].as_str().unwrap();
        let mut first = connection.open("sessions").unwrap();
        first.send(serde_json::to_vec(&json!({"op":"start","agent":"work","cwd":dir.path(),"resume":"kept-shared","profile_revision":revision})).unwrap()).await.unwrap();
        let first: Value = serde_json::from_slice(&first.recv().await.unwrap().unwrap()).unwrap();
        assert_eq!(first["op"], "started", "{first}");
        let first_id = first["session"]["id"].as_str().unwrap();
        std::fs::write(&settings,format!("default_profile = \"work\"\n[[agents]]\nid = \"private\"\nkind = \"acp\"\ncommand = [\"must-not-launch-the-callers-account\"]\n[[agents]]\nid = \"work\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, \"changed-account\"]\n",agent.display().to_string())).unwrap();
        let mut start = connection.open("sessions").unwrap();
        start.send(serde_json::to_vec(&json!({"op":"start","agent":"work","cwd":dir.path(),"resume":"kept-shared","profile_revision":revision})).unwrap()).await.unwrap();
        let reply: adroit_protocol::sessions::SessionsReply =
            serde_json::from_slice(&start.recv().await.unwrap().unwrap()).unwrap();
        if let adroit_protocol::sessions::SessionsReply::Started { session } = &reply {
            let (stopped, failed) = mcp.call("stop_session", json!({"id":session.id})).await;
            assert!(!failed, "{stopped}");
        }
        assert!(
            matches!(
                reply,
                adroit_protocol::sessions::SessionsReply::Refused { .. }
            ),
            "a kept selection was reopened through another configured account: {reply:?}"
        );
        for request in [
            json!({"op":"options","agent":"work","cwd":dir.path(),"resume":"kept-shared","profile_revision":revision}),
            json!({"op":"options","agent":"work","cwd":dir.path(),"resume":"kept-shared"}),
            json!({"op":"start","agent":"work","cwd":dir.path(),"resume":"kept-shared"}),
        ] {
            let mut asking = connection.open("sessions").unwrap();
            asking
                .send(serde_json::to_vec(&request).unwrap())
                .await
                .unwrap();
            let reply: Value =
                serde_json::from_slice(&asking.recv().await.unwrap().unwrap()).unwrap();
            assert_eq!(reply["op"], "refused", "{reply}");
            assert!(
                reply["reason"].as_str().unwrap().contains("profile"),
                "{reply}"
            );
        }
        let mut second_kept = connection.open("sessions").unwrap();
        second_kept
            .send(
                serde_json::to_vec(&json!({"op":"kept","agent":"work","cwd":dir.path()})).unwrap(),
            )
            .await
            .unwrap();
        let second_kept: Value =
            serde_json::from_slice(&second_kept.recv().await.unwrap().unwrap()).unwrap();
        let mut second_start = connection.open("sessions").unwrap();
        second_start.send(serde_json::to_vec(&json!({"op":"start","agent":"work","cwd":dir.path(),"resume":"kept-shared","profile_revision":second_kept["sessions"][0]["profile_revision"]})).unwrap()).await.unwrap();
        let second_start: Value =
            serde_json::from_slice(&second_start.recv().await.unwrap().unwrap()).unwrap();
        let (stopped, failed) = mcp.call("stop_session", json!({"id":first_id})).await;
        assert!(!failed, "{stopped}");
        if second_start["op"] == "started" && second_start["session"]["id"] != first_id {
            let _ = mcp
                .call("stop_session", json!({"id":second_start["session"]["id"]}))
                .await;
        }
        assert_eq!(
            second_start["op"], "refused",
            "a freshly selected account reused another account's live writer: {second_start}"
        );
        let first_record =
            std::fs::read(state.join("sessions").join(format!("{first_id}.json"))).unwrap();
        std::fs::remove_file(state.join("sessions").join(format!("{first_id}.json"))).unwrap();
        let mut after_sweep = connection.open("sessions").unwrap();
        after_sweep.send(serde_json::to_vec(&json!({"op":"start","agent":"work","cwd":dir.path(),"resume":"kept-shared","profile_revision":second_kept["sessions"][0]["profile_revision"]})).unwrap()).await.unwrap();
        let after_sweep: Value =
            serde_json::from_slice(&after_sweep.recv().await.unwrap().unwrap()).unwrap();
        assert_eq!(after_sweep["op"], "started", "{after_sweep}");
        let (stopped, failed) = mcp
            .call("stop_session", json!({"id":after_sweep["session"]["id"]}))
            .await;
        assert!(!failed, "{stopped}");
        assert_ne!(
            after_sweep["session"]["code"], first["session"]["code"],
            "a different account inherited the swept conversation's identity"
        );
        std::fs::write(
            state.join("sessions").join(format!("{first_id}.json")),
            first_record,
        )
        .unwrap();
        let mut resume_first = connection.open("sessions").unwrap();
        resume_first
            .send(serde_json::to_vec(&json!({"op":"resume","id":first_id})).unwrap())
            .await
            .unwrap();
        let resume_first: Value =
            serde_json::from_slice(&resume_first.recv().await.unwrap().unwrap()).unwrap();
        assert_eq!(resume_first["op"], "started", "{resume_first}");
        let mut resume_second = connection.open("sessions").unwrap();
        resume_second
            .send(
                serde_json::to_vec(&json!({"op":"resume","id":after_sweep["session"]["id"]}))
                    .unwrap(),
            )
            .await
            .unwrap();
        let resume_second: Value =
            serde_json::from_slice(&resume_second.recv().await.unwrap().unwrap()).unwrap();
        let (stopped, failed) = mcp
            .call("stop_session", json!({"id":resume_first["session"]["id"]}))
            .await;
        assert!(!failed, "{stopped}");
        if resume_second["op"] == "started"
            && resume_second["session"]["id"] != resume_first["session"]["id"]
        {
            let _ = mcp
                .call("stop_session", json!({"id":resume_second["session"]["id"]}))
                .await;
        }
        assert_eq!(
            resume_second["op"], "refused",
            "a saved Adroit resume reused another account's writer: {resume_second}"
        );
    }
    std::fs::write(&settings,format!("default_profile = \"personal\"\n[[agents]]\nid = \"private\"\nkind = \"acp\"\ncommand = [\"must-not-launch-the-callers-account\"]\n[[agents]]\nid = \"personal\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, \"idle-query\"]\n",agent.display().to_string())).unwrap();
    let (reply, failed) = mcp
        .call("models", json!({"profile":"personal","cwd":dir.path()}))
        .await;
    assert!(!failed, "{reply}");
    assert_eq!(
        serde_json::from_str::<Value>(&reply).unwrap()["profiles"][0]["id"],
        "personal"
    );
    let (reply, failed) = mcp
        .call(
            "start_session",
            json!({"profile":"work","prompt":"Removed profiles must not start"}),
        )
        .await;
    assert!(failed, "{reply}");
    let (reply, failed) = mcp
        .call(
            "start_session",
            json!({"prompt":"Use the updated machine account"}),
        )
        .await;
    assert!(!failed, "{reply}");
    let id = serde_json::from_str::<Value>(&reply).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let record: Value = serde_json::from_slice(
        &std::fs::read(state.join("sessions").join(format!("{id}.json"))).unwrap(),
    )
    .unwrap();
    std::fs::remove_file(&settings).unwrap();
    let (reply, failed) = mcp.call("stop_session", json!({"id":id})).await;
    assert!(!failed, "{reply}");
    assert_eq!(record["agent"], "personal");
    let (reply, failed) = mcp.call("models", json!({"cwd":dir.path()})).await;
    assert!(failed, "{reply}");

    let stream = tokio::net::UnixStream::connect(state.join(local::SOCKET_FILE))
        .await
        .unwrap();
    let (read, write) = adroit_link::byte_stream(stream);
    let connection = adroit_link::connect(
        read,
        write,
        &adroit_link::Identity::generate(),
        local::server_in(&state).unwrap(),
    )
    .await
    .unwrap();
    let mut resume = connection.open("sessions").unwrap();
    resume
        .send(
            serde_json::to_vec(&adroit_protocol::sessions::SessionsRequest::Resume {
                id: retained.unwrap(),
                config_options: Vec::new(),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let reply: adroit_protocol::sessions::SessionsReply =
        serde_json::from_slice(&resume.recv().await.unwrap().unwrap()).unwrap();
    if let adroit_protocol::sessions::SessionsReply::Started { session } = &reply {
        let (stopped, failed) = mcp.call("stop_session", json!({"id":session.id})).await;
        assert!(!failed, "{stopped}");
        assert_eq!(session.agent, "work");
    } else {
        panic!(
            "the retained account could not resume without its old configured profile: {reply:?}"
        );
    }
    caller_socket.abort();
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
            "[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, \"words=18\", \"idle-query\"]\n",
            agent.display().to_string()
        ),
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

#[tokio::test]
async fn an_agent_done_with_its_work_sleeps_after_its_turn_and_wakes_when_sent_something() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let agent = Path::new(env!("CARGO_MANIFEST_DIR")).join("../session-host/tests/fake-agent.pl");
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        format!(
            "keep_awake = false\n[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}, \"checkpoint\", \"idle\", \"idle-query\", \"states\", \"until-cancelled\"]\n[sessions]\nidle_seconds = 0\n",
            agent.display().to_string()
        ),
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
        || state.join(local::SOCKET_FILE).exists(),
        "the server listening",
    )
    .await;
    let stream = tokio::net::UnixStream::connect(state.join(local::SOCKET_FILE))
        .await
        .unwrap();
    let (read, write) = adroit_link::byte_stream(stream);
    let connection = adroit_link::connect(
        read,
        write,
        &adroit_link::Identity::generate(),
        local::server_in(&state).unwrap(),
    )
    .await
    .unwrap();
    let ask = async |request: adroit_protocol::sessions::SessionsRequest| {
        let mut stream = connection.open("sessions").unwrap();
        stream
            .send(serde_json::to_vec(&request).unwrap())
            .await
            .unwrap();
        serde_json::from_slice::<Value>(&stream.recv().await.unwrap().unwrap()).unwrap()
    };
    let started = ask(adroit_protocol::sessions::SessionsRequest::Start {
        options_cwd: None,
        profile_revision: None,
        config_options: Vec::new(),
        cwd: dir.path().display().to_string(),
        agent: "fake".into(),
        resume: None,
        worktree: None,
        from: None,
    })
    .await;
    let id = started["session"]["id"].as_str().unwrap().to_string();
    let state_of = async || {
        ask(adroit_protocol::sessions::SessionsRequest::List).await["sessions"][0]["state"].clone()
    };
    let reaches = async |wanted: &str| {
        for _ in 0..250 {
            if state_of().await == wanted {
                return;
            }
            tokio::time::sleep(Duration::from_millis(40)).await;
        }
        panic!("the session is {} and never {wanted}", state_of().await);
    };
    let conversation = connection.open(format!("session/{id}")).unwrap();
    let say = async |acp: Value| {
        let mut line = serde_json::to_vec(&json!({"op":"acp","acp":acp})).unwrap();
        line.push(b'\n');
        conversation.send(line).await.unwrap();
    };
    let prompt = |id: u64| json!({"jsonrpc":"2.0","id":id,"method":"session/prompt","params":{"sessionId":"fake-1"}});
    let end_turn =
        || json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"fake-1"}});
    say(prompt(1)).await;
    reaches("working").await;
    let record: Value = serde_json::from_slice(
        &std::fs::read(state.join("sessions").join(format!("{id}.json"))).unwrap(),
    )
    .unwrap();
    let mut mcp = Mcp::run(&state, record["mcp_secret"].as_str().unwrap());

    let (reply, failed) = mcp.call("wait_for_user", json!({})).await;
    assert!(!failed, "{reply}");
    assert_eq!(state_of().await, "working");

    let (reply, failed) = mcp.call("wait_for_user", json!({"waiting":false})).await;
    assert!(!failed, "{reply}");
    assert!(reply.to_string().contains("false"), "{reply}");

    let (reply, failed) = mcp.call("sleep_session", json!({})).await;

    assert!(!failed, "{reply}");
    assert_eq!(state_of().await, "working");
    say(end_turn()).await;
    reaches("sleeping").await;
    say(prompt(2)).await;
    reaches("working").await;
    let stopped = ask(adroit_protocol::sessions::SessionsRequest::Stop { id: id.clone() }).await;
    assert!(stopped.to_string().contains(&id), "{stopped}");
}
