//! The server as this user's clients reach it: through the socket in its
//! state folder, with no pairing.

use std::path::{Path, PathBuf};
use std::time::Duration;

use adroit_chat::Agent;
use adroit_link::{Connection, Error, Identity, byte_stream, connect, local};
use adroit_protocol::blob::{BLOB_PIECE, BlobReply, BlobRequest, Refusal};
use adroit_protocol::file::{Entry, FileReply, FileRequest};
use adroit_protocol::host::{HostReply, HostRequest};
use adroit_protocol::server::{ServerReply, ServerRequest};
use adroit_protocol::session::{AcpRevision, Lines, SessionReply, SessionRequest, line};
use adroit_protocol::sessions::{SessionsReply, SessionsRequest};
use adroit_protocol::work::{Folder, Sight, WorkChange, WorkMessage};
use adroit_server::environments::Opening;
use adroit_server::serve::{Config, serve};
use adroit_session_host::run::{Config as HostConfig, run};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt};
use tokio::net::UnixStream;

fn start_host(sessions: &Path, id: &str) {
    start_host_with_inbox(sessions, id, None);
}

fn start_host_with_inbox(sessions: &Path, id: &str, code: Option<&str>) {
    start_host_with_modes(sessions, id, code, &["idle-query"]);
}

fn start_host_with_modes(sessions: &Path, id: &str, code: Option<&str>, modes: &[&str]) {
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    std::fs::create_dir_all(sessions).unwrap();
    tokio::spawn(run(HostConfig {
        socket: sessions.join(format!("{id}.sock")),
        log: sessions.join(format!("{id}.jsonl")),
        cap: u64::MAX,
        max_entry: adroit_session_host::run::MAX_ENTRY,
        agent: adroit_chat::AgentSpec::new(adroit_chat::Agent {
            kind: adroit_chat::Kind::Acp {
                command: ["perl".to_string(), agent.display().to_string()]
                    .into_iter()
                    .chain(modes.iter().map(|mode| mode.to_string()))
                    .collect(),
            },
            ..adroit_chat::Agent::by_itself("goose").unwrap()
        }),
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
        requests: None,
        correspondence: code.map(|code| adroit_session_host::run::Correspondence {
            dir: sessions.parent().unwrap().join("delegation"),
            code: code.into(),
        }),
    }));
}

fn config(state: &Path) -> Config {
    Config {
        default: Opening {
            default_profile: None,
            variables: None,
            profile_source: None,
            profile_settings: None,
            host: vec![],
            agents: Default::default(),
            max_entry: adroit_session_host::run::MAX_ENTRY,
            sessions_kept: Duration::from_secs(30 * 24 * 60 * 60),
            extensions: Vec::new(),
            keep_settings: None,
            keep_extensions: None,
            places: None,
            requests: None,
            scratch: Some(state.join("scratch")),
        },
        environments: None,
        state: state.to_path_buf(),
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
    }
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

async fn link(state: &Path) -> Connection {
    wait_for(&state.join(local::SOCKET_FILE)).await;
    let server = local::server_in(state).unwrap();
    let stream = UnixStream::connect(state.join(local::SOCKET_FILE))
        .await
        .unwrap();
    let (read, write) = byte_stream(stream);
    connect(read, write, &Identity::generate(), server)
        .await
        .unwrap()
}

async fn recv(stream: &mut adroit_link::Stream) -> Result<Option<Vec<u8>>, Error> {
    tokio::time::timeout(Duration::from_secs(5), stream.recv())
        .await
        .expect("an answer in time")
}

#[tokio::test]
async fn a_client_of_this_user_reaches_a_running_session_with_no_pairing() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    start_host(&state.join("sessions"), "s1");
    wait_for(&state.join("sessions").join("s1.sock")).await;

    let connection = link(&state).await;
    let mut stream = connection.open("session/s1").unwrap();
    stream
        .send(line(&SessionRequest::Subscribe { from: 1 }).unwrap())
        .await
        .unwrap();

    let mut lines = Lines::default();
    let first = loop {
        let message = recv(&mut stream).await.unwrap().unwrap();
        if let Some(first) = lines.push(&message).into_iter().next() {
            break first;
        }
    };
    let hello: SessionReply = serde_json::from_slice(&first).unwrap();
    assert!(matches!(hello, SessionReply::Hello { .. }));
}

#[tokio::test]
async fn a_stream_for_a_session_that_is_not_running_is_reset() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));

    let connection = link(&state).await;
    let mut stream = connection.open("session/gone").unwrap();

    assert!(matches!(recv(&mut stream).await, Err(Error::Reset(_))));
}

#[tokio::test]
async fn a_stream_the_server_does_not_serve_is_reset() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));

    let connection = link(&state).await;
    let mut stream = connection.open("nonsense").unwrap();

    assert!(matches!(recv(&mut stream).await, Err(Error::Reset(_))));
}

#[cfg(unix)]
#[tokio::test]
async fn the_state_folder_is_this_user_s_alone() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    wait_for(&state.join(local::SOCKET_FILE)).await;

    let mode = std::fs::metadata(&state).unwrap().permissions().mode();
    assert_eq!(mode & 0o777, 0o700);
}

async fn ask(connection: &Connection, request: SessionsRequest) -> SessionsReply {
    let mut stream = connection.open("sessions").unwrap();
    stream
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let reply = serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();
    assert!(
        matches!(recv(&mut stream).await, Ok(None)),
        "the stream ends"
    );
    reply
}

#[tokio::test]
async fn a_client_starts_a_session_then_finds_it_in_the_list() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let host: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "sessions",
        "tests",
        "fake-host.pl",
    ]
    .iter()
    .collect();
    let agents = [(
        "claude".to_string(),
        Agent {
            id: "claude".into(),
            kind: adroit_chat::Kind::Acp {
                command: vec!["claude-acp".into()],
            },
            ..Agent::by_itself("goose").unwrap()
        },
    )]
    .into();
    tokio::spawn(serve(Config {
        default: Opening {
            host: vec!["perl".into(), host.display().to_string()],
            agents,
            ..config(&state).default
        },
        terminal_host: vec![],
        ..config(&state)
    }));
    let connection = link(&state).await;

    let started = ask(
        &connection,
        SessionsRequest::Start {
            options_cwd: None,
            profile_revision: None,
            config_options: Vec::new(),
            cwd: dir.path().display().to_string(),
            agent: "claude".into(),
            resume: None,
            worktree: None,
            from: None,
        },
    )
    .await;
    let SessionsReply::Started { session } = started else {
        panic!("expected started, got {started:?}");
    };

    assert_eq!(
        ask(&connection, SessionsRequest::List).await,
        SessionsReply::Sessions {
            // Work in the temporary folder is not a project to come back to.
            folders: vec![],
            sessions: vec![session],
        }
    );
}

#[tokio::test]
async fn a_sessions_request_that_does_not_read_is_reset() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    let mut stream = connection.open("sessions").unwrap();

    stream.send(b"nonsense").await.unwrap();

    assert!(matches!(recv(&mut stream).await, Err(Error::Reset(_))));
}

async fn next_list(stream: &mut adroit_link::Stream) -> Vec<adroit_protocol::sessions::Session> {
    let message = recv(stream).await.unwrap().expect("the watch goes on");
    let SessionsReply::Sessions { sessions, .. } = serde_json::from_slice(&message).unwrap() else {
        panic!("expected the list");
    };
    sessions
}

#[tokio::test]
async fn a_watching_client_is_sent_the_list_then_each_change_to_it() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let host: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "sessions",
        "tests",
        "fake-host.pl",
    ]
    .iter()
    .collect();
    let agents = [(
        "claude".to_string(),
        Agent {
            id: "claude".into(),
            kind: adroit_chat::Kind::Acp {
                command: vec!["claude-acp".into()],
            },
            ..Agent::by_itself("goose").unwrap()
        },
    )]
    .into();
    tokio::spawn(serve(Config {
        default: Opening {
            host: vec!["perl".into(), host.display().to_string()],
            agents,
            ..config(&state).default
        },
        terminal_host: vec![],
        ..config(&state)
    }));
    let connection = link(&state).await;
    let mut watch = connection.open("sessions").unwrap();
    watch
        .send(serde_json::to_vec(&SessionsRequest::Watch { viewer: None }).unwrap())
        .await
        .unwrap();
    assert_eq!(next_list(&mut watch).await, vec![]);

    let SessionsReply::Started { session } = ask(
        &connection,
        SessionsRequest::Start {
            options_cwd: None,
            profile_revision: None,
            config_options: Vec::new(),
            cwd: dir.path().display().to_string(),
            agent: "claude".into(),
            resume: None,
            worktree: None,
            from: None,
        },
    )
    .await
    else {
        panic!("expected started");
    };
    assert_eq!(next_list(&mut watch).await, vec![session.clone()]);

    std::fs::remove_file(state.join("sessions").join(format!("{}.sock", session.id))).unwrap();
    let after = next_list(&mut watch).await;
    assert!(!after[0].running);
}

#[tokio::test]
async fn a_second_server_on_the_same_state_is_refused_and_leaves_the_first_serving() {
    use std::sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    };
    struct Source(Arc<AtomicUsize>);
    impl adroit_server::requests::Preferences for Source {
        fn activate(&self, _: &Path) -> Result<(), String> {
            self.0.fetch_add(1, Ordering::SeqCst);
            Ok(())
        }
        fn read(&self) -> Result<adroit_protocol::delegation::Settings, String> {
            Ok(Default::default())
        }
        fn set(&self, _: adroit_server::requests::Key, _: bool) -> Result<(), String> {
            Ok(())
        }
    }
    let activations = Arc::new(AtomicUsize::new(0));
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let mut first = config(&state);
    first.default.requests = Some(Arc::new(Source(activations.clone())));
    tokio::spawn(serve(first));
    let _first = link(&state).await;

    let mut contender = config(&state);
    contender.default.requests = Some(Arc::new(Source(activations.clone())));
    let second = tokio::time::timeout(Duration::from_secs(5), serve(contender))
        .await
        .expect("the second server gives up soon");

    assert!(second.is_err());
    assert_eq!(
        activations.load(Ordering::SeqCst),
        1,
        "a refused server must not change the live policy source"
    );
    let connection = link(&state).await;
    assert!(matches!(
        ask(&connection, SessionsRequest::List).await,
        SessionsReply::Sessions { .. }
    ));
}

#[test]
fn a_server_takes_the_state_over_once_what_a_killed_one_was_starting_lets_it_go() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let killed = adroit_server::serve::listen(&state).unwrap();
    // As a process being started holds it: a copy of the open file, which
    // keeps the lock when the server is gone and closes without unlocking.
    let copy = std::fs::File::open(state.join("server.lock")).unwrap();
    drop(killed);
    // Waited for: a program another test starts holds the lock until it runs.
    copy.lock().unwrap();
    let starting = std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(200));
        drop(copy);
    });

    assert!(adroit_server::serve::listen(&state).is_ok());

    starting.join().unwrap();
}

#[tokio::test]
async fn a_host_that_does_not_start_in_time_is_stopped_with_what_it_started() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let child = dir.path().join("child");
    // A host that starts its agent and never listens.
    let script = format!("sleep 300 & echo $! > {}; exec sleep 300", child.display());
    let agents = [(
        "claude".to_string(),
        Agent {
            id: "claude".into(),
            kind: adroit_chat::Kind::Acp {
                command: vec!["claude-acp".into()],
            },
            ..Agent::by_itself("goose").unwrap()
        },
    )]
    .into();
    tokio::spawn(serve(Config {
        default: Opening {
            host: vec!["sh".into(), "-c".into(), script, "host".into()],
            agents,
            ..config(&state).default
        },
        ..config(&state)
    }));
    let connection = link(&state).await;
    let mut stream = connection.open("sessions").unwrap();
    stream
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

    let reply = tokio::time::timeout(Duration::from_secs(30), stream.recv())
        .await
        .expect("an answer in time")
        .unwrap()
        .unwrap();

    assert!(matches!(
        serde_json::from_slice(&reply).unwrap(),
        SessionsReply::Refused { .. }
    ));
    let pid = std::fs::read_to_string(&child).unwrap();
    let mut alive = true;
    for _ in 0..250 {
        alive = std::process::Command::new("kill")
            .args(["-0", pid.trim()])
            .status()
            .unwrap()
            .success();
        if !alive {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(!alive, "the agent the host started was left running");
}

#[tokio::test]
async fn an_image_stored_on_the_blob_stream_is_read_back_as_it_was() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    std::fs::write(state.join("sessions").join("s1.json"), "{}").unwrap();
    let image = vec![7u8; BLOB_PIECE * 2 + 5];

    let mut put = connection.open("blob").unwrap();
    let request = BlobRequest::Put {
        session: "s1".into(),
        mime_type: "image/png".into(),
        size: image.len() as u64,
    };
    put.send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    for piece in image.chunks(BLOB_PIECE) {
        put.send(piece.to_vec()).await.unwrap();
    }
    put.finish();
    let stored = serde_json::from_slice(&recv(&mut put).await.unwrap().unwrap()).unwrap();
    let BlobReply::Stored { name, uri } = stored else {
        panic!("expected stored, got {stored:?}");
    };
    assert!(
        uri.starts_with("file://") && uri.ends_with(&format!("/s1.blobs/{name}")),
        "{uri}"
    );

    let mut get = connection.open("blob").unwrap();
    let request = BlobRequest::Get {
        session: "s1".into(),
        name,
    };
    get.send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    get.finish();
    let found: BlobReply = serde_json::from_slice(&recv(&mut get).await.unwrap().unwrap()).unwrap();
    assert_eq!(
        found,
        BlobReply::Found {
            mime_type: "image/png".into(),
            size: image.len() as u64
        }
    );
    let mut read = Vec::new();
    while let Some(piece) = recv(&mut get).await.unwrap() {
        assert!(piece.len() <= BLOB_PIECE);
        read.extend(piece);
    }
    assert_eq!(read, image);
}

#[tokio::test]
async fn an_image_of_no_session_is_refused_on_the_blob_stream() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;

    let mut stream = connection.open("blob").unwrap();
    let request = BlobRequest::Put {
        session: "gone".into(),
        mime_type: "image/png".into(),
        size: 1,
    };
    stream
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();

    let reply: BlobReply =
        serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();
    assert!(matches!(reply, BlobReply::Refused { .. }), "{reply:?}");
}

#[tokio::test]
async fn a_folder_is_listed_on_the_file_stream() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    std::fs::create_dir_all(dir.path().join("work/api")).unwrap();

    let mut stream = connection.open("file").unwrap();
    let request = FileRequest::List {
        path: Some(dir.path().join("work").display().to_string()),
        hidden: false,
    };
    stream
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let reply: FileReply =
        serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();

    let FileReply::Listed { entries, .. } = reply else {
        panic!("expected a listing, got {reply:?}");
    };
    assert_eq!(
        entries,
        [Entry {
            name: "api".into(),
            directory: true
        }]
    );
}

#[tokio::test]
async fn files_one_file_stream_sends_are_received_on_another() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    let (from, to) = (dir.path().join("from"), dir.path().join("to"));
    std::fs::create_dir_all(from.join("docs")).unwrap();
    std::fs::create_dir(&to).unwrap();
    // More than the messages in flight hold, so that each side waits on the other.
    let large: Vec<u8> = (0..40_000_000u32).map(|n| (n % 251) as u8).collect();
    std::fs::write(from.join("docs/large"), &large).unwrap();
    std::fs::write(to.join("taken"), "kept").unwrap();

    let mut receiving = connection.open("file").unwrap();
    let request = FileRequest::Receive {
        folder: to.display().to_string(),
        names: vec!["docs".into(), "taken".into()],
    };
    receiving
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let ready: FileReply =
        serde_json::from_slice(&recv(&mut receiving).await.unwrap().unwrap()).unwrap();
    let FileReply::Receiving { taken, stage } = ready else {
        panic!("expected it ready, got {ready:?}");
    };
    assert_eq!(taken, ["taken"]);
    let mut sending = connection.open("file").unwrap();
    let request = FileRequest::Send {
        paths: vec![from.join("docs").display().to_string()],
        stage: Some(stage),
    };
    sending
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    while let Some(message) = recv(&mut sending).await.unwrap() {
        receiving.send(message).await.unwrap();
    }
    receiving.finish();

    let reply: FileReply =
        serde_json::from_slice(&recv(&mut receiving).await.unwrap().unwrap()).unwrap();
    assert_eq!(
        reply,
        FileReply::Transferred {
            paths: vec![to.join("docs").display().to_string()],
            skipped: vec![],
            failed: vec![],
        }
    );
    assert!(std::fs::read(to.join("docs/large")).unwrap() == large);
}

async fn read_ticket(
    connection: &Connection,
    ticket: &str,
    start: u64,
    end: Option<u64>,
) -> (BlobReply, Vec<u8>) {
    read_through(connection, ticket, None, start, end).await
}

async fn read_through(
    connection: &Connection,
    ticket: &str,
    path: Option<String>,
    start: u64,
    end: Option<u64>,
) -> (BlobReply, Vec<u8>) {
    let mut stream = connection.open("blob").unwrap();
    let request = BlobRequest::Read {
        ticket: ticket.into(),
        path,
        start,
        end,
    };
    stream
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    stream.finish();
    let reply: BlobReply =
        serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();
    let mut bytes = Vec::new();
    if matches!(reply, BlobReply::Part { .. }) {
        while let Some(piece) = recv(&mut stream).await.unwrap() {
            bytes.extend(piece);
        }
    }
    (reply, bytes)
}

#[tokio::test]
async fn a_file_opened_on_the_file_stream_is_read_through_its_ticket_until_it_is_closed() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    let file = dir.path().join("notes.md");
    std::fs::write(&file, "# Notes\nall of them\n").unwrap();

    let mut open = connection.open("file").unwrap();
    let request = FileRequest::Open {
        path: file.display().to_string(),
    };
    open.send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let reply: FileReply =
        serde_json::from_slice(&recv(&mut open).await.unwrap().unwrap()).unwrap();
    let FileReply::Opened {
        ticket,
        name,
        mime_type,
        size,
    } = reply
    else {
        panic!("expected the file opened, got {reply:?}");
    };
    assert_eq!(
        (name.as_str(), mime_type.as_str(), size),
        ("notes.md", "text/markdown", 20)
    );

    let (reply, bytes) = read_ticket(&connection, &ticket, 0, None).await;
    assert_eq!(
        reply,
        BlobReply::Part {
            mime_type: "text/markdown".into(),
            start: 0,
            size: 20,
            total: 20
        }
    );
    assert_eq!(bytes, b"# Notes\nall of them\n");
    let (_, bytes) = read_ticket(&connection, &ticket, 8, Some(11)).await;
    assert_eq!(bytes, b"all");

    open.finish();
    assert_eq!(recv(&mut open).await.unwrap(), None);
    let (reply, _) = read_ticket(&connection, &ticket, 0, None).await;
    assert!(matches!(reply, BlobReply::Refused { .. }), "{reply:?}");
}

#[tokio::test]
async fn a_folder_opened_on_the_file_stream_reads_only_the_files_within_it_until_it_is_closed() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    let work = dir.path().join("work");
    std::fs::create_dir_all(work.join("assets")).unwrap();
    std::fs::write(work.join("assets/light.png"), b"light").unwrap();
    std::fs::write(dir.path().join("secret"), b"secret").unwrap();

    let mut open = connection.open("file").unwrap();
    let request = FileRequest::OpenFolder {
        path: work.join("assets/..").display().to_string(),
        temp: false,
    };
    open.send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let reply: FileReply =
        serde_json::from_slice(&recv(&mut open).await.unwrap().unwrap()).unwrap();
    let FileReply::OpenedFolder { ticket, path } = reply else {
        panic!("expected the folder opened, got {reply:?}");
    };
    assert_eq!(path, work.display().to_string());

    let image = Some(work.join("assets/light.png").display().to_string());
    let (reply, bytes) = read_through(&connection, &ticket, image.clone(), 0, None).await;
    assert_eq!(
        reply,
        BlobReply::Part {
            mime_type: "image/png".into(),
            start: 0,
            size: 5,
            total: 5
        }
    );
    assert_eq!(bytes, b"light");
    let secret = Some(work.join("../secret").display().to_string());
    let (reply, _) = read_through(&connection, &ticket, secret, 0, None).await;
    assert!(
        matches!(
            reply,
            BlobReply::Refused {
                kind: Some(Refusal::Outside),
                ..
            }
        ),
        "{reply:?}"
    );
    let missing = Some(work.join("assets/dark.png").display().to_string());
    let (reply, _) = read_through(&connection, &ticket, missing, 0, None).await;
    assert!(
        matches!(
            reply,
            BlobReply::Refused {
                kind: Some(Refusal::Missing),
                ..
            }
        ),
        "{reply:?}"
    );

    open.finish();
    assert_eq!(recv(&mut open).await.unwrap(), None);
    let (reply, _) = read_through(&connection, &ticket, image, 0, None).await;
    assert!(matches!(reply, BlobReply::Refused { .. }), "{reply:?}");
}

#[tokio::test]
async fn a_folder_opened_with_the_temporary_folders_reads_within_them_too() {
    // The test's own folder lies within the system's temporary folder.
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    let work = dir.path().join("work");
    std::fs::create_dir_all(&work).unwrap();
    std::fs::write(dir.path().join("shot.png"), b"shot").unwrap();

    let mut open = connection.open("file").unwrap();
    let request = FileRequest::OpenFolder {
        path: work.display().to_string(),
        temp: true,
    };
    open.send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let reply: FileReply =
        serde_json::from_slice(&recv(&mut open).await.unwrap().unwrap()).unwrap();
    let FileReply::OpenedFolder { ticket, .. } = reply else {
        panic!("expected the folder opened, got {reply:?}");
    };

    let shot = Some(dir.path().join("shot.png").display().to_string());
    let (_, bytes) = read_through(&connection, &ticket, shot, 0, None).await;
    assert_eq!(bytes, b"shot");
}

async fn recv_work(stream: &mut adroit_link::Stream) -> WorkMessage {
    let message = tokio::time::timeout(Duration::from_secs(10), stream.recv())
        .await
        .expect("the work stream said nothing")
        .unwrap()
        .expect("the work stream ended");
    serde_json::from_slice(&message).unwrap()
}

fn listed(names: &[(&str, bool)]) -> Folder {
    Folder::Listed {
        entries: names
            .iter()
            .map(|(name, directory)| Entry {
                name: (*name).into(),
                directory: *directory,
            })
            .collect(),
        truncated: false,
    }
}

#[tokio::test]
async fn a_folder_shown_on_the_work_stream_follows_its_entries_until_the_window_looks_away() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    let work = dir.path().join("work");
    std::fs::create_dir_all(work.join("api")).unwrap();
    let path = work.display().to_string();

    let mut stream = connection.open("work").unwrap();
    let sight = Sight {
        folders: [path.clone()].into(),
        repository: None,
        ..Sight::default()
    };
    stream
        .send(serde_json::to_vec(&sight).unwrap())
        .await
        .unwrap();
    assert_eq!(
        recv_work(&mut stream).await,
        WorkMessage::Patch {
            changes: vec![WorkChange::Folder {
                path: path.clone(),
                folder: Some(listed(&[("api", true)])),
            }]
        }
    );

    std::fs::write(work.join(".env"), "").unwrap();
    assert_eq!(
        recv_work(&mut stream).await,
        WorkMessage::Patch {
            changes: vec![WorkChange::Folder {
                path: path.clone(),
                folder: Some(listed(&[("api", true), (".env", false)])),
            }]
        }
    );

    stream
        .send(serde_json::to_vec(&Sight::default()).unwrap())
        .await
        .unwrap();
    assert_eq!(
        recv_work(&mut stream).await,
        WorkMessage::Patch {
            changes: vec![WorkChange::Folder { path, folder: None }]
        }
    );
}

#[tokio::test]
async fn the_repositories_ghq_keeps_are_answered_on_the_file_stream() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;

    let mut stream = connection.open("file").unwrap();
    stream
        .send(serde_json::to_vec(&FileRequest::Repositories).unwrap())
        .await
        .unwrap();
    let reply: FileReply =
        serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();

    assert!(
        matches!(reply, FileReply::Repositories { .. }),
        "expected the repositories, got {reply:?}"
    );
}

#[tokio::test]
async fn scratch_lookup_is_lazy_until_a_client_uses_the_folder() {
    let dir = tempfile::tempdir().unwrap();
    // The server names the scratch folder by its real path, which a
    // temporary folder reached through a link, as on macOS, is not.
    let state = dir.path().canonicalize().unwrap().join("state");
    let scratch = state.join("scratch");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    for create in [false, true] {
        let mut stream = connection.open("file").unwrap();
        stream
            .send(serde_json::to_vec(&FileRequest::Scratch { create }).unwrap())
            .await
            .unwrap();
        let reply: FileReply =
            serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();
        assert_eq!(
            reply,
            FileReply::Scratch {
                path: scratch.display().to_string()
            }
        );
        assert_eq!(scratch.is_dir(), create);
        assert!(recv(&mut stream).await.unwrap().is_none());
    }
}

#[tokio::test]
async fn picker_roots_are_read_again_and_offer_their_current_child_directories() {
    struct Configured(std::sync::Mutex<Vec<PathBuf>>);
    impl adroit_server::places::Source for Configured {
        fn read(&self) -> Result<adroit_server::places::Places, String> {
            Ok(adroit_server::places::Places {
                roots: self.0.lock().unwrap().clone(),
                ghq: false,
            })
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let first = dir.path().join("projects");
    let second = dir.path().join("other");
    for path in [
        first.join("api"),
        first.join(".private"),
        second.join("web"),
    ] {
        std::fs::create_dir_all(path).unwrap();
    }
    let source = std::sync::Arc::new(Configured(std::sync::Mutex::new(vec![first.clone()])));
    let mut configuration = config(&state);
    configuration.default.places = Some(source.clone());
    tokio::spawn(serve(configuration));
    let connection = link(&state).await;
    for (root, name) in [(&first, "api"), (&second, "web")] {
        *source.0.lock().unwrap() = vec![root.clone()];
        let mut stream = connection.open("file").unwrap();
        stream
            .send(serde_json::to_vec(&FileRequest::Places).unwrap())
            .await
            .unwrap();
        let reply: FileReply =
            serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();
        assert_eq!(
            reply,
            FileReply::Places {
                roots: vec![root.display().to_string()],
                folders: vec![root.join(name).display().to_string()],
                repositories: Vec::new(),
                clones: false,
                truncated: false,
            }
        );
        assert!(recv(&mut stream).await.unwrap().is_none());
    }
}

#[tokio::test]
async fn disabling_ghq_leaves_no_clone_offer_and_refuses_direct_clone_requests() {
    struct Off;
    impl adroit_server::places::Source for Off {
        fn read(&self) -> Result<adroit_server::places::Places, String> {
            Ok(adroit_server::places::Places {
                roots: Vec::new(),
                ghq: false,
            })
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let mut configuration = config(&state);
    configuration.default.places = Some(std::sync::Arc::new(Off));
    tokio::spawn(serve(configuration));
    let connection = link(&state).await;
    for request in [
        FileRequest::CloneOffer {
            target: "github.com/o/r".into(),
        },
        FileRequest::Clone {
            target: "github.com/o/r".into(),
            cols: 80,
            rows: 24,
        },
        FileRequest::RepositoryChoices {
            query: "github:o/".into(),
        },
    ] {
        let mut stream = connection.open("file").unwrap();
        let offering = matches!(request, FileRequest::CloneOffer { .. });
        let searching = matches!(request, FileRequest::RepositoryChoices { .. });
        stream
            .send(serde_json::to_vec(&request).unwrap())
            .await
            .unwrap();
        let reply: FileReply =
            serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();
        if offering {
            assert_eq!(reply, FileReply::CloneOffer { repository: None });
        } else if searching {
            assert_eq!(
                reply,
                FileReply::RepositoryChoices {
                    found: Default::default()
                }
            );
        } else {
            assert!(
                matches!(reply, FileReply::Refused { reason } if reason.contains("does not offer"))
            );
        }
        assert!(recv(&mut stream).await.unwrap().is_none());
    }
    assert!(!state.join("clones").exists());
    assert!(
        !adroit_server::serve::terminals_in(&state)
            .join("host.sock")
            .exists()
    );
}

#[tokio::test]
async fn a_session_interrupted_long_ago_is_closed_and_kept_once_the_server_starts() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let sessions = adroit_server::serve::sessions_in(&state);
    std::fs::create_dir_all(sessions.join("old.blobs")).unwrap();
    let record = sessions.join("old.json");
    std::fs::write(
        &record,
        r#"{"id":"old","cwd":"/w","agent":"claude","started":0}"#,
    )
    .unwrap();
    let told = sessions.join("old.host.json");
    std::fs::write(
        &told,
        r#"{"hello":{"session":"kept"},"activity":{"state":"idle","completed":1}}"#,
    )
    .unwrap();
    for path in [record.clone(), told, sessions.join("old.blobs")] {
        std::fs::File::open(path)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(400 * 24 * 60 * 60))
            .unwrap();
    }

    tokio::spawn(serve(config(&state)));
    let _connection = link(&state).await;

    let kept: serde_json::Value = serde_json::from_slice(&std::fs::read(&record).unwrap()).unwrap();
    assert_eq!(kept["stopped"], true);
    assert!(kept["closed"].is_u64());
    assert!(sessions.join("old.blobs").exists());
}

async fn agent_link(state: &Path, identity: &Identity) -> Result<Connection, Error> {
    let socket = state.join("agent.sock");
    wait_for(&socket).await;
    let transport = UnixStream::connect(socket).await.unwrap();
    let (read, write) = byte_stream(transport);
    connect(read, write, identity, local::server_in(state).unwrap()).await
}

#[tokio::test]
async fn an_agent_proves_its_session_and_cannot_open_window_streams() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let _operator = link(&state).await;
    start_host(&state.join("sessions"), "calling");
    wait_for(&state.join("sessions/calling.sock")).await;
    let identity = Identity::generate();
    let secret: String = identity
        .secret()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    let record = state.join("sessions/calling.json");
    std::fs::write(
        &record,
        serde_json::json!({
            "id": "calling", "cwd": "/w", "agent": "claude", "started": 0,
            "mcp_secret": secret, "pid": std::process::id(),
        })
        .to_string(),
    )
    .unwrap();

    assert!(agent_link(&state, &Identity::generate()).await.is_err());
    let connection = agent_link(&state, &identity).await.unwrap();
    for name in [
        "pairing",
        "settings",
        "command",
        "file",
        "host",
        "sessions",
        "session/calling",
        "terminal/t1",
    ] {
        let mut stream = connection.open(name).unwrap();
        assert!(
            matches!(recv(&mut stream).await, Err(Error::Reset(_))),
            "{name}"
        );
    }
    let mut stream = connection.open("mcp").unwrap();
    stream
        .send(
            serde_json::json!({"jsonrpc":"2.0", "id":1, "method":"tools/call", "params":{
                "name":"sessions", "arguments":{"caller":"someone-else"}
            }})
            .to_string(),
        )
        .await
        .unwrap();
    let answer: serde_json::Value =
        serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();
    assert_eq!(answer["result"]["isError"], false, "{answer}");
    let listed: serde_json::Value =
        serde_json::from_str(answer["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(listed[0]["yours"], true);
    let code = listed[0]["code"]
        .as_str()
        .expect("sessions have short codes");
    let mut self_prompt = connection.open("mcp").unwrap();
    self_prompt
        .send(
            serde_json::json!({"jsonrpc":"2.0", "id":3,"method":"tools/call","params":{
                "name":"send","arguments":{"to":code,"body":"Must not reach myself"}
            }})
            .to_string(),
        )
        .await
        .unwrap();
    let answer: serde_json::Value =
        serde_json::from_slice(&recv(&mut self_prompt).await.unwrap().unwrap()).unwrap();
    assert_eq!(answer["result"]["isError"], true);
    assert!(
        answer["result"]["content"][0]["text"]
            .as_str()
            .unwrap()
            .contains("cannot prompt itself")
    );

    std::fs::remove_file(state.join("sessions/calling.sock")).unwrap();
    // Even if another process holds the old PID, the dead host cannot
    // authenticate again with its old credential.
    assert!(agent_link(&state, &identity).await.is_err());
    std::fs::remove_file(record).unwrap();
    assert!(agent_link(&state, &identity).await.is_err());
    stream
        .send(serde_json::json!({"jsonrpc":"2.0", "id":2, "method":"ping"}).to_string())
        .await
        .unwrap();
    assert!(matches!(recv(&mut stream).await, Err(Error::Reset(_))));
}

#[tokio::test]
async fn an_authenticated_subagent_cannot_act_as_the_native_parent_conversation() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let operator = link(&state).await;
    for (id, code) in [("calling", "abcd"), ("recipient", "efgh")] {
        std::fs::write(
            state.join(format!("sessions/{id}.json")),
            serde_json::json!({"id":id,"cwd":"/work","agent":"test","started":0}).to_string(),
        )
        .unwrap();
        start_host_with_inbox(&state.join("sessions"), id, Some(code));
        wait_for(&state.join(format!("sessions/{id}.sock"))).await;
    }
    std::fs::write(state.join("sessions/.codes.json"), serde_json::json!({"codes":{"abcd":["calling"],"efgh":["recipient"]},"sessions":{"calling":"abcd","recipient":"efgh"},"conversations":{}}).to_string()).unwrap();
    let identity = Identity::generate();
    let secret: String = identity
        .secret()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    std::fs::write(
        state.join("sessions/calling.json"),
        serde_json::json!({
            "id":"calling", "cwd":"/work", "agent":"codex", "started":0,
            "mcp_secret":secret, "pid":std::process::id()
        })
        .to_string(),
    )
    .unwrap();
    let connection = agent_link(&state, &identity).await.unwrap();
    for (thread, allowed) in [
        (Some("child"), false),
        (Some("calling"), false),
        (Some("fake-1"), true),
        (None, true),
    ] {
        let body = format!("message-{}", thread.unwrap_or("older"));
        let mut request = serde_json::json!({"id":1, "method":"tools/call", "params":{
            "name":"send", "arguments":{"to":"recipient", "body":body,"sender":"recipient","_meta":{"threadId":"fake-1"}}
        }});
        if let Some(thread) = thread {
            request["params"]["_meta"] = serde_json::json!({"threadId":thread});
        }
        let mut stream = connection.open("mcp").unwrap();
        stream.send(request.to_string()).await.unwrap();
        stream.finish();
        let answer: serde_json::Value =
            serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();
        assert_eq!(
            answer["result"]["isError"], !allowed,
            "{thread:?}: {answer}"
        );
        let store = adroit_delegation::Store::open(&state.join("delegation")).unwrap();
        let messages = store.messages_of("abcd").unwrap();
        if allowed {
            let message = messages
                .iter()
                .find(|message| message.draft.body == body)
                .expect("the machine commits correspondence before acknowledging its queue");
            assert_eq!(message.draft.sender.session, "calling");
            assert_eq!(message.draft.recipient.code, "efgh");
        } else {
            assert!(!messages.iter().any(|message| message.draft.body == body));
        }
        if !allowed {
            assert!(
                answer["result"]["content"][0]["text"]
                    .as_str()
                    .unwrap()
                    .contains("own conversation")
            );
        }
        let logged =
            std::fs::read_to_string(state.join("sessions/recipient.jsonl")).unwrap_or_default();
        if !allowed {
            assert!(!logged.contains(&body), "{thread:?}: {logged}");
        } else if thread.is_some() {
            let prompt = tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    let logged = std::fs::read_to_string(state.join("sessions/recipient.jsonl"))
                        .unwrap_or_default();
                    if let Some(prompt) = logged
                        .lines()
                        .filter_map(|line| serde_json::from_str::<serde_json::Value>(line).ok())
                        .find(|entry| entry["acp"]["method"] == "session/prompt")
                    {
                        break prompt;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .expect("an idle recipient dispatches the accepted peer message");
            let blocks = &prompt["acp"]["params"]["prompt"];
            let header = blocks[0]["text"].as_str().unwrap();
            assert!(header.contains("\"session\":\"calling\""), "{header}");
            assert!(
                !header.contains("recipient"),
                "the tool arguments cannot forge a sender"
            );
            assert_eq!(blocks[1]["text"], body);
        }
    }
    for id in ["calling", "recipient"] {
        let mut stream = operator.open(format!("session/{id}")).unwrap();
        stream
            .send(line(&SessionRequest::Stop).unwrap())
            .await
            .unwrap();
        stream.finish();
        while recv(&mut stream).await.unwrap().is_some() {}
    }
    std::fs::remove_file(state.join("sessions/recipient.json")).unwrap();
    for identity in ["recipient", "efgh"] {
        let mut stream = operator.open("correspondence").unwrap();
        stream
            .send(serde_json::json!({"op":"list","session":identity}).to_string())
            .await
            .unwrap();
        stream.finish();
        let reply: serde_json::Value =
            serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();
        assert_eq!(
            reply["op"], "messages",
            "a retained code outlives its cached session record: {reply}"
        );
        assert_eq!(reply["messages"].as_array().unwrap().len(), 2);
    }
}

#[tokio::test]
async fn an_agent_reads_a_stopped_conversation_even_if_its_host_ends_during_the_read() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let operator = link(&state).await;
    let sessions = state.join("sessions");
    start_host(&sessions, "calling");
    wait_for(&sessions.join("calling.sock")).await;
    let identity = Identity::generate();
    let secret: String = identity
        .secret()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    std::fs::write(
        sessions.join("calling.json"),
        serde_json::json!({
            "id":"calling", "cwd":"/work", "agent":"claude", "started":0,
            "mcp_secret":secret, "pid":std::process::id()
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        sessions.join("stopped.json"),
        serde_json::json!({
            "id":"stopped", "cwd":"/work", "agent":"claude", "started":0,"stopped":true
        })
        .to_string(),
    )
    .unwrap();
    let hello = SessionReply::Hello {
        acp: AcpRevision {
            protocol: 2,
            sdk: "test".into(),
        },
        session: "kept".into(),
        read_only: false,
        correspondence: false,
        requests: false,
        relays: false,
        notices: false,
        progress: false,
        asks: false,
    };
    std::fs::write(
        sessions.join("stopped.host.json"),
        serde_json::json!({
            "hello":hello, "initialized":{"protocolVersion":2,"agentInfo":{"name":"fake"}}
        })
        .to_string(),
    )
    .unwrap();
    let acps = [
        serde_json::json!({"method":"session/prompt","params":{"prompt":[{"type":"text","text":"First"}]}}),
        serde_json::json!({"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Earlier"}}}}),
        serde_json::json!({"method":"session/prompt","params":{"prompt":[{"type":"text","text":"Second"}]}}),
        serde_json::json!({"method":"session/update","params":{"update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Remembered 日本語"}}}}),
    ];
    let mut log = String::new();
    for (index, acp) in acps.into_iter().enumerate() {
        log.push_str(&format!(
            "{}\n",
            serde_json::json!({"seq":index+1,"at":0,"acp":acp})
        ));
    }
    log.push_str("{torn");
    std::fs::write(sessions.join("stopped.jsonl"), &log).unwrap();
    let connection = agent_link(&state, &identity).await.unwrap();
    for closes_during_read in [false, true] {
        let interrupted = if closes_during_read {
            let listener = tokio::net::UnixListener::bind(sessions.join("stopped.sock")).unwrap();
            let hello = hello.clone();
            Some(tokio::spawn(async move {
                let (socket, _) = listener.accept().await.unwrap();
                let (read, mut write) = socket.into_split();
                let mut requests = tokio::io::BufReader::new(read).lines();
                assert!(
                    requests
                        .next_line()
                        .await
                        .unwrap()
                        .unwrap()
                        .contains("status")
                );
                write
                    .write_all(
                        &line(&SessionReply::Status {
                            waiting: false,
                            last: 4,
                            activity: None,
                            standing: false,
                        })
                        .unwrap(),
                    )
                    .await
                    .unwrap();
                assert!(
                    requests
                        .next_line()
                        .await
                        .unwrap()
                        .unwrap()
                        .contains("subscribe")
                );
                write.write_all(&line(&hello).unwrap()).await.unwrap();
            }))
        } else {
            None
        };
        let mut stream = connection.open("mcp").unwrap();
        stream.send(serde_json::json!({"id":1,"method":"tools/call","params":{
            "name":"read_session","arguments":{"id":"stopped","last":1},"_meta":{"threadId":"child"}
        }}).to_string()).await.unwrap();
        stream.finish();
        let answer: serde_json::Value =
            serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();
        if let Some(interrupted) = interrupted {
            interrupted.await.unwrap();
        }
        assert_eq!(
            answer["result"]["isError"], false,
            "{closes_during_read}: {answer}"
        );
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(
                answer["result"]["content"][0]["text"].as_str().unwrap()
            )
            .unwrap(),
            serde_json::json!([{"from":"agent","text":"Remembered 日本語"}])
        );
        assert_eq!(
            std::fs::read_to_string(sessions.join("stopped.jsonl")).unwrap(),
            log
        );
        let record: serde_json::Value =
            serde_json::from_slice(&std::fs::read(sessions.join("stopped.json")).unwrap()).unwrap();
        assert_eq!(record["stopped"], true);
        assert!(record.get("pid").is_none());
        if !closes_during_read {
            assert!(!sessions.join("stopped.sock").exists());
        }
    }
    let mut caller = operator.open("session/calling").unwrap();
    caller
        .send(line(&SessionRequest::Stop).unwrap())
        .await
        .unwrap();
    caller.finish();
    while recv(&mut caller).await.unwrap().is_some() {}
}

#[tokio::test]
async fn folder_filters_follow_links_and_boundaries_without_version_control_providers() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let project = dir.path().join("project");
    let nested = project.join("src");
    let sibling = dir.path().join("project-old");
    let outside = dir.path().join("outside");
    for path in [&nested, &sibling, &outside] {
        std::fs::create_dir_all(path).unwrap();
    }
    let alias = dir.path().join("alias");
    std::os::unix::fs::symlink(&project, &alias).unwrap();
    let linked = project.join("link");
    std::os::unix::fs::symlink(&outside, &linked).unwrap();
    let stale = linked.join("removed-task");
    std::fs::create_dir(&stale).unwrap();
    std::fs::remove_dir(&stale).unwrap();
    tokio::spawn(serve(config(&state)));
    let operator = link(&state).await;
    let sessions = state.join("sessions");
    start_host(&sessions, "calling");
    wait_for(&sessions.join("calling.sock")).await;
    let identity = Identity::generate();
    let secret: String = identity
        .secret()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    std::fs::write(
        sessions.join("calling.json"),
        serde_json::json!({
            "id":"calling", "cwd":dir.path(), "agent":"unit", "started":0,
            "mcp_secret":secret,"pid":std::process::id()
        })
        .to_string(),
    )
    .unwrap();
    for (id, cwd) in [
        ("nested", &nested),
        ("sibling", &sibling),
        ("stale", &stale),
    ] {
        std::fs::write(
            sessions.join(format!("{id}.json")),
            serde_json::json!({
                "id":id, "cwd":cwd, "agent":"unit", "started":1,"stopped":true
            })
            .to_string(),
        )
        .unwrap();
    }
    let connection = agent_link(&state, &identity).await.unwrap();
    for (arguments, expected, failed) in [
        (serde_json::json!({"dir":project}), vec!["nested"], false),
        (serde_json::json!({"dir":alias}), vec!["nested"], false),
        (serde_json::json!({"dir":sibling}), vec!["sibling"], false),
        (serde_json::json!({"dir":outside}), vec!["stale"], false),
        (serde_json::json!({"dir":linked}), vec!["stale"], false),
        (serde_json::json!({"dir":"project"}), vec![], true),
        (serde_json::json!({"repo":project}), vec![], true),
    ] {
        let mut stream = connection.open("mcp").unwrap();
        stream
            .send(
                serde_json::json!({"id":1,"method":"tools/call", "params":{
                    "name":"sessions", "arguments":arguments
                }})
                .to_string(),
            )
            .await
            .unwrap();
        stream.finish();
        let answer: serde_json::Value =
            serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();
        assert_eq!(answer["result"]["isError"], failed, "{arguments}: {answer}");
        if !failed {
            let listed: Vec<serde_json::Value> =
                serde_json::from_str(answer["result"]["content"][0]["text"].as_str().unwrap())
                    .unwrap();
            assert_eq!(
                listed
                    .iter()
                    .map(|session| session["id"].as_str().unwrap())
                    .collect::<Vec<_>>(),
                expected
            );
        }
    }
    let mut caller = operator.open("session/calling").unwrap();
    caller
        .send(line(&SessionRequest::Stop).unwrap())
        .await
        .unwrap();
    caller.finish();
    while recv(&mut caller).await.unwrap().is_some() {}
}

#[tokio::test]
async fn a_stopped_sessions_conversation_is_replayed_and_refuses_new_prompts() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    let sessions = state.join("sessions");
    std::fs::write(
        sessions.join("stopped.json"),
        serde_json::json!({
            "id":"stopped", "cwd":"/w", "agent":"claude", "started":0
        })
        .to_string(),
    )
    .unwrap();
    std::fs::write(
        sessions.join("stopped.host.json"),
        serde_json::json!({
            "hello":{"op":"hello", "acp":{"protocol":2,"sdk":"test"}, "session":"kept"},
            "initialized":{"protocolVersion":2,"agentInfo":{"name":"fake"}}
        })
        .to_string(),
    )
    .unwrap();
    let entry = serde_json::json!({"seq":3,"at":0,"acp":{
        "jsonrpc":"2.0","method":"session/update","params":{"sessionId":"kept","update":{
            "sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"Remembered"}
        }}
    }});
    std::fs::write(sessions.join("stopped.jsonl"), format!("{entry}\n{{torn")).unwrap();
    let before = std::fs::read(sessions.join("stopped.jsonl")).unwrap();
    let mut stream = connection.open("session/stopped").unwrap();
    stream
        .send(line(&SessionRequest::Subscribe { from: 1 }).unwrap())
        .await
        .unwrap();
    let mut lines = Lines::default();
    let mut replies = Vec::new();
    while replies.len() < 4 {
        for line in lines.push(&recv(&mut stream).await.unwrap().unwrap()) {
            replies.push(serde_json::from_slice::<serde_json::Value>(&line).unwrap());
        }
    }
    assert_eq!(replies[0]["read_only"], true);
    assert_eq!(replies[1], serde_json::json!({"op":"truncated","first":3}));
    assert_eq!(replies[2]["acp"], entry["acp"]);
    assert_eq!(replies[3], serde_json::json!({"op":"caught_up","last":3}));
    stream
        .send(
            line(&SessionRequest::Acp {
                acp: serde_json::json!({
                    "jsonrpc":"2.0","id":1,"method":"initialize"
                }),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let response = recv(&mut stream).await.unwrap().unwrap();
    let response: serde_json::Value = serde_json::from_slice(&response).unwrap();
    assert_eq!(response["acp"]["result"]["agentInfo"]["name"], "fake");
    stream
        .send(
            line(&SessionRequest::Acp {
                acp: serde_json::json!({
                    "jsonrpc":"2.0","id":2,"method":"session/prompt"
                }),
            })
            .unwrap(),
        )
        .await
        .unwrap();
    let response = recv(&mut stream).await.unwrap().unwrap();
    let response: serde_json::Value = serde_json::from_slice(&response).unwrap();
    assert!(response["acp"]["error"].is_object());
    assert_eq!(
        std::fs::read(sessions.join("stopped.jsonl")).unwrap(),
        before
    );
    stream.send(vec![b'x'; 2 << 20]).await.unwrap();
    assert!(matches!(recv(&mut stream).await, Err(Error::Reset(_))));
}

#[tokio::test]
async fn an_authenticated_session_records_only_its_own_timeline_and_windows_read_it_after_cache_removal()
 {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let operator = link(&state).await;
    start_host(&state.join("sessions"), "calling");
    wait_for(&state.join("sessions/calling.sock")).await;
    let identity = Identity::generate();
    let secret: String = identity
        .secret()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    std::fs::write(state.join("sessions/calling.json"), serde_json::json!({"id":"calling","cwd":"/work","agent":"test","started":0,"mcp_secret":secret,"pid":std::process::id()}).to_string()).unwrap();
    std::fs::write(state.join("sessions/.codes.json"), serde_json::json!({"codes":{"abcd":["calling"],"efgh":["other"]},"sessions":{"calling":"abcd","other":"efgh"},"conversations":{}}).to_string()).unwrap();
    let connection = agent_link(&state, &identity).await.unwrap();
    let ops = serde_json::json!([
        {"op":"add","id":"goal","title":"Keep the native timeline"},
        {"op":"add","id":"implementation","parent":"goal","title":"Implement","weight":3,"status":"completed"},
        {"op":"add","id":"review","parent":"goal","title":"Review","weight":1,"status":"in_progress"}
    ]);
    let ask = async |name: &str, args: serde_json::Value, thread: &str| {
        let mut stream = connection.open("mcp").unwrap();
        stream.send(serde_json::json!({"id":1,"method":"tools/call","params":{"name":name,"arguments":args,"_meta":{"threadId":thread}}}).to_string()).await.unwrap();
        stream.finish();
        serde_json::from_slice::<serde_json::Value>(&recv(&mut stream).await.unwrap().unwrap())
            .unwrap()
    };
    let denied = ask(
        "timeline_tasks",
        serde_json::json!({"ops":ops,"session":"other"}),
        "child",
    )
    .await;
    assert_eq!(denied["result"]["isError"], true);
    let store = adroit_delegation::Store::open(&state.join("delegation")).unwrap();
    assert!(store.timeline("abcd").unwrap().trees().is_empty());
    let accepted = ask(
        "timeline_tasks",
        serde_json::json!({"ops":ops,"session":"other"}),
        "fake-1",
    )
    .await;
    assert_eq!(accepted["result"]["isError"], false, "{accepted}");
    let trees: serde_json::Value =
        serde_json::from_str(accepted["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(trees["trees"][0]["progress"]["completed"], 0.75);
    assert!(store.timeline("efgh").unwrap().trees().is_empty());
    let read = ask("timeline", serde_json::json!({}), "child").await;
    assert_eq!(read["result"]["isError"], false);
    let mut stop = operator.open("session/calling").unwrap();
    stop.send(line(&SessionRequest::Stop).unwrap())
        .await
        .unwrap();
    stop.finish();
    while recv(&mut stop).await.unwrap().is_some() {}
    std::fs::remove_file(state.join("sessions/calling.json")).unwrap();
    for target in ["calling", "abcd", "efgh"] {
        let mut stream = operator.open("timeline").unwrap();
        stream
            .send(serde_json::json!({"op":"read","session":target}).to_string())
            .await
            .unwrap();
        stream.finish();
        let response: serde_json::Value =
            serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();
        assert_eq!(response["op"], "timeline");
        if target == "efgh" {
            assert_eq!(response["trees"], serde_json::json!([]));
        } else {
            assert_eq!(response["trees"], trees["trees"]);
        }
    }
}

#[tokio::test]
async fn windows_own_directional_work_grants_and_agents_receive_only_enqueue_receipts() {
    use std::sync::{Arc, Mutex};
    struct Preferences(Mutex<adroit_protocol::delegation::Settings>);
    impl adroit_server::requests::Preferences for Preferences {
        fn read(&self) -> Result<adroit_protocol::delegation::Settings, String> {
            Ok(*self.0.lock().unwrap())
        }
        fn set(&self, key: adroit_server::requests::Key, value: bool) -> Result<(), String> {
            let mut settings = self.0.lock().unwrap();
            match key {
                adroit_server::requests::Key::Enabled => settings.enabled = value,
                adroit_server::requests::Key::Requests => settings.requests = value,
            }
            Ok(())
        }
    }
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let mut configured = config(&state);
    configured.default.requests = Some(Arc::new(Preferences(Mutex::new(Default::default()))));
    tokio::spawn(serve(configured));
    let operator = link(&state).await;
    start_host(&state.join("sessions"), "calling");
    start_host_with_inbox(&state.join("sessions"), "recipient", Some("efgh"));
    wait_for(&state.join("sessions/calling.sock")).await;
    wait_for(&state.join("sessions/recipient.sock")).await;
    let identity = Identity::generate();
    let secret: String = identity
        .secret()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    for (id, secret) in [("calling", secret.as_str()), ("recipient", "")] {
        std::fs::write(state.join(format!("sessions/{id}.json")), serde_json::json!({"id":id,"cwd":"/work","agent":format!("test-{id}"),"started":0,"mcp_secret":secret,"pid":std::process::id()}).to_string()).unwrap();
    }
    std::fs::write(state.join("sessions/.codes.json"), serde_json::json!({"codes":{"abcd":["calling"],"efgh":["recipient"]},"sessions":{"calling":"abcd","recipient":"efgh"},"conversations":{}}).to_string()).unwrap();
    let connection = agent_link(&state, &identity).await.unwrap();
    let policy = async |request: serde_json::Value| {
        let mut stream = operator.open("requests").unwrap();
        stream.send(request.to_string()).await.unwrap();
        stream.finish();
        serde_json::from_slice::<serde_json::Value>(&recv(&mut stream).await.unwrap().unwrap())
            .unwrap()
    };
    let read = policy(serde_json::json!({"op":"read","session":"efgh"})).await;
    assert_eq!(read["op"], "policy");
    let grant =
        policy(serde_json::json!({"op":"grant","session":"efgh","sender":"abcd","allowed":true}))
            .await;
    assert_eq!(grant["requesters"][0]["sender"]["code"], "abcd");
    assert_eq!(grant["requesters"][0]["allowed"], true);
    let ask = async |name: &str, arguments: serde_json::Value| {
        let mut stream = connection.open("mcp").unwrap();
        stream.send(serde_json::json!({"id":1,"method":"tools/call","params":{"name":name,"arguments":arguments,"_meta":{"threadId":"fake-1"}}}).to_string()).await.unwrap();
        stream.finish();
        serde_json::from_slice::<serde_json::Value>(&recv(&mut stream).await.unwrap().unwrap())
            .unwrap()
    };
    let queued = ask(
        "request",
        serde_json::json!({"to":"efgh","body":"Verify this change"}),
    )
    .await;
    assert_eq!(queued["result"]["isError"], false, "{queued}");
    let receipt: serde_json::Value =
        serde_json::from_str(queued["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(receipt["taken_up"], true);
    let store = adroit_delegation::Store::open(&state.join("delegation")).unwrap();
    let message = store
        .message(receipt["sent"].as_str().unwrap())
        .unwrap()
        .unwrap();
    assert_eq!(message.draft.sender.code, "abcd");
    assert_eq!(message.draft.kind, adroit_delegation::Kind::Request);
    let mut forbidden = connection.open("requests").unwrap();
    forbidden
        .send(
            serde_json::json!({"op":"grant","session":"efgh","sender":"abcd","allowed":true})
                .to_string(),
        )
        .await
        .unwrap();
    forbidden.finish();
    assert!(recv(&mut forbidden).await.is_err());
    policy(serde_json::json!({"op":"configure","session":"efgh","key":"enabled","value":false}))
        .await;
    let stopped = ask(
        "start_session",
        serde_json::json!({"prompt":"Try to start"}),
    )
    .await;
    assert_eq!(stopped["result"]["isError"], true);
    let reverse = policy(serde_json::json!({"op":"read","session":"abcd"})).await;
    assert_eq!(reverse["requesters"], serde_json::json!([]));
    std::fs::remove_file(state.join("sessions/calling.json")).unwrap();
    let retained = policy(serde_json::json!({"op":"read","session":"efgh"})).await;
    assert_eq!(retained["requesters"][0]["allowed"], true, "{retained}");
}

#[tokio::test]
async fn relay_proposals_wait_for_window_review_and_never_forward_received_user_words_on_their_own()
{
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let operator = link(&state).await;
    let sender = Identity::generate();
    let receiver = Identity::generate();
    for (id, identity, code) in [
        ("calling", &sender, "abcd"),
        ("recipient", &receiver, "efgh"),
    ] {
        start_host_with_modes(
            &state.join("sessions"),
            id,
            Some(code),
            &["idle-query", "states"],
        );
        wait_for(&state.join(format!("sessions/{id}.sock"))).await;
        let secret: String = identity
            .secret()
            .iter()
            .map(|byte| format!("{byte:02x}"))
            .collect();
        std::fs::write(state.join(format!("sessions/{id}.json")),serde_json::json!({"id":id,"cwd":"/work","agent":format!("test-{id}"),"started":0,"mcp_secret":secret,"pid":std::process::id()}).to_string()).unwrap();
    }
    std::fs::write(state.join("sessions/.codes.json"),serde_json::json!({"codes":{"abcd":["calling"],"efgh":["recipient"]},"sessions":{"calling":"abcd","recipient":"efgh"},"conversations":{}}).to_string()).unwrap();
    let sending = agent_link(&state, &sender).await.unwrap();
    let receiving = agent_link(&state, &receiver).await.unwrap();
    let tool = async |connection: &Connection, name: &str, arguments: serde_json::Value| {
        let mut stream = connection.open("mcp").unwrap();
        stream.send(serde_json::json!({"id":1,"method":"tools/call","params":{"name":name,"arguments":arguments,"_meta":{"threadId":"fake-1"}}}).to_string()).await.unwrap();
        stream.finish();
        serde_json::from_slice::<serde_json::Value>(&recv(&mut stream).await.unwrap().unwrap())
            .unwrap()
    };
    let window = async |request: serde_json::Value| {
        let mut stream = operator.open("relays").unwrap();
        stream.send(request.to_string()).await.unwrap();
        stream.finish();
        serde_json::from_slice::<serde_json::Value>(&recv(&mut stream).await.unwrap().unwrap())
            .unwrap()
    };
    let words = "The user's reviewed words 日本語";
    let reply = tool(
        &sending,
        "propose_relay",
        serde_json::json!({"to":["efgh"],"body":words}),
    )
    .await;
    assert_eq!(reply["result"]["isError"], false, "{reply}");
    let proposed: serde_json::Value =
        serde_json::from_str(reply["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    let id = proposed["proposed"].as_str().unwrap();
    let store = adroit_delegation::Store::open(&state.join("delegation")).unwrap();
    assert!(store.messages_of("abcd").unwrap().is_empty());
    let count = window(serde_json::json!({"op":"count"})).await;
    assert_eq!(count["pending"], 1);
    let review = window(serde_json::json!({"op":"read","id":id})).await;
    assert_eq!(review["proposal"]["body"], words);
    assert_eq!(review["proposal"]["proposer"]["code"], "abcd");
    assert_eq!(review["proposal"]["recipients"][0]["code"], "efgh");
    let agent_approval = tool(
        &sending,
        "approve_relay",
        serde_json::json!({"id":id,"to":["efgh"]}),
    )
    .await;
    assert_eq!(agent_approval["error"]["code"], -32602);
    let mut forbidden = sending.open("relays").unwrap();
    forbidden
        .send(serde_json::json!({"op":"approve","id":id,"to":["efgh"]}).to_string())
        .await
        .unwrap();
    forbidden.finish();
    assert!(recv(&mut forbidden).await.is_err());
    let wrong = window(serde_json::json!({"op":"approve","id":id,"to":["unknown"]})).await;
    assert_eq!(wrong["op"], "refused");
    assert!(store.messages_of("abcd").unwrap().is_empty());
    let (first, second) = tokio::join!(
        window(serde_json::json!({"op":"approve","id":id,"to":["efgh"]})),
        window(serde_json::json!({"op":"approve","id":id,"to":["efgh"]}))
    );
    assert_eq!(
        first["proposal"]["decision"]["state"], "approved",
        "{first}"
    );
    assert_eq!(first, second);
    // Heard between turns, so one with a question open has it queued.
    let told = async |code: &str| {
        for _ in 0..250 {
            let told: Vec<_> = store
                .messages_of(code)
                .unwrap()
                .into_iter()
                .filter(|message| message.draft.kind == adroit_delegation::Kind::Notice)
                .collect();
            if !told.is_empty() {
                return told;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!("#{code} was never told what the user decided");
    };
    let notices = told("abcd").await;
    assert_eq!(notices.len(), 1, "a decision is told once: {notices:?}");
    assert_eq!(notices[0].draft.sender.code, "abcd");
    assert_eq!(notices[0].draft.recipient.code, "abcd");
    assert_eq!(
        notices[0].draft.body,
        format!("The user passed on the words you proposed (\"{words}\") to #efgh.")
    );
    for _ in 0..250 {
        if store.messages_of("efgh").unwrap().iter().any(|message| {
            matches!(
                message.delivery,
                adroit_delegation::Delivery::Accepted { .. }
            )
        }) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let delivered = store.messages_of("efgh").unwrap();
    assert_eq!(delivered.len(), 1);
    assert!(
        matches!(
            delivered[0].delivery,
            adroit_delegation::Delivery::Accepted { .. }
        ),
        "{:?}",
        delivered[0]
    );
    assert_eq!(delivered[0].draft.body, words);
    assert_eq!(
        delivered[0].handling,
        Some(adroit_delegation::Handling::UserWords)
    );
    let mut status = operator.open("session/recipient").unwrap();
    status
        .send(line(&SessionRequest::Status).unwrap())
        .await
        .unwrap();
    status.finish();
    let reply: SessionReply =
        serde_json::from_slice(&recv(&mut status).await.unwrap().unwrap()).unwrap();
    assert!(
        matches!(reply, SessionReply::Status { waiting: true, .. }),
        "relayed words must not answer the agent's open permission question"
    );
    let denied = tool(
        &receiving,
        "propose_relay",
        serde_json::json!({"to":["abcd"],"body":words}),
    )
    .await;
    assert_eq!(denied["result"]["isError"], true);
    let mut direct = operator.open("session/recipient").unwrap();
    direct.send(line(&SessionRequest::Acp{acp:serde_json::json!({"id":"new-user","method":"session/prompt","params":{"sessionId":"fake-1","prompt":[{"type":"text","text":"Fresh direct instructions"}]}})}).unwrap()).await.unwrap();
    let mut acknowledged = false;
    while let Some(bytes) = recv(&mut direct).await.unwrap() {
        if matches!(serde_json::from_slice::<SessionReply>(&bytes).unwrap(),SessionReply::Acp{acp} if acp["id"]=="new-user" && acp.get("result").is_some())
        {
            acknowledged = true;
            break;
        }
    }
    assert!(
        acknowledged,
        "the native agent must accept the direct user input"
    );
    direct.reset("the direct user input was recorded");
    let paraphrased = tool(
        &receiving,
        "propose_relay",
        serde_json::json!({"to":["abcd"],"body":"Fresh instructions, in other words"}),
    )
    .await;
    assert_eq!(paraphrased["result"]["isError"], false, "{paraphrased}");
    let paraphrased: serde_json::Value = serde_json::from_str(
        paraphrased["result"]["content"][0]["text"]
            .as_str()
            .unwrap(),
    )
    .unwrap();
    assert_eq!(paraphrased["sent"], serde_json::json!([]));
    let declined = window(serde_json::json!({"op":"decline","id":paraphrased["proposed"]})).await;
    assert_eq!(declined["proposal"]["decision"]["state"], "declined");
    let notices = told("efgh").await;
    assert_eq!(notices.len(), 1, "{notices:?}");
    assert_eq!(
        notices[0].draft.body,
        "The user declined to pass on the words you proposed (\"Fresh instructions, in other words\")."
    );
    // The words it sent and what it was told: nothing of what was declined.
    assert_eq!(store.messages_of("abcd").unwrap().len(), 2);
    let quoted = tool(
        &receiving,
        "propose_relay",
        serde_json::json!({"to":["abcd"],"body":"Fresh direct instructions"}),
    )
    .await;
    assert_eq!(quoted["result"]["isError"], false, "{quoted}");
    let quoted: serde_json::Value =
        serde_json::from_str(quoted["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
    assert_eq!(quoted["sent"].as_array().unwrap().len(), 1, "{quoted}");
    let review = window(serde_json::json!({"op":"read","id":quoted["proposed"]})).await;
    assert_eq!(review["proposal"]["decision"]["state"], "approved");
    assert_eq!(review["proposal"]["decision"]["quoted"], true);
    let count = window(serde_json::json!({"op":"count"})).await;
    assert_eq!(count["pending"], 0);
    let sent = store.messages_of("abcd").unwrap();
    assert_eq!(sent.len(), 3);
    let sent = sent
        .iter()
        .find(|message| message.draft.sender.code == "efgh")
        .unwrap();
    assert_eq!(sent.draft.body, "Fresh direct instructions");
    assert!(sent.draft.relay.as_ref().is_some_and(|relay| relay.quoted));
    std::fs::remove_file(state.join("sessions/calling.json")).unwrap();
    let history = window(serde_json::json!({"op":"list","session":"abcd"})).await;
    assert_eq!(history["proposals"].as_array().unwrap().len(), 3);
}

#[tokio::test]
async fn a_window_completes_paths_on_the_machine_and_opens_nothing_there() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let work = dir.path().join("work");
    std::fs::create_dir_all(work.join("src")).unwrap();
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    let ask = async |command: &str, args: serde_json::Value| -> HostReply {
        let mut stream = connection.open("host").unwrap();
        let request = HostRequest {
            command: command.into(),
            args,
        };
        stream
            .send(serde_json::to_vec(&request).unwrap())
            .await
            .unwrap();
        serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap()
    };

    let HostReply::Answered { value } = ask(
        "complete_path",
        serde_json::json!({ "root": work, "query": "s" }),
    )
    .await
    else {
        panic!("path completion was refused");
    };
    assert_eq!(value[0]["insertText"], "@src/");
    assert!(matches!(
        ask(
            "open_link",
            serde_json::json!({ "url": "https://example.com" })
        )
        .await,
        HostReply::Refused { .. }
    ));
}

async fn ask_server(connection: &Connection, request: ServerRequest) -> ServerReply {
    let mut stream = connection.open("server").unwrap();
    stream
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap()
}

#[tokio::test]
async fn a_server_tells_what_runs_and_whether_its_service_manager_starts_it() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;

    assert_eq!(
        ask_server(&connection, ServerRequest::About).await,
        ServerReply::About {
            version: env!("CARGO_PKG_VERSION").into(),
            service: false,
            built: option_env!("ADROIT_BUILT").and_then(|built| built.parse().ok()),
            replaced: None,
        }
    );
}

#[tokio::test]
async fn a_server_tells_whether_a_restart_would_run_another_program() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let old = dir.path().join("old");
    let new = dir.path().join("new");
    std::fs::write(&old, "a program").unwrap();
    std::fs::write(&new, "a program").unwrap();
    let program = dir.path().join("adroit");
    std::os::unix::fs::symlink(&old, &program).unwrap();
    tokio::spawn(serve(Config {
        installed: adroit_server::serve::Installed::new(program.clone()),
        ..config(&state)
    }));
    let connection = link(&state).await;
    let replaced = async || match ask_server(&connection, ServerRequest::About).await {
        ServerReply::About { replaced, .. } => replaced,
        other => panic!("{other:?}"),
    };

    assert_eq!(replaced().await, Some(false));
    std::fs::remove_file(&program).unwrap();
    assert_eq!(replaced().await, None, "nothing is installed");
    std::os::unix::fs::symlink(&new, &program).unwrap();
    assert_eq!(replaced().await, Some(true));
}

#[tokio::test]
async fn a_server_answers_a_restart_then_closes_every_link_and_ends_as_a_service_or_not() {
    for service in [false, true] {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        let served = tokio::spawn(serve(Config {
            service,
            ..config(&state)
        }));
        let asking = link(&state).await;
        let watching = link(&state).await;

        assert_eq!(
            ask_server(&asking, ServerRequest::Restart).await,
            ServerReply::Restarting
        );
        tokio::time::timeout(Duration::from_secs(5), watching.closed())
            .await
            .expect("every link is closed");
        tokio::time::timeout(Duration::from_secs(10), served)
            .await
            .expect("the server ends")
            .unwrap()
            .unwrap();
    }
}

#[tokio::test]
async fn a_client_that_links_while_the_server_still_prepares_is_admitted_once_it_serves() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let listening = adroit_server::serve::listen(&state).unwrap();
    let linking = tokio::spawn({
        let state = state.clone();
        async move { link(&state).await }
    });
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!linking.is_finished(), "admitted before the server serves");

    tokio::spawn(adroit_server::serve::serve_on(listening, config(&state)));
    let connection = tokio::time::timeout(Duration::from_secs(5), linking)
        .await
        .expect("admitted in time")
        .unwrap();
    let mut stream = connection.open("server").unwrap();
    stream
        .send(serde_json::to_vec(&ServerRequest::About).unwrap())
        .await
        .unwrap();
    assert!(recv(&mut stream).await.unwrap().is_some());
}

/// A link of the agent of the session `calling`, whose host listens already.
async fn calling(state: &Path) -> Connection {
    let identity = Identity::generate();
    let secret: String = identity
        .secret()
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect();
    std::fs::write(state.join("sessions/calling.json"), serde_json::json!({"id":"calling","cwd":"/work","agent":"test","started":0,"mcp_secret":secret,"pid":std::process::id()}).to_string()).unwrap();
    agent_link(state, &identity).await.unwrap()
}

async fn ask_for_progress(connection: &Connection, file: &Path, thread: &str) -> serde_json::Value {
    let mut stream = connection.open("mcp").unwrap();
    stream.send(serde_json::json!({"id":1,"method":"tools/call","params":{"name":"progress","arguments":{"title":"Convert","file":file,"total":2},"_meta":{"threadId":thread}}}).to_string()).await.unwrap();
    stream.finish();
    let answer: serde_json::Value =
        serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();
    answer["result"].clone()
}

#[tokio::test]
async fn an_agent_s_own_conversation_starts_a_progress_row_in_it_and_is_told_nothing_of_the_file() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let _operator = link(&state).await;
    start_host(&state.join("sessions"), "calling");
    wait_for(&state.join("sessions/calling.sock")).await;
    let agent = calling(&state).await;
    let log = || std::fs::read_to_string(state.join("sessions/calling.jsonl")).unwrap();

    let file = dir.path().join("progress");
    let denied = ask_for_progress(&agent, &file, "child").await;
    assert_eq!(denied["isError"], true);
    assert!(!log().contains("adroit-progress-"));

    std::fs::write(&file, "! told to the user\n").unwrap();
    let answer = ask_for_progress(&agent, &file, "fake-1").await;
    assert_eq!(answer["isError"], false, "{answer}");
    let text = answer["content"][0]["text"].as_str().unwrap();
    assert!(!text.contains("told to the user"), "{text}");
    let shown: serde_json::Value = serde_json::from_str(text).unwrap();
    assert_eq!(shown["updated"], false);
    assert!(log().contains(shown["id"].as_str().unwrap()));
    for _ in 0..250 {
        if log().contains("told to the user") {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the row never showed what the script wrote");
}

#[tokio::test]
async fn a_host_that_cannot_show_progress_is_not_asked_to_and_the_agent_is_told() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let _operator = link(&state).await;
    std::fs::create_dir_all(state.join("sessions")).unwrap();
    let listener = tokio::net::UnixListener::bind(state.join("sessions/calling.sock")).unwrap();
    let (heard, mut asked) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Ok((stream, _)) = listener.accept().await {
            let heard = heard.clone();
            tokio::spawn(async move {
                let (read, mut write) = stream.into_split();
                let mut lines = tokio::io::BufReader::new(read).lines();
                while let Ok(Some(line)) = lines.next_line().await {
                    let op =
                        serde_json::from_str::<serde_json::Value>(&line).unwrap()["op"].clone();
                    let reply = match op.as_str() {
                        Some("status") => {
                            serde_json::json!({"op":"status","waiting":false,"last":0})
                        }
                        Some("subscribe") => {
                            serde_json::json!({"op":"hello","acp":{"protocol":2,"sdk":"old"},"session":"fake-1"})
                        }
                        _ => {
                            let _ = heard.send(line);
                            return;
                        }
                    };
                    write
                        .write_all(format!("{reply}\n").as_bytes())
                        .await
                        .unwrap();
                }
            });
        }
    });
    let agent = calling(&state).await;

    let refused = ask_for_progress(&agent, &dir.path().join("progress"), "fake-1").await;

    assert_eq!(refused["isError"], true);
    let reason = refused["content"][0]["text"].as_str().unwrap();
    assert!(reason.contains("older than progress rows"), "{reason}");
    assert!(asked.try_recv().is_err());
}
