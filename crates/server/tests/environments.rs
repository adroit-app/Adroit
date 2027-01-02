//! The environments of one machine, as a client of its server reaches them.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use adroit_chat::Agent;
use adroit_link::{Connection, Error, Identity, Stream, byte_stream, connect, local};
use adroit_protocol::environments::{Environment, EnvironmentsReply, EnvironmentsRequest};
use adroit_protocol::metrics::{Measured, MetricsReply, MetricsRequest, Window};
use adroit_protocol::sessions::{Session, SessionsReply, SessionsRequest};
use adroit_server::environments::{Opening, Store, Variables, sessions_in, state_in};
use adroit_server::serve::{Config, serve};
use serde::Serialize;
use serde::de::DeserializeOwned;
use tokio::net::UnixStream;

struct Set(Vec<(String, String)>);

impl Variables for Set {
    fn read(&self) -> Result<Vec<(String, String)>, String> {
        Ok(self.0.clone())
    }
}

/// A list of environments kept in memory, each opened with the same agents.
#[derive(Default)]
struct Listed {
    others: Mutex<Vec<Environment>>,
    /// The ids of those whose settings do not read.
    unreadable: Vec<String>,
    /// The ids of those that set up no profile.
    unprofiled: Vec<String>,
}

fn environment(id: &str, name: &str) -> Environment {
    Environment {
        id: id.into(),
        name: name.into(),
        problem: None,
    }
}

impl Store for Listed {
    fn list(&self) -> Result<Vec<Environment>, String> {
        let mut listed = vec![environment("default", "Default")];
        listed.extend(self.others.lock().unwrap().iter().cloned());
        Ok(listed)
    }

    fn open(&self, id: &str, _state: &Path) -> Result<Opening, String> {
        if self.unreadable.iter().any(|one| one == id) {
            return Err("line 3 does not read".into());
        }
        Ok(Opening {
            profile_settings: None,
            profile_source: None,
            default_profile: None,
            requests: None,
            scratch: None,
            host: fake_host(),
            agents: if self.unprofiled.iter().any(|one| one == id) {
                Default::default()
            } else {
                agents()
            },
            max_entry: 4096,
            sessions_kept: Duration::from_secs(60 * 60),
            extensions: Vec::new(),
            keep_settings: None,
            keep_extensions: None,
            places: None,
            variables: Some(Arc::new(Set(vec![("ACCOUNT".into(), id.into())]))),
        })
    }

    fn add(&self, id: &str, name: Option<&str>) -> Result<(), String> {
        let added = environment(id, name.unwrap_or(id));
        self.others.lock().unwrap().push(added);
        Ok(())
    }

    fn rename(&self, id: &str, name: &str) -> Result<(), String> {
        let mut others = self.others.lock().unwrap();
        let one = others.iter_mut().find(|one| one.id == id).ok_or("none")?;
        one.name = name.into();
        Ok(())
    }

    fn delete(&self, id: &str) -> Result<(), String> {
        self.others.lock().unwrap().retain(|one| one.id != id);
        Ok(())
    }
}

fn fake_host() -> Vec<String> {
    let script: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "sessions",
        "tests",
        "fake-host.pl",
    ]
    .iter()
    .collect();
    vec!["perl".into(), script.display().to_string()]
}

fn agents() -> std::collections::BTreeMap<String, Agent> {
    let agent = Agent {
        id: "claude".into(),
        ..Agent::by_itself("claude").unwrap()
    };
    [(agent.id.clone(), agent)].into()
}

async fn start(dir: &Path, listed: Listed) -> (PathBuf, Connection) {
    let state = dir.join("state");
    tokio::spawn(serve(Config {
        default: Opening {
            variables: None,
            default_profile: None,
            profile_source: None,
            profile_settings: None,
            host: fake_host(),
            agents: agents(),
            max_entry: 4096,
            sessions_kept: Duration::from_secs(60 * 60),
            extensions: Vec::new(),
            keep_settings: None,
            keep_extensions: None,
            places: None,
            requests: None,
            scratch: None,
        },
        environments: Some(Arc::new(listed)),
        state: state.clone(),
        terminal_host: vec![],
        link: Default::default(),
        tcp: None,
        announce: None,
        web: None,
        sites: None,
        tailscale: Vec::new(),
        page: None,
        service: false,
        installed: None,
    }));
    let connection = link(&state, local::SOCKET_FILE, &Identity::generate())
        .await
        .unwrap();
    (state, connection)
}

async fn link(state: &Path, socket: &str, identity: &Identity) -> Result<Connection, Error> {
    let socket = state.join(socket);
    for _ in 0..250 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let (read, write) = byte_stream(UnixStream::connect(&socket).await.unwrap());
    connect(read, write, identity, local::server_in(state).unwrap()).await
}

async fn recv(stream: &mut Stream) -> Result<Option<Vec<u8>>, Error> {
    tokio::time::timeout(Duration::from_secs(5), stream.recv())
        .await
        .expect("an answer in time")
}

async fn ask<Reply: DeserializeOwned>(
    connection: &Connection,
    stream: &str,
    request: impl Serialize,
) -> Result<Reply, Error> {
    let mut stream = connection.open(stream).unwrap();
    stream
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let reply = recv(&mut stream).await?.expect("an answer");
    Ok(serde_json::from_slice(&reply).unwrap())
}

async fn change(connection: &Connection, request: EnvironmentsRequest) -> EnvironmentsReply {
    ask(connection, "environments", request).await.unwrap()
}

async fn add(connection: &Connection, id: &str) -> EnvironmentsReply {
    let request = EnvironmentsRequest::Add {
        id: id.into(),
        name: None,
    };
    change(connection, request).await
}

async fn launch(
    connection: &Connection,
    stream: &str,
    cwd: &Path,
    resume: Option<&str>,
) -> SessionsReply {
    let request = SessionsRequest::Start {
        options_cwd: None,
        profile_revision: None,
        config_options: Vec::new(),
        cwd: cwd.display().to_string(),
        agent: "claude".into(),
        resume: resume.map(Into::into),
        worktree: None,
        from: None,
    };
    ask(connection, stream, request).await.unwrap()
}

async fn started(connection: &Connection, stream: &str, cwd: &Path) -> Session {
    match launch(connection, stream, cwd, None).await {
        SessionsReply::Started { session } => session,
        other => panic!("expected started, got {other:?}"),
    }
}

async fn sessions(connection: &Connection, stream: &str) -> Vec<String> {
    match ask(connection, stream, SessionsRequest::List)
        .await
        .unwrap()
    {
        SessionsReply::Sessions { sessions, .. } => {
            sessions.into_iter().map(|one| one.id).collect()
        }
        other => panic!("expected the sessions, got {other:?}"),
    }
}

fn environments(reply: EnvironmentsReply) -> Vec<Environment> {
    match reply {
        EnvironmentsReply::Environments { environments } => environments,
        other => panic!("expected the environments, got {other:?}"),
    }
}

fn refusal(reply: EnvironmentsReply) -> String {
    match reply {
        EnvironmentsReply::Refused { reason } => reason,
        other => panic!("expected a refusal, got {other:?}"),
    }
}

#[tokio::test]
async fn a_session_is_listed_only_in_the_environment_it_started_in() {
    let dir = tempfile::tempdir().unwrap();
    let (_, connection) = start(dir.path(), Listed::default()).await;
    add(&connection, "work").await;

    let home = started(&connection, "sessions", dir.path()).await;
    let work = started(&connection, "@work/sessions", dir.path()).await;

    assert_eq!(sessions(&connection, "sessions").await, [home.id.as_str()]);
    assert_eq!(
        sessions(&connection, "@default/sessions").await,
        [home.id.as_str()]
    );
    assert_eq!(
        sessions(&connection, "@work/sessions").await,
        [work.id.as_str()]
    );
    let mut across = connection.open(format!("session/{}", work.id)).unwrap();
    let _ = across.send(b"{\"op\":\"status\"}\n".to_vec()).await;
    assert!(matches!(recv(&mut across).await, Err(Error::Reset(_))));
}

#[tokio::test]
async fn a_worktree_another_environment_works_in_is_not_deleted() {
    let dir = tempfile::tempdir().unwrap();
    let (_, connection) = start(dir.path(), Listed::default()).await;
    add(&connection, "work").await;
    let worktree = dir.path().join("fix");
    std::fs::create_dir(&worktree).unwrap();
    started(&connection, "@work/sessions", &worktree).await;

    let path = worktree.display().to_string();
    let reply = ask(
        &connection,
        "sessions",
        SessionsRequest::DeleteWorktree { path },
    )
    .await
    .unwrap();

    let SessionsReply::Refused { reason } = reply else {
        panic!("expected a refusal, got {reply:?}");
    };
    assert!(reason.contains("a session still runs"), "{reason}");
}

#[tokio::test]
async fn a_worktree_is_kept_for_what_an_unreadable_environment_left_running_in_it() {
    let dir = tempfile::tempdir().unwrap();
    let listed = Listed {
        others: Mutex::new(vec![environment("work", "Work")]),
        unreadable: vec!["work".into()],
        ..Listed::default()
    };
    let worktree = dir.path().join("fix").display().to_string();
    let _running = left_running(&sessions_in(&dir.path().join("state"), "work"), &worktree);
    let (_, connection) = start(dir.path(), listed).await;

    let request = SessionsRequest::DeleteWorktree { path: worktree };
    let reply = ask(&connection, "sessions", request).await.unwrap();

    let SessionsReply::Refused { reason } = reply else {
        panic!("expected a refusal, got {reply:?}");
    };
    assert!(reason.contains("a session still runs"), "{reason}");
}

#[tokio::test]
async fn a_machine_that_lists_no_other_holds_the_default_environment_alone() {
    let dir = tempfile::tempdir().unwrap();
    let (_, connection) = start(dir.path(), Listed::default()).await;

    assert_eq!(
        environments(change(&connection, EnvironmentsRequest::List).await),
        [environment("default", "Default")]
    );
    let unknown = ask::<SessionsReply>(&connection, "@work/sessions", SessionsRequest::List).await;
    assert!(matches!(unknown, Err(Error::Reset(_))), "{unknown:?}");
}

#[tokio::test]
async fn an_environment_is_added_and_renamed_for_everyone_watching() {
    let dir = tempfile::tempdir().unwrap();
    let (_, connection) = start(dir.path(), Listed::default()).await;
    let mut watching = connection.open("environments").unwrap();
    watching
        .send(serde_json::to_vec(&EnvironmentsRequest::Watch).unwrap())
        .await
        .unwrap();
    let mut seen = Vec::new();
    let mut next = async || {
        let reply = recv(&mut watching).await.unwrap().unwrap();
        environments(serde_json::from_slice(&reply).unwrap())
    };
    seen.push(next().await);

    add(&connection, "work").await;
    seen.push(next().await);
    let renamed = EnvironmentsRequest::Rename {
        id: "work".into(),
        name: " Office ".into(),
    };
    change(&connection, renamed).await;
    seen.push(next().await);

    let default = environment("default", "Default");
    assert_eq!(
        seen,
        [
            vec![default.clone()],
            vec![default.clone(), environment("work", "work")],
            vec![default, environment("work", "Office")],
        ]
    );
}

#[tokio::test]
async fn an_id_taken_or_misspelt_and_a_blank_name_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let (_, connection) = start(dir.path(), Listed::default()).await;
    add(&connection, "work").await;

    for id in ["work", "default", "Work", "", "../out"] {
        refusal(add(&connection, id).await);
    }
    let blank = EnvironmentsRequest::Rename {
        id: "work".into(),
        name: " ".into(),
    };
    refusal(change(&connection, blank).await);

    assert_eq!(
        environments(change(&connection, EnvironmentsRequest::List).await).len(),
        2
    );
}

#[tokio::test]
async fn an_environment_is_deleted_with_what_it_kept_once_nothing_runs_in_it() {
    let dir = tempfile::tempdir().unwrap();
    let (state, connection) = start(dir.path(), Listed::default()).await;
    add(&connection, "work").await;
    let home = started(&connection, "sessions", dir.path()).await;
    let work = started(&connection, "@work/sessions", dir.path()).await;
    let delete = |id: &str| EnvironmentsRequest::Delete { id: id.into() };

    refusal(change(&connection, delete("default")).await);
    refusal(change(&connection, delete("work")).await);
    assert_eq!(
        sessions(&connection, "@work/sessions").await,
        [work.id.as_str()]
    );

    let stop = SessionsRequest::Stop { id: work.id };
    let _: SessionsReply = ask(&connection, "@work/sessions", stop).await.unwrap();
    let mut watching = connection.open("@work/sessions").unwrap();
    watching
        .send(serde_json::to_vec(&SessionsRequest::Watch { viewer: None }).unwrap())
        .await
        .unwrap();
    recv(&mut watching).await.unwrap();
    let left = environments(change(&connection, delete("work")).await);

    assert_eq!(left, [environment("default", "Default")]);
    assert!(!state_in(&state, "work").exists());
    assert!(
        matches!(recv(&mut watching).await, Err(_) | Ok(None)),
        "what watched it is told it is gone"
    );
    assert_eq!(sessions(&connection, "sessions").await, [home.id.as_str()]);
}

/// A session recorded in `kept` as at work in `cwd`, running until dropped.
fn left_running(kept: &Path, cwd: &str) -> tokio::net::UnixListener {
    std::fs::create_dir_all(kept).unwrap();
    let record = serde_json::json!({
        "id": "left", "cwd": cwd, "agent": "claude", "command": [],
        "host": "perl", "started": 1,
    });
    std::fs::write(kept.join("left.json"), record.to_string()).unwrap();
    tokio::net::UnixListener::bind(kept.join("left.sock")).unwrap()
}

#[tokio::test]
async fn one_whose_settings_do_not_read_is_deleted_once_nothing_runs_in_it() {
    let dir = tempfile::tempdir().unwrap();
    let listed = Listed {
        others: Mutex::new(vec![
            environment("work", "Work"),
            environment("never", "Never opened"),
        ]),
        unreadable: vec!["work".into(), "never".into()],
        ..Listed::default()
    };
    let state = dir.path().join("state");
    let running = left_running(&sessions_in(&state, "work"), "/");
    let (_, connection) = start(dir.path(), listed).await;
    let delete = |id: &str| EnvironmentsRequest::Delete { id: id.into() };

    let refused = refusal(change(&connection, delete("work")).await);
    drop(running);
    environments(change(&connection, delete("work")).await);
    let left = environments(change(&connection, delete("never")).await);

    assert!(refused.contains("session"), "{refused}");
    assert_eq!(left, [environment("default", "Default")]);
    assert!(!state_in(&state, "work").exists());
}

#[tokio::test]
async fn one_whose_settings_do_not_read_says_why_while_the_others_work() {
    let dir = tempfile::tempdir().unwrap();
    let listed = Listed {
        others: Mutex::new(vec![
            environment("work", "Work"),
            environment("play", "Play"),
        ]),
        unreadable: vec!["work".into()],
        ..Listed::default()
    };
    let (_, connection) = start(dir.path(), listed).await;

    let listed = environments(change(&connection, EnvironmentsRequest::List).await);

    assert_eq!(listed[1].problem.as_deref(), Some("line 3 does not read"));
    assert_eq!(listed[2].problem, None);
    started(&connection, "@play/sessions", dir.path()).await;
    let refused = ask::<SessionsReply>(&connection, "@work/sessions", SessionsRequest::List).await;
    assert!(
        matches!(&refused, Err(Error::Reset(why)) if why.contains("line 3 does not read")),
        "{refused:?}"
    );
}

#[tokio::test]
async fn a_record_one_environment_has_open_is_refused_in_another_by_its_name() {
    let dir = tempfile::tempdir().unwrap();
    let (_, connection) = start(dir.path(), Listed::default()).await;
    add(&connection, "work").await;
    let first = launch(&connection, "@work/sessions", dir.path(), Some("kept-1")).await;
    assert!(matches!(first, SessionsReply::Started { .. }), "{first:?}");
    let rename = EnvironmentsRequest::Rename {
        id: "work".into(),
        name: "Office".into(),
    };
    change(&connection, rename).await;

    let again = launch(&connection, "sessions", dir.path(), Some("kept-1")).await;

    assert!(
        matches!(&again, SessionsReply::Refused { reason } if reason.contains("Office")),
        "{again:?}"
    );
}

#[tokio::test]
async fn an_agent_s_tools_reach_only_its_own_environment() {
    let dir = tempfile::tempdir().unwrap();
    let (state, connection) = start(dir.path(), Listed::default()).await;
    add(&connection, "work").await;
    let home = started(&connection, "sessions", dir.path()).await;
    let work = started(&connection, "@work/sessions", dir.path()).await;
    let identity = Identity::generate();
    let record =
        adroit_server::environments::sessions_in(&state, "work").join(format!("{}.json", work.id));
    let mut kept: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&record).unwrap()).unwrap();
    kept["mcp_secret"] = identity
        .secret()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>()
        .into();
    std::fs::write(&record, kept.to_string()).unwrap();

    let agent = link(&state, "agent.sock", &identity).await.unwrap();
    let call = |name: &str, arguments: serde_json::Value| {
        serde_json::json!({"jsonrpc":"2.0", "id":1, "method":"tools/call",
            "params":{"name":name, "arguments":arguments}})
    };
    let listed: serde_json::Value = ask(&agent, "mcp", call("sessions", serde_json::json!({})))
        .await
        .unwrap();
    let across: serde_json::Value = ask(
        &agent,
        "mcp",
        call("read_session", serde_json::json!({"session": home.code})),
    )
    .await
    .unwrap();

    let listed = listed["result"]["content"][0]["text"].as_str().unwrap();
    assert!(listed.contains(work.code.as_deref().unwrap()), "{listed}");
    assert!(!listed.contains(home.code.as_deref().unwrap()), "{listed}");
    assert_eq!(across["result"]["isError"], true, "{across}");
    for stream in ["environments", "sessions", "@default/mcp", "@work/sessions"] {
        let opened = ask::<serde_json::Value>(&agent, stream, serde_json::json!({})).await;
        assert!(matches!(opened, Err(Error::Reset(_))), "{stream}");
    }
}

async fn moved(connection: &Connection, from: &str, to: &str, path: &Path) -> EnvironmentsReply {
    let request = EnvironmentsRequest::MoveWorkspace {
        from: from.into(),
        to: to.into(),
        path: path.display().to_string(),
    };
    change(connection, request).await
}

#[tokio::test]
async fn a_moved_workspace_s_sessions_are_listed_only_in_the_environment_it_went_to() {
    let dir = tempfile::tempdir().unwrap();
    let (state, connection) = start(dir.path(), Listed::default()).await;
    add(&connection, "work").await;
    let app = dir.path().join("app");
    std::fs::create_dir(&app).unwrap();
    let home = started(&connection, "sessions", &app).await;
    let elsewhere = started(&connection, "sessions", dir.path()).await;

    let reply = moved(&connection, "default", "work", &app).await;

    let EnvironmentsReply::Moved { sessions: carried } = reply else {
        panic!("expected the move, got {reply:?}");
    };
    assert_eq!(carried.len(), 1);
    assert_eq!(carried[0].id, home.id);
    assert_eq!(carried[0].code, home.code);
    assert_eq!(
        sessions(&connection, "sessions").await,
        [elsewhere.id.as_str()]
    );
    assert_eq!(
        sessions(&connection, "@work/sessions").await,
        [home.id.as_str()]
    );
    let told = sessions_in(&state, "work").join(format!("{}.sock.account", home.id));
    assert_eq!(std::fs::read_to_string(told).unwrap(), "work");
}

#[tokio::test]
async fn a_move_to_an_environment_without_the_session_s_profile_is_refused_and_moves_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let listed = Listed {
        unprofiled: vec!["work".into()],
        ..Listed::default()
    };
    let (_, connection) = start(dir.path(), listed).await;
    add(&connection, "work").await;
    let home = started(&connection, "sessions", dir.path()).await;

    let reason = refusal(moved(&connection, "default", "work", dir.path()).await);

    assert!(reason.contains("no profile claude"), "{reason}");
    assert_eq!(sessions(&connection, "sessions").await, [home.id.as_str()]);
    assert!(sessions(&connection, "@work/sessions").await.is_empty());
}

#[tokio::test]
async fn a_session_s_own_connection_cannot_move_a_workspace() {
    let dir = tempfile::tempdir().unwrap();
    let (state, connection) = start(dir.path(), Listed::default()).await;
    add(&connection, "work").await;
    let home = started(&connection, "sessions", dir.path()).await;
    let identity = Identity::generate();
    let record = sessions_in(&state, "default").join(format!("{}.json", home.id));
    let mut kept: serde_json::Value =
        serde_json::from_slice(&std::fs::read(&record).unwrap()).unwrap();
    kept["mcp_secret"] = identity
        .secret()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<String>()
        .into();
    std::fs::write(&record, kept.to_string()).unwrap();
    let agent = link(&state, "agent.sock", &identity).await.unwrap();

    let asked = ask::<EnvironmentsReply>(
        &agent,
        "environments",
        EnvironmentsRequest::MoveWorkspace {
            from: "default".into(),
            to: "work".into(),
            path: dir.path().display().to_string(),
        },
    )
    .await;

    assert!(matches!(asked, Err(Error::Reset(_))), "{asked:?}");
    assert_eq!(sessions(&connection, "sessions").await, [home.id.as_str()]);
}

#[tokio::test]
async fn what_a_window_measured_is_kept_for_the_whole_machine() {
    let dir = tempfile::tempdir().unwrap();
    let (_, connection) = start(dir.path(), Listed::default()).await;
    let measured = Measured {
        what: "tab.next".into(),
        busy: false,
        shown: vec![9, 12],
        work: vec![4, 5],
    };
    let added: MetricsReply = ask(
        &connection,
        "metrics",
        MetricsRequest::Add {
            version: "1.2.0".into(),
            window: Window::Browser,
            measured: vec![measured],
        },
    )
    .await
    .unwrap();
    assert_eq!(added, MetricsReply::Added);

    let kept: MetricsReply = ask(&connection, "metrics", MetricsRequest::Read { days: 1 })
        .await
        .unwrap();
    let MetricsReply::Kept { reactions } = kept else {
        panic!("{kept:?}");
    };
    let [one] = &reactions[..] else {
        panic!("{reactions:?}");
    };
    assert_eq!((one.what.as_str(), one.shown.count()), ("tab.next", 2));
    assert_eq!(one.version, "1.2.0");
}
