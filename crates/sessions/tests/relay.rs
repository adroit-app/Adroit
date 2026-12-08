//! A client linked over Adroit Link reaching a session host through the
//! server's relay.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use adroit_link::{Accepted, Identity, Origin, PeerFile, Server, byte_stream, connect};
use adroit_protocol::session::{AcpRevision, Lines, SessionReply, SessionRequest, line};
use adroit_session_host::run::{Config, run};
use adroit_sessions::relay::{relay, socket_for};
use serde_json::json;

fn host(dir: &Path) -> PathBuf {
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    let socket = dir.join("s1.sock");
    tokio::spawn(run(Config {
        socket: socket.clone(),
        log: dir.join("s1.jsonl"),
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
        mcp_servers: Vec::new(),
        keep_awake: false,
    }));
    socket
}

/// A client's end of a session stream: what it sends, and the lines read out
/// of what it receives.
struct Client {
    stream: adroit_link::Stream,
    lines: Lines,
    read: VecDeque<Vec<u8>>,
}

impl Client {
    async fn send(&self, request: SessionRequest) {
        self.stream.send(line(&request).unwrap()).await.unwrap();
    }

    async fn reply(&mut self) -> SessionReply {
        while self.read.is_empty() {
            let message = tokio::time::timeout(Duration::from_secs(10), self.stream.recv())
                .await
                .expect("a reply in time")
                .unwrap()
                .expect("the stream stays open");
            self.read.extend(self.lines.push(&message));
        }
        serde_json::from_slice(&self.read.pop_front().unwrap()).unwrap()
    }
}

/// A client linked to a server that relays its one stream, `session/s1`,
/// to the host in `dir`, and the relay's task.
async fn linked(
    dir: &Path,
) -> (
    adroit_link::Connection,
    Client,
    tokio::task::JoinHandle<std::io::Result<()>>,
) {
    host(dir);
    let peers = Arc::new(PeerFile::open(dir.join("peers.json")).unwrap());
    let server = Server::new(Identity::generate(), peers);
    let known = server.identity().fingerprint();
    let (near, far) = tokio::io::duplex(1 << 16);
    let sessions = dir.to_path_buf();
    let relayed = tokio::spawn(async move {
        let (read, write) = byte_stream(far);
        let Ok(Accepted::Link(mut connection)) = server.accept(read, write, Origin::SameUser).await
        else {
            panic!("not admitted");
        };
        let stream = connection.accept().await.unwrap();
        let socket = socket_for(&sessions, stream.name()).unwrap();
        // The host may still be starting; the relay is tried until it listens.
        for _ in 0..100 {
            if socket.exists() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        relay(stream, &socket).await
    });
    let (read, write) = byte_stream(near);
    let connection = connect(read, write, &Identity::generate(), known)
        .await
        .unwrap();
    let client = Client {
        stream: connection.open("session/s1").unwrap(),
        lines: Lines::default(),
        read: VecDeque::new(),
    };
    (connection, client, relayed)
}

#[tokio::test]
async fn a_client_that_ends_its_side_after_asking_is_still_answered() {
    let dir = tempfile::tempdir().unwrap();
    let (_connection, mut client, _) = linked(dir.path()).await;

    client.send(SessionRequest::Status).await;
    client.stream.finish();

    assert!(matches!(client.reply().await, SessionReply::Status { .. }));
}

#[tokio::test]
async fn an_envelope_larger_than_a_link_message_goes_and_comes_back_whole() {
    let dir = tempfile::tempdir().unwrap();
    let (_connection, mut client, _) = linked(dir.path()).await;
    client.send(SessionRequest::Subscribe { from: 1 }).await;
    assert!(matches!(client.reply().await, SessionReply::Hello { .. }));
    assert_eq!(client.reply().await, SessionReply::CaughtUp { last: 0 });
    let text = "x".repeat(adroit_link::MAX_MESSAGE + (1 << 20));
    let prompt = json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt",
        "params": {"prompt": [{"type": "text", "text": text}]}});
    let request = line(&SessionRequest::Acp {
        acp: prompt.clone(),
    })
    .unwrap();

    for piece in request.chunks(adroit_link::MAX_MESSAGE) {
        client.stream.send(piece).await.unwrap();
    }

    let SessionReply::Entry(entry) = client.reply().await else {
        panic!("expected the prompt as an entry");
    };
    assert!(entry.acp == prompt, "the prompt came back changed");
}

#[tokio::test]
async fn a_linked_client_subscribes_and_prompts_a_session_through_the_relay() {
    let dir = tempfile::tempdir().unwrap();
    let (_connection, mut client, _) = linked(dir.path()).await;

    client.send(SessionRequest::Subscribe { from: 1 }).await;
    assert!(matches!(client.reply().await, SessionReply::Hello { .. }));
    assert_eq!(client.reply().await, SessionReply::CaughtUp { last: 0 });
    client
        .send(SessionRequest::Acp {
            acp: json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt", "params": {}}),
        })
        .await;

    let SessionReply::Entry(entry) = client.reply().await else {
        panic!("expected the prompt as an entry");
    };
    assert_eq!(entry.acp["method"], "session/prompt");
}

#[test]
fn a_session_stream_names_the_socket_of_its_session() {
    let dir = Path::new("/run/adroit-next/sessions");

    assert_eq!(
        socket_for(dir, "session/01abc"),
        Some(dir.join("01abc.sock"))
    );
}

#[test]
fn a_stream_that_names_no_session_or_climbs_out_names_no_socket() {
    let dir = Path::new("/run/adroit-next/sessions");

    for name in [
        "terminal/1",
        "session/",
        "session/../keys",
        "session/a/b",
        "session/..",
        "session/.",
        "session/a\0b",
    ] {
        assert_eq!(socket_for(dir, name), None, "{name}");
    }
}
