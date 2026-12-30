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

fn host_config(dir: &Path) -> Config {
    let agent: PathBuf = [
        env!("CARGO_MANIFEST_DIR"),
        "..",
        "session-host",
        "tests",
        "fake-agent.pl",
    ]
    .iter()
    .collect();
    Config {
        socket: dir.join("s1.sock"),
        log: dir.join("s1.jsonl"),
        cap: u64::MAX,
        max_entry: adroit_session_host::run::MAX_ENTRY,
        agent: adroit_chat::AgentSpec::new(
            serde_json::from_value(json!({
                "id": "fake", "kind": "acp", "command": ["perl", agent.display().to_string()],
            }))
            .unwrap(),
        ),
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
        correspondence: None,
        requests: None,
    }
}

fn host(dir: &Path) -> PathBuf {
    let config = host_config(dir);
    let socket = config.socket.clone();
    tokio::spawn(run(config));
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
    linked_to_host(dir).await
}

async fn linked_to_host(
    dir: &Path,
) -> (
    adroit_link::Connection,
    Client,
    tokio::task::JoinHandle<std::io::Result<()>>,
) {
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
    let dir = Path::new("/run/adroit/sessions");

    assert_eq!(
        socket_for(dir, "session/01abc"),
        Some(dir.join("01abc.sock"))
    );
}

#[test]
fn a_stream_that_names_no_session_or_climbs_out_names_no_socket() {
    let dir = Path::new("/run/adroit/sessions");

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

#[tokio::test]
async fn the_relay_uses_private_delivery_acknowledgments_without_sending_them_to_the_client() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let dir = tempfile::tempdir().unwrap();
    let listener = tokio::net::UnixListener::bind(dir.path().join("s1.sock")).unwrap();
    let host = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let (read, mut write) = stream.into_split();
        let mut lines = BufReader::new(read).lines();
        let attached: serde_json::Value =
            serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(
            attached,
            json!({"op":"host_attach","version":1,"fence":true})
        );
        write
            .write_all(b"\x1e{\"op\":\"host_attached\",\"version\":1,\"max_entry\":1024}\n")
            .await
            .unwrap();
        let subscription: serde_json::Value =
            serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(
            subscription,
            json!({"op":"host_forward","delivery":1,"request":{"op":"subscribe","from":1}})
        );
        write.write_all(b"{\"op\":\"hello\",\"acp\":{\"protocol\":2,\"sdk\":\"test\"},\"session\":\"kept\"}\n{\"op\":\"caught_up\",\"last\":0}\n\x1e{\"op\":\"host_accepted\",\"delivery\":1}\n").await.unwrap();
        let status: serde_json::Value =
            serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(
            status,
            json!({"op":"host_forward","delivery":2,"request":{"op":"status"}})
        );
        write.write_all(b"{\"op\":\"status\",\"waiting\":false,\"last\":0}\n\x1e{\"op\":\"host_accepted\",\"delivery\":2}\n").await.unwrap();
    });
    let (_connection, mut client, relayed) = linked_to_host(dir.path()).await;
    client.send(SessionRequest::Subscribe { from: 1 }).await;
    assert!(matches!(client.reply().await, SessionReply::Hello { .. }));
    assert!(matches!(
        client.reply().await,
        SessionReply::CaughtUp { .. }
    ));
    client.send(SessionRequest::Status).await;
    assert!(matches!(client.reply().await, SessionReply::Status { .. }));
    host.await.unwrap();
    relayed.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_host_without_forwarding_support_keeps_the_original_session_stream() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let dir = tempfile::tempdir().unwrap();
    let listener = tokio::net::UnixListener::bind(dir.path().join("s1.sock")).unwrap();
    let host = tokio::spawn(async move {
        let (probe, _) = listener.accept().await.unwrap();
        let mut probe = BufReader::new(probe);
        let mut line = String::new();
        probe.read_line(&mut line).await.unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&line).unwrap()["op"],
            "host_attach"
        );
        drop(probe);
        let (stream, _) = listener.accept().await.unwrap();
        let mut stream = BufReader::new(stream);
        line.clear();
        stream.read_line(&mut line).await.unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&line).unwrap(),
            json!({"op":"status"})
        );
        stream
            .get_mut()
            .write_all(b"{\"op\":\"status\",\"waiting\":false,\"last\":0}\n")
            .await
            .unwrap();
    });
    let (_connection, mut client, relayed) = linked_to_host(dir.path()).await;
    client.send(SessionRequest::Status).await;
    assert!(matches!(client.reply().await, SessionReply::Status { .. }));
    host.await.unwrap();
    relayed.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_managed_relay_keeps_a_last_request_without_a_newline_when_the_client_finishes() {
    let dir = tempfile::tempdir().unwrap();
    let (_connection, mut client, _) = linked(dir.path()).await;
    client.stream.send(b"{\"op\":\"status\"}").await.unwrap();
    client.stream.finish();
    assert!(matches!(client.reply().await, SessionReply::Status { .. }));
}

#[tokio::test]
async fn a_reply_keeps_the_clients_large_id_when_both_inputs_fit_the_hosts_message_limit() {
    let dir = tempfile::tempdir().unwrap();
    let mut config = host_config(dir.path());
    config.max_entry = 1024;
    if let adroit_chat::Kind::Acp { command } = &mut config.agent.agent.kind {
        command.push("reply-bytes=900".into());
    }
    let host = tokio::spawn(run(config));
    let (_connection, mut client, relayed) = linked_to_host(dir.path()).await;
    client.send(SessionRequest::Subscribe { from: 1 }).await;
    assert!(matches!(client.reply().await, SessionReply::Hello { .. }));
    assert!(matches!(
        client.reply().await,
        SessionReply::CaughtUp { .. }
    ));
    let id = "i".repeat(600);
    client.send(SessionRequest::Acp {acp:json!({"jsonrpc":"2.0","id":id,"method":"session/prompt","params":{"sessionId":"fake-1","prompt":[]}})}).await;
    loop {
        match client.reply().await {
            SessionReply::Entry(entry) if entry.acp["method"] == "session/request_permission" => {
                client
                    .send(SessionRequest::Acp {
                        acp: json!({"jsonrpc":"2.0","id":entry.acp["id"],"result":{}}),
                    })
                    .await;
            }
            SessionReply::Acp { acp } => {
                assert_eq!(acp["id"], id);
                assert_eq!(acp["result"]["pad"].as_str().unwrap().len(), 900);
                break;
            }
            _ => {}
        }
    }
    client.send(SessionRequest::Stop).await;
    host.await.unwrap().unwrap();
    relayed.await.unwrap().unwrap();
}

#[tokio::test]
async fn ordinary_host_replies_stream_before_the_line_ends_and_can_exceed_the_input_limit() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let dir = tempfile::tempdir().unwrap();
    let listener = tokio::net::UnixListener::bind(dir.path().join("s1.sock")).unwrap();
    let release = Arc::new(tokio::sync::Notify::new());
    let released = release.clone();
    let host = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let (read, mut write) = stream.into_split();
        let mut lines = BufReader::new(read).lines();
        lines.next_line().await.unwrap().unwrap();
        write
            .write_all(b"\x1e{\"op\":\"host_attached\",\"version\":1,\"max_entry\":1024}\n")
            .await
            .unwrap();
        lines.next_line().await.unwrap().unwrap();
        let prefix = format!(
            "{{\"op\":\"hello\",\"acp\":{{\"protocol\":2,\"sdk\":\"{}",
            "x".repeat(8192)
        );
        write.write_all(prefix.as_bytes()).await.unwrap();
        released.notified().await;
        write.write_all(b"\"},\"session\":\"kept\"}\n{\"op\":\"caught_up\",\"last\":0}\n\x1e{\"op\":\"host_accepted\",\"delivery\":1}\n").await.unwrap();
    });
    let (_connection, mut client, relayed) = linked_to_host(dir.path()).await;
    client.send(SessionRequest::Subscribe { from: 1 }).await;
    let prefix = tokio::time::timeout(Duration::from_secs(2), client.stream.recv())
        .await
        .expect("the unfinished reply must stream")
        .unwrap()
        .unwrap();
    assert!(!prefix.contains(&b'\n'));
    client.read.extend(client.lines.push(&prefix));
    release.notify_one();
    assert!(matches!(client.reply().await,SessionReply::Hello {acp,..} if acp.sdk.len()==8192));
    assert!(matches!(
        client.reply().await,
        SessionReply::CaughtUp { .. }
    ));
    host.await.unwrap();
    relayed.await.unwrap().unwrap();
}

#[tokio::test]
async fn archived_readers_hide_an_uncommitted_opening_without_rewriting_its_log() {
    use adroit_protocol::session::{Entry, host::Opening};
    for committed in [None, Some(2)] {
        let dir = tempfile::tempdir().unwrap();
        let first = line(&Entry {
            seq: 1,
            at: 1,
            acp: json!({"text":"cached"}),
        })
        .unwrap();
        let second = line(&Entry {
            seq: 2,
            at: 2,
            acp: json!({"text":"startup"}),
        })
        .unwrap();
        let bytes = [first.as_slice(), second.as_slice()].concat();
        std::fs::write(dir.path().join("s1.jsonl"), &bytes).unwrap();
        std::fs::write(dir.path().join("s1.sock"), "stale socket").unwrap();
        std::fs::write(dir.path().join("s1.host.json"), json!({"hello":{"op":"hello","acp":{"protocol":2,"sdk":"test"},"session":"native"},"initialized":{"protocolVersion":2}}).to_string()).unwrap();
        let opening = Opening {
            version: 1,
            anchor: 1,
            bytes: first.len() as u64,
            last: 1,
            completed: 1,
            committed,
        };
        std::fs::write(
            dir.path().join("s1.opening.json"),
            serde_json::to_vec(&opening).unwrap(),
        )
        .unwrap();
        let (_connection, mut client, relayed) = linked_to_host(dir.path()).await;
        client.send(SessionRequest::Subscribe { from: 1 }).await;
        assert!(matches!(
            client.reply().await,
            SessionReply::Hello {
                read_only: true,
                ..
            }
        ));
        assert!(matches!(client.reply().await, SessionReply::Entry(entry) if entry.seq == 1));
        if committed.is_some() {
            assert!(matches!(client.reply().await, SessionReply::Entry(entry) if entry.seq == 2));
        }
        assert!(
            matches!(client.reply().await, SessionReply::CaughtUp { last } if last == committed.unwrap_or(1))
        );
        client.send(SessionRequest::Stop).await;
        relayed.await.unwrap().unwrap();
        assert_eq!(std::fs::read(dir.path().join("s1.jsonl")).unwrap(), bytes);
    }
}

#[tokio::test]
async fn a_relay_fences_prior_input_and_keeps_new_input_until_the_host_resumes() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let dir = tempfile::tempdir().unwrap();
    let listener = tokio::net::UnixListener::bind(dir.path().join("s1.sock")).unwrap();
    let (fenced, boundary) = tokio::sync::oneshot::channel();
    let (resume, resumed) = tokio::sync::oneshot::channel();
    let host = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let (read, mut write) = stream.into_split();
        let mut lines = BufReader::new(read).lines();
        let attachment: serde_json::Value =
            serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(attachment["fence"], true);
        write
            .write_all(b"\x1e{\"op\":\"host_attached\",\"version\":1,\"max_entry\":1024}\n")
            .await
            .unwrap();
        let first: serde_json::Value =
            serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(first["delivery"], 1);
        write.write_all(b"\x1e{\"op\":\"host_accepted\",\"delivery\":1}\n\x1e{\"op\":\"host_pause\",\"epoch\":17}\n").await.unwrap();
        let fence: serde_json::Value =
            serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(fence, json!({"op":"host_fence","epoch":17}));
        fenced.send(()).unwrap();
        resumed.await.unwrap();
        // The input was submitted while paused. It cannot pass its fence.
        assert!(
            tokio::time::timeout(Duration::from_millis(100), lines.next_line())
                .await
                .is_err()
        );
        write
            .write_all(b"\x1e{\"op\":\"host_resume\",\"epoch\":17}\n")
            .await
            .unwrap();
        let second: serde_json::Value =
            serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(
            second,
            json!({"op":"host_forward","delivery":2,"request":{"op":"status"}})
        );
        write.write_all(b"{\"op\":\"status\",\"waiting\":false,\"last\":0}\n\x1e{\"op\":\"host_accepted\",\"delivery\":2}\n").await.unwrap();
    });
    let (_connection, mut client, relayed) = linked_to_host(dir.path()).await;
    client
        .stream
        .send(b"{\"op\":\"status\"}\n{\"op\":")
        .await
        .unwrap();
    tokio::time::timeout(Duration::from_secs(5), boundary)
        .await
        .unwrap()
        .unwrap();
    client.stream.send(b"\"status\"}\n").await.unwrap();
    resume.send(()).unwrap();
    assert!(matches!(client.reply().await, SessionReply::Status { .. }));
    host.await.unwrap();
    relayed.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_relay_refuses_nested_pauses_and_unmatched_resumes() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    for controls in [
        "\x1e{\"op\":\"host_pause\",\"epoch\":1}\n\x1e{\"op\":\"host_pause\",\"epoch\":2}\n",
        "\x1e{\"op\":\"host_pause\",\"epoch\":1}\n\x1e{\"op\":\"host_resume\",\"epoch\":2}\n",
        "\x1e{\"op\":\"host_resume\",\"epoch\":1}\n",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let listener = tokio::net::UnixListener::bind(dir.path().join("s1.sock")).unwrap();
        let host = tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let (read, mut write) = stream.into_split();
            let mut lines = BufReader::new(read).lines();
            lines.next_line().await.unwrap().unwrap();
            write
                .write_all(b"\x1e{\"op\":\"host_attached\",\"version\":1,\"max_entry\":1024}\n")
                .await
                .unwrap();
            write.write_all(controls.as_bytes()).await.unwrap();
            // Keep the connection alive until the relay refuses the controls.
            while lines.next_line().await.unwrap().is_some() {}
        });
        let (_connection, mut client, relayed) = linked_to_host(dir.path()).await;
        assert!(
            tokio::time::timeout(Duration::from_secs(5), client.stream.recv())
                .await
                .unwrap()
                .is_err()
        );
        assert!(
            tokio::time::timeout(Duration::from_secs(5), relayed)
                .await
                .unwrap()
                .unwrap()
                .is_err()
        );
        host.await.unwrap();
    }
}

#[tokio::test]
async fn resetting_a_paused_client_closes_the_relay_without_a_host_resume() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let dir = tempfile::tempdir().unwrap();
    let listener = tokio::net::UnixListener::bind(dir.path().join("s1.sock")).unwrap();
    let (fenced, boundary) = tokio::sync::oneshot::channel();
    let host = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let (read, mut write) = stream.into_split();
        let mut lines = BufReader::new(read).lines();
        lines.next_line().await.unwrap().unwrap();
        write.write_all(b"\x1e{\"op\":\"host_attached\",\"version\":1,\"max_entry\":1024}\n\x1e{\"op\":\"host_pause\",\"epoch\":1}\n").await.unwrap();
        let fence: serde_json::Value =
            serde_json::from_str(&lines.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(fence["op"], "host_fence");
        fenced.send(()).unwrap();
        assert!(
            lines.next_line().await.unwrap().is_none(),
            "no input may follow the reset"
        );
    });
    let (_connection, client, relayed) = linked_to_host(dir.path()).await;
    boundary.await.unwrap();
    client.send(SessionRequest::Status).await;
    client.stream.reset("cancelled");
    assert!(
        tokio::time::timeout(Duration::from_secs(5), relayed)
            .await
            .unwrap()
            .unwrap()
            .is_err()
    );
    host.await.unwrap();
}

#[tokio::test]
async fn fencing_a_blocked_write_does_not_block_host_output() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let dir = tempfile::tempdir().unwrap();
    let listener = tokio::net::UnixListener::bind(dir.path().join("s1.sock")).unwrap();
    let host = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let (read, mut write) = stream.into_split();
        let mut read = BufReader::new(read);
        let mut line = String::new();
        read.read_line(&mut line).await.unwrap();
        write
            .write_all(b"\x1e{\"op\":\"host_attached\",\"version\":1,\"max_entry\":4194304}\n")
            .await
            .unwrap();
        // A large client write is now in flight, beyond the socket's capacity.
        assert!(!read.fill_buf().await.unwrap().is_empty());
        write
            .write_all(b"\x1e{\"op\":\"host_pause\",\"epoch\":1}\n")
            .await
            .unwrap();
        let reply = json!({"op":"status","waiting":false,"last":0,"pad":"x".repeat(2 << 20)});
        write
            .write_all(&adroit_protocol::session::line(&reply).unwrap())
            .await
            .unwrap();
        line.clear();
        read.read_line(&mut line).await.unwrap();
        let forwarded: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(forwarded["delivery"], 1);
        line.clear();
        read.read_line(&mut line).await.unwrap();
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&line).unwrap(),
            json!({"op":"host_fence","epoch":1})
        );
        write.write_all(b"\x1e{\"op\":\"host_accepted\",\"delivery\":1}\n\x1e{\"op\":\"host_resume\",\"epoch\":1}\n").await.unwrap();
    });
    let (_connection, mut client, relayed) = linked_to_host(dir.path()).await;
    client
        .send(SessionRequest::Acp {
            acp: json!({"method":"note","params":{"pad":"x".repeat(2 << 20)}}),
        })
        .await;
    assert!(matches!(client.reply().await, SessionReply::Status { .. }));
    tokio::time::timeout(Duration::from_secs(5), host)
        .await
        .unwrap()
        .unwrap();
    relayed.await.unwrap().unwrap();
}

#[tokio::test]
async fn a_pause_after_client_input_ends_does_not_discard_the_remaining_replies() {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    let dir = tempfile::tempdir().unwrap();
    let listener = tokio::net::UnixListener::bind(dir.path().join("s1.sock")).unwrap();
    let host = tokio::spawn(async move {
        let (stream, _) = listener.accept().await.unwrap();
        let (read, mut write) = stream.into_split();
        let mut lines = BufReader::new(read).lines();
        lines.next_line().await.unwrap().unwrap();
        write
            .write_all(b"\x1e{\"op\":\"host_attached\",\"version\":1,\"max_entry\":1024}\n")
            .await
            .unwrap();
        lines.next_line().await.unwrap().unwrap();
        assert!(lines.next_line().await.unwrap().is_none());
        write
            .write_all(b"\x1e{\"op\":\"host_pause\",\"epoch\":1}\n")
            .await
            .unwrap();
        // Give the fence writer a chance to observe the half-close first.
        tokio::time::sleep(Duration::from_millis(50)).await;
        write.write_all(b"{\"op\":\"status\",\"waiting\":false,\"last\":0}\n\x1e{\"op\":\"host_accepted\",\"delivery\":1}\n").await.unwrap();
    });
    let (_connection, mut client, relayed) = linked_to_host(dir.path()).await;
    client.send(SessionRequest::Status).await;
    client.stream.finish();
    assert!(matches!(client.reply().await, SessionReply::Status { .. }));
    host.await.unwrap();
    relayed.await.unwrap().unwrap();
}
