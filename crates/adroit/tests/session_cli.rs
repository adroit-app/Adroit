//! The `session` commands, run as a program of the user's runs them against
//! a running server.

mod common;

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output};
use std::time::Duration;

use serde_json::Value;

struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn session(state: &Path, args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_adroit"))
        .arg("session")
        .args(&args[..1])
        .args(["--state", state.to_str().unwrap()])
        .args(&args[1..])
        .output()
        .unwrap()
}

fn json(output: &Output) -> Value {
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

/// A server whose one agent, `fake`, asks a permission each turn.
fn serve(dir: &Path) -> (PathBuf, Running) {
    serve_with(dir, "", "")
}

/// A server whose agent `fake` takes `modes` too, with `more` in its settings.
fn serve_with(dir: &Path, modes: &str, more: &str) -> (PathBuf, Running) {
    let state = common::seeded(dir);
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    let settings = dir.join("settings.toml");
    std::fs::write(
        &settings,
        format!(
            "[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = [\"perl\", {:?}{modes}]\n{more}",
            agent.display().to_string()
        ),
    )
    .unwrap();
    let server = Running(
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
    (state, server)
}

/// Starts a session of `fake` in `dir` through the server, as a window does.
async fn start(state: &Path, dir: &Path) -> String {
    use adroit_link::{Identity, byte_stream, connect, local};
    use adroit_protocol::sessions::{SessionsReply, SessionsRequest};
    let socket = state.join(local::SOCKET_FILE);
    let mut stream = None;
    for _ in 0..500 {
        if let Ok(connected) = tokio::net::UnixStream::connect(&socket).await {
            stream = Some(connected);
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let (read, write) = byte_stream(stream.expect("the server listens"));
    let connection = connect(
        read,
        write,
        &Identity::generate(),
        local::server_in(state).unwrap(),
    )
    .await
    .unwrap();
    let mut sessions = connection.open("sessions").unwrap();
    sessions
        .send(
            serde_json::to_vec(&SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: dir.display().to_string(),
                agent: "fake".into(),
                resume: None,
                worktree: None,
                from: None,
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let reply = tokio::time::timeout(Duration::from_secs(10), sessions.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    let SessionsReply::Started { session } = serde_json::from_slice(&reply).unwrap() else {
        panic!("expected started");
    };
    session.id
}

#[tokio::test]
async fn a_program_prompts_a_session_waits_on_it_and_reads_what_it_was_asked() {
    let dir = tempfile::tempdir().unwrap();
    let (state, _server) = serve(dir.path());
    let id = start(&state, dir.path()).await;

    let listed = json(&session(&state, &["list", "--json"]));
    assert_eq!(listed[0]["id"], id.as_str());
    assert_eq!(listed[0]["agent"], "fake");
    let code = listed[0]["code"].as_str().unwrap().to_string();

    let sent = json(&session(
        &state,
        &[
            "send", &code, "--from", "lead", "--json", "--", "Fix", "the", "login",
        ],
    ));
    assert_eq!(sent["session"]["id"], id.as_str());

    let waited = json(&session(
        &state,
        &["wait", &id, "--timeout", "10", "--json"],
    ));
    assert_eq!(waited["state"], "waiting");
    assert_eq!(waited["timed_out"], false);

    let shown = json(&session(&state, &["show", &id, "--json"]));
    let prompt = shown["turns"][0]["prompt"].as_str().unwrap();
    assert!(prompt.starts_with("From lead"), "{prompt}");
    assert!(prompt.ends_with("Fix the login"), "{prompt}");

    let renamed = json(&session(&state, &["rename", &id, "fix-login", "--json"]));
    assert_eq!(renamed["name"], "fix-login");
    assert_eq!(
        json(&session(&state, &["show", "fix-login", "--json"]))["id"],
        id.as_str()
    );
}

#[tokio::test]
async fn an_ended_session_is_listed_with_the_ended_only_and_resumes() {
    let dir = tempfile::tempdir().unwrap();
    let (state, _server) = serve(dir.path());
    let id = start(&state, dir.path()).await;

    let ended = json(&session(&state, &["end", &id, "--json"]));
    assert_eq!(ended["state"], "ended");
    assert_eq!(
        json(&session(&state, &["list", "--json"])),
        Value::Array(vec![])
    );
    assert_eq!(
        json(&session(&state, &["list", "--ended", "--json"]))[0]["id"],
        id.as_str()
    );
    let refused = session(&state, &["send", &id, "--", "again"]);
    assert_eq!(refused.status.code(), Some(1));

    let resumed = json(&session(&state, &["resume", &id, "--json"]));
    assert_ne!(resumed["state"], "ended");
    let running = session(&state, &["forget", resumed["id"].as_str().unwrap()]);
    assert_eq!(running.status.code(), Some(1));

    let forgotten = json(&session(&state, &["forget", &id, "--json"]));
    assert_eq!(forgotten["forgotten"], id.as_str());
    let listed = json(&session(&state, &["list", "--ended", "--json"]));
    assert!(
        listed
            .as_array()
            .unwrap()
            .iter()
            .all(|one| one["id"] != id.as_str()),
        "{listed}"
    );
}

#[tokio::test]
async fn a_sleeping_session_is_forgotten_without_being_ended_first() {
    let dir = tempfile::tempdir().unwrap();
    let (state, _server) = serve_with(
        dir.path(),
        ", \"checkpoint\", \"idle\"",
        "[sessions]\nidle_seconds = 1\n",
    );
    let id = start(&state, dir.path()).await;
    let marker = state.join("sessions").join(format!("{id}.sleeping.json"));
    for _ in 0..500 {
        if marker.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(marker.exists(), "the idle session sleeps");

    let forgotten = json(&session(&state, &["forget", &id, "--json"]));

    assert_eq!(forgotten["forgotten"], id.as_str());
    for listed in [&["list", "--json"][..], &["list", "--ended", "--json"]] {
        assert_eq!(json(&session(&state, listed)), Value::Array(vec![]));
    }
    assert!(!marker.exists());
}

#[tokio::test]
async fn a_session_sleeps_when_asked_and_one_that_cannot_says_why() {
    let dir = tempfile::tempdir().unwrap();
    // It is not put to sleep unasked within the test.
    let (state, _server) = serve_with(
        dir.path(),
        ", \"checkpoint\", \"idle\"",
        "[sessions]\nidle_seconds = 0\n",
    );
    let id = start(&state, dir.path()).await;
    // The agent can sleep once its setup has settled.
    let mut asked = session(&state, &["sleep", &id, "--json"]);
    for _ in 0..100 {
        if asked.status.success() {
            break;
        }
        assert_eq!(asked.status.code(), Some(1));
        tokio::time::sleep(Duration::from_millis(50)).await;
        asked = session(&state, &["sleep", &id, "--json"]);
    }
    assert_eq!(json(&asked)["id"], id.as_str());
    let marker = state.join("sessions").join(format!("{id}.sleeping.json"));
    assert!(marker.exists());
    // Asleep, it is not among the ended.
    assert_eq!(
        json(&session(&state, &["list", "--json"]))[0]["id"],
        id.as_str()
    );

    json(&session(&state, &["end", &id, "--json"]));
    let refused = session(&state, &["sleep", &id]);
    assert_eq!(refused.status.code(), Some(1));
    assert!(!refused.stderr.is_empty());
}

#[test]
fn a_command_not_asked_properly_exits_with_2_and_one_that_fails_with_1() {
    let dir = tempfile::tempdir().unwrap();
    let wrong = session(dir.path(), &["wait"]);
    assert_eq!(wrong.status.code(), Some(2));
    let failed = session(dir.path(), &["list"]);
    assert_eq!(failed.status.code(), Some(1));
}

#[tokio::test]
async fn a_program_starts_a_named_session_with_its_first_prompt() {
    let dir = tempfile::tempdir().unwrap();
    let (state, _server) = serve(dir.path());
    let folder = dir.path().display().to_string();
    for _ in 0..500 {
        if tokio::net::UnixStream::connect(state.join(adroit_link::local::SOCKET_FILE))
            .await
            .is_ok()
        {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    let started = json(&session(
        &state,
        &[
            "start",
            "--dir",
            &folder,
            "--agent",
            "fake",
            "--name",
            "fix-login",
            "--json",
            "--",
            "Fix",
            "the",
            "login",
        ],
    ));
    assert_eq!(started["name"], "fix-login");
    assert_eq!(started["dir"], folder.as_str());
    let shown = json(&session(&state, &["show", "fix-login", "--json"]));
    assert_eq!(shown["turns"][0]["prompt"], "Fix the login");

    let refused = session(&state, &["start", "--dir", &folder, "--profile", "nothing"]);
    assert_eq!(refused.status.code(), Some(1));
}

#[tokio::test]
async fn a_program_follows_how_sessions_stand_from_where_it_left_off() {
    let dir = tempfile::tempdir().unwrap();
    let (state, _server) = serve(dir.path());
    let id = start(&state, dir.path()).await;

    let first = json(&session(&state, &["watch", "--since", "0", "--once"]));
    assert_eq!(first["missed"], false);
    assert!(
        first["events"]
            .as_array()
            .unwrap()
            .iter()
            .any(|one| one["id"] == id.as_str()),
        "{first}"
    );
    let next = first["next"].as_u64().unwrap().to_string();

    json(&session(&state, &["end", &id, "--json"]));
    // How it came to stand idle may come first: each watch takes up after
    // the last, until the end is told.
    let mut since: u64 = next.parse().unwrap();
    let mut told = Vec::new();
    while !told.iter().any(|one: &Value| one["state"] == "ended") {
        assert!(told.len() < 10, "{told:?}");
        let after = json(&session(
            &state,
            &["watch", "--since", &since.to_string(), "--once"],
        ));
        let events = after["events"].as_array().unwrap().clone();
        assert!(
            events
                .iter()
                .all(|one| one["seq"].as_u64().unwrap() > since)
        );
        since = after["next"].as_u64().unwrap();
        told.extend(events);
    }
}

#[tokio::test]
async fn a_program_answers_what_a_session_asks_and_interrupts_its_turn() {
    let dir = tempfile::tempdir().unwrap();
    let (state, _server) = serve(dir.path());
    let id = start(&state, dir.path()).await;
    json(&session(&state, &["send", &id, "--json", "--", "Go"]));
    json(&session(
        &state,
        &["wait", &id, "--timeout", "10", "--json"],
    ));

    let asked = json(&session(&state, &["show", &id, "--json"]))["question"].clone();
    assert_eq!(asked["kind"], "permission", "{asked}");
    let question = asked["id"].as_str().unwrap();
    let answered = json(&session(
        &state,
        &["answer", &id, "--question", question, "--deny", "--json"],
    ));
    assert_eq!(answered["answered"], question);
    assert_eq!(
        json(&session(&state, &["show", &id, "--json"]))["question"],
        Value::Null
    );
    let again = session(&state, &["answer", &id, "--question", question, "--deny"]);
    assert_eq!(again.status.code(), Some(4));

    json(&session(&state, &["send", &id, "--json", "--", "Again"]));
    let interrupted = json(&session(&state, &["interrupt", &id, "--json"]));
    assert_eq!(interrupted["id"], id.as_str());
}

#[tokio::test]
async fn a_program_reads_a_sessions_log_and_is_told_why_it_cannot_continue_it_natively() {
    let dir = tempfile::tempdir().unwrap();
    let (state, _server) = serve(dir.path());
    let id = start(&state, dir.path()).await;
    json(&session(&state, &["send", &id, "--json", "--", "Go"]));

    let read = session(&state, &["events", &id]);
    assert!(read.status.success());
    let entries: Vec<Value> = String::from_utf8_lossy(&read.stdout)
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    let prompt = entries
        .iter()
        .find(|one| one["acp"]["method"] == "session/prompt")
        .expect("the prompt is logged");
    let later = session(
        &state,
        &[
            "events",
            &id,
            "--from",
            &(prompt["seq"].as_u64().unwrap() + 1).to_string(),
        ],
    );
    assert!(
        !String::from_utf8_lossy(&later.stdout).contains("session/prompt"),
        "an entry before --from is printed"
    );

    // The fake agent offers no interface of its own: the machine's refusal
    // reaches the program. The handover itself is pinned in `native.rs`.
    let refused = session(&state, &["tui", &id, "--json"]);
    assert_eq!(refused.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&refused.stderr).contains("native"));
}

#[tokio::test]
async fn what_a_session_outside_version_control_changed_is_told_as_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let (state, _server) = serve(dir.path());
    let id = start(&state, dir.path()).await;
    let changes = json(&session(&state, &["changes", &id, "--json"]));
    assert_eq!(changes["vcs"], Value::Null, "{changes}");
    assert_eq!(changes["files"], Value::Array(vec![]));
}

#[tokio::test]
async fn a_prompt_sent_under_a_programs_name_tells_the_session_it_is_not_the_users() {
    let dir = tempfile::tempdir().unwrap();
    let (state, _server) = serve(dir.path());
    let as_user = start(&state, dir.path()).await;
    let as_itself = start(&state, dir.path()).await;

    json(&session(
        &state,
        &["send", &as_user, "--json", "--", "Align the docs"],
    ));
    json(&session(
        &state,
        &[
            "send",
            &as_itself,
            "--from",
            "lead",
            "--json",
            "--",
            "Align the docs",
        ],
    ));

    let prompted = |id: &str| -> Value {
        let read = session(&state, &["events", id]);
        assert!(read.status.success());
        String::from_utf8_lossy(&read.stdout)
            .lines()
            .map(|line| serde_json::from_str::<Value>(line).unwrap())
            .find(|one| one["acp"]["method"] == "session/prompt")
            .expect("the prompt is logged")["acp"]["params"]
            .clone()
    };
    assert!(prompted(&as_user)["_meta"]["adroit"]["from"].is_null());
    assert_eq!(prompted(&as_itself)["_meta"]["adroit"]["from"], "lead");
}
