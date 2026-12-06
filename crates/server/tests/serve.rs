//! The server as this user's clients reach it: through the socket in its
//! state folder, with no pairing.

use std::path::{Path, PathBuf};
use std::time::Duration;

use adroit_link::{Connection, Error, Identity, byte_stream, connect, local};
use adroit_protocol::blob::{BLOB_PIECE, BlobReply, BlobRequest};
use adroit_protocol::file::{Entry, FileReply, FileRequest};
use adroit_protocol::github::{GithubReply, GithubRequest, Listing};
use adroit_protocol::session::{AcpRevision, Lines, SessionReply, SessionRequest, line};
use adroit_protocol::sessions::{SessionsReply, SessionsRequest};
use adroit_protocol::work::{
    FileChange, Folder, Look, RepositorySight, Shown, Sight, WorkChange, WorkMessage,
};
use adroit_server::serve::{Config, serve};
use adroit_session_host::run::{Config as HostConfig, run};
use adroit_sessions::sessions::Agent;
use tokio::net::UnixStream;

fn start_host(sessions: &Path, id: &str) {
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
        agent: adroit_session_host::run::Agent::Program(vec![
            "perl".into(),
            agent.display().to_string(),
        ]),
        cwd: None,
        resume: None,
        acp: AcpRevision {
            protocol: 2,
            sdk: "test".into(),
        },
    }));
}

fn config(state: &Path) -> Config {
    Config {
        state: state.to_path_buf(),
        host: vec![],
        terminal_host: vec![],
        agents: Default::default(),
        max_entry: adroit_session_host::run::MAX_ENTRY,
        sessions_kept: Duration::from_secs(30 * 24 * 60 * 60),
        link: Default::default(),
        tcp: None,
        web: None,
        page: None,
        extensions: Vec::new(),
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
        Agent::Command {
            command: vec!["claude-acp".into()],
            acp_sdk: "5.6.1".into(),
        },
    )]
    .into();
    tokio::spawn(serve(Config {
        host: vec!["perl".into(), host.display().to_string()],
        terminal_host: vec![],
        agents,
        ..config(&state)
    }));
    let connection = link(&state).await;

    let started = ask(
        &connection,
        SessionsRequest::Start {
            cwd: dir.path().display().to_string(),
            agent: "claude".into(),
            resume: None,
            worktree: None,
        },
    )
    .await;
    let SessionsReply::Started { session } = started else {
        panic!("expected started, got {started:?}");
    };

    assert_eq!(
        ask(&connection, SessionsRequest::List).await,
        SessionsReply::Sessions {
            sessions: vec![session]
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
    let SessionsReply::Sessions { sessions } = serde_json::from_slice(&message).unwrap() else {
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
        Agent::Command {
            command: vec!["claude-acp".into()],
            acp_sdk: "5.6.1".into(),
        },
    )]
    .into();
    tokio::spawn(serve(Config {
        host: vec!["perl".into(), host.display().to_string()],
        terminal_host: vec![],
        agents,
        ..config(&state)
    }));
    let connection = link(&state).await;
    let mut watch = connection.open("sessions").unwrap();
    watch
        .send(serde_json::to_vec(&SessionsRequest::Watch).unwrap())
        .await
        .unwrap();
    assert_eq!(next_list(&mut watch).await, vec![]);

    let SessionsReply::Started { session } = ask(
        &connection,
        SessionsRequest::Start {
            cwd: dir.path().display().to_string(),
            agent: "claude".into(),
            resume: None,
            worktree: None,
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
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let _first = link(&state).await;

    let second = tokio::time::timeout(Duration::from_secs(5), serve(config(&state)))
        .await
        .expect("the second server gives up at once");

    assert!(second.is_err());
    let connection = link(&state).await;
    assert!(matches!(
        ask(&connection, SessionsRequest::List).await,
        SessionsReply::Sessions { .. }
    ));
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
        Agent::Command {
            command: vec!["claude-acp".into()],
            acp_sdk: "5.6.1".into(),
        },
    )]
    .into();
    tokio::spawn(serve(Config {
        host: vec!["sh".into(), "-c".into(), script, "host".into()],
        agents,
        ..config(&state)
    }));
    let connection = link(&state).await;
    let mut stream = connection.open("sessions").unwrap();
    stream
        .send(
            serde_json::to_vec(&SessionsRequest::Start {
                cwd: dir.path().display().to_string(),
                agent: "claude".into(),
                resume: None,
                worktree: None,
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

async fn read_ticket(
    connection: &Connection,
    ticket: &str,
    start: u64,
    end: Option<u64>,
) -> (BlobReply, Vec<u8>) {
    let mut stream = connection.open("blob").unwrap();
    let request = BlobRequest::Read {
        ticket: ticket.into(),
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

fn git(dir: &Path, args: &[&str]) {
    let status = std::process::Command::new("git")
        .args(args)
        .current_dir(dir)
        .stdin(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

#[tokio::test]
async fn a_repository_looked_into_on_the_work_stream_follows_what_is_being_worked_on() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    let work = dir.path().join("work");
    std::fs::create_dir_all(&work).unwrap();
    git(&work, &["init", "-q", "-b", "main"]);
    let path = work.display().to_string();

    let mut stream = connection.open("work").unwrap();
    let sight = Sight {
        folders: Default::default(),
        repository: Some(RepositorySight {
            path: path.clone(),
            look: Look::Files { rev: None },
        }),
        ..Sight::default()
    };
    stream
        .send(serde_json::to_vec(&sight).unwrap())
        .await
        .unwrap();
    let shown = |message: WorkMessage| {
        let WorkMessage::Patch { changes } = message;
        match changes.as_slice() {
            [
                WorkChange::Repository {
                    repository: Some(repository),
                },
            ] => repository.shown.clone(),
            other => panic!("not the repository: {other:?}"),
        }
    };
    assert_eq!(
        shown(recv_work(&mut stream).await),
        Shown::Files {
            changes: vec![],
            truncated: false
        }
    );

    std::fs::write(work.join("a.txt"), "a\n").unwrap();
    assert_eq!(
        shown(recv_work(&mut stream).await),
        Shown::Files {
            changes: vec![FileChange {
                status: "??".into(),
                path: "a.txt".into(),
                from: None,
            }],
            truncated: false,
        }
    );
}

#[tokio::test]
async fn a_folder_whose_repository_is_not_on_github_is_answered_why() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    let work = dir.path().join("work");
    std::fs::create_dir_all(&work).unwrap();
    git(&work, &["init", "-q", "-b", "main"]);

    let mut stream = connection.open("github").unwrap();
    let request = GithubRequest::List {
        path: work.display().to_string(),
        listing: Listing::Pulls,
    };
    stream
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let reply = tokio::time::timeout(Duration::from_secs(30), stream.recv())
        .await
        .expect("the github stream said nothing")
        .unwrap()
        .expect("the github stream ended");

    assert_eq!(
        serde_json::from_slice::<GithubReply>(&reply).unwrap(),
        GithubReply::Failed {
            reason: "the repository has no remote on GitHub".into()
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
async fn the_files_of_a_folder_s_repository_are_found_on_the_file_stream() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    tokio::spawn(serve(config(&state)));
    let connection = link(&state).await;
    let work = dir.path().join("work");
    std::fs::create_dir_all(work.join("docs")).unwrap();
    git(&work, &["init", "-q", "-b", "main"]);
    std::fs::write(work.join("docs/guide.md"), "# Guide\n").unwrap();

    let mut stream = connection.open("file").unwrap();
    let request = FileRequest::Find {
        path: work.join("docs").display().to_string(),
    };
    stream
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let reply: FileReply =
        serde_json::from_slice(&recv(&mut stream).await.unwrap().unwrap()).unwrap();

    let FileReply::Found { root, files, .. } = reply else {
        panic!("expected the files found, got {reply:?}");
    };
    assert_eq!(
        std::fs::canonicalize(root).unwrap(),
        std::fs::canonicalize(&work).unwrap()
    );
    assert_eq!(files, ["docs/guide.md"]);
}

#[tokio::test]
async fn a_session_stopped_long_ago_is_gone_once_the_server_starts() {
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
    for path in [record.clone(), sessions.join("old.blobs")] {
        std::fs::File::open(path)
            .unwrap()
            .set_modified(std::time::SystemTime::now() - Duration::from_secs(400 * 24 * 60 * 60))
            .unwrap();
    }

    tokio::spawn(serve(config(&state)));
    let _connection = link(&state).await;

    assert!(!record.exists());
    assert!(!sessions.join("old.blobs").exists());
}
