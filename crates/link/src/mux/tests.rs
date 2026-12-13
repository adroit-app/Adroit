use std::time::Duration;

use super::*;
use crate::{Identity, Want, byte_stream, initiate, respond};

async fn linked() -> (Connection, Connection) {
    let client = Identity::generate();
    let server = Identity::generate();
    let (a, b) = tokio::io::duplex(1 << 20);
    let (ar, aw) = byte_stream(a);
    let (br, bw) = byte_stream(b);
    let (secure_client, served) = tokio::join!(
        initiate(ar, aw, &client, Some(server.fingerprint()), Want::Link),
        respond(br, bw, &server),
    );
    (
        Connection::new(secure_client.unwrap(), Role::Client),
        Connection::new(served.unwrap().0, Role::Server),
    )
}

async fn soon<T>(future: impl std::future::Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(10), future)
        .await
        .expect("in time")
}

#[tokio::test]
async fn a_stream_opened_on_one_side_is_accepted_by_its_name_on_the_other() {
    let (client, mut server) = linked().await;
    let mut ours = client.open("control").unwrap();
    ours.send(b"hello").await.unwrap();
    let mut theirs = soon(server.accept()).await.unwrap();
    assert_eq!(theirs.name(), "control");
    assert_eq!(soon(theirs.recv()).await.unwrap().unwrap(), b"hello");
    theirs.send(b"welcome").await.unwrap();
    theirs.finish();
    assert_eq!(soon(ours.recv()).await.unwrap().unwrap(), b"welcome");
    assert_eq!(soon(ours.recv()).await.unwrap(), None);
}

#[tokio::test]
async fn both_sides_may_open_streams_at_once() {
    let (mut client, mut server) = linked().await;
    let from_client = client.open("session/1").unwrap();
    let from_server = server.open("terminal/1").unwrap();
    from_client.send(b"a").await.unwrap();
    from_server.send(b"b").await.unwrap();
    let mut at_server = soon(server.accept()).await.unwrap();
    let mut at_client = soon(client.accept()).await.unwrap();
    assert_eq!(at_server.name(), "session/1");
    assert_eq!(at_client.name(), "terminal/1");
    assert_eq!(soon(at_server.recv()).await.unwrap().unwrap(), b"a");
    assert_eq!(soon(at_client.recv()).await.unwrap().unwrap(), b"b");
}

#[tokio::test]
async fn a_message_longer_than_one_encrypted_message_arrives_whole() {
    let (client, mut server) = linked().await;
    let long: Vec<u8> = (0..300_000u32).map(|n| n as u8).collect();
    let ours = client.open("workspace").unwrap();
    ours.send(&long).await.unwrap();
    ours.send(b"after").await.unwrap();
    let mut theirs = soon(server.accept()).await.unwrap();
    assert_eq!(soon(theirs.recv()).await.unwrap().unwrap(), long);
    assert_eq!(soon(theirs.recv()).await.unwrap().unwrap(), b"after");
}

#[tokio::test]
async fn a_message_longer_than_a_stream_carries_is_refused() {
    let (client, _server) = linked().await;
    let ours = client.open("file").unwrap();
    assert!(matches!(
        ours.send(vec![0; MAX_MESSAGE + 1]).await,
        Err(Error::TooLarge)
    ));
}

#[tokio::test]
async fn a_stream_whose_reader_falls_behind_holds_up_no_other() {
    let (client, mut server) = linked().await;
    let stalled = Arc::new(client.open("stalled").unwrap());
    stalled.send(vec![1; MAX_MESSAGE]).await.unwrap();
    let mut stalled_there = soon(server.accept()).await.unwrap();

    // The rest of the window holds less than another megabyte, so this waits
    // until the reader takes the first message.
    let blocked = {
        let stalled = stalled.clone();
        tokio::spawn(async move { stalled.send(vec![2; 1 << 20]).await })
    };
    tokio::time::sleep(Duration::from_millis(200)).await;
    assert!(!blocked.is_finished());

    let moving = client.open("moving").unwrap();
    moving.send(b"through").await.unwrap();
    let mut moving_there = soon(server.accept()).await.unwrap();
    assert_eq!(
        soon(moving_there.recv()).await.unwrap().unwrap(),
        b"through"
    );

    assert_eq!(
        soon(stalled_there.recv()).await.unwrap().unwrap().len(),
        MAX_MESSAGE
    );
    soon(blocked).await.unwrap().unwrap();
    assert_eq!(
        soon(stalled_there.recv()).await.unwrap().unwrap().len(),
        1 << 20
    );
}

#[tokio::test]
async fn a_message_given_up_halfway_resets_the_stream() {
    let (client, mut server) = linked().await;
    let ours = client.open("halfway").unwrap();
    ours.send(vec![1; MAX_MESSAGE]).await.unwrap();
    let given_up =
        tokio::time::timeout(Duration::from_millis(200), ours.send(vec![2; 2 << 20])).await;
    assert!(given_up.is_err());
    let mut theirs = soon(server.accept()).await.unwrap();
    assert_eq!(
        soon(theirs.recv()).await.unwrap().unwrap().len(),
        MAX_MESSAGE
    );
    assert!(matches!(soon(theirs.recv()).await, Err(Error::Reset(_))));
    assert!(matches!(ours.send(b"after").await, Err(Error::Reset(_))));
}

#[tokio::test]
async fn finishing_a_stream_wakes_a_send_waiting_for_credit() {
    let (client, _server) = linked().await;
    let (sender, _receiver) = client.open("finished").unwrap().split();
    sender.send(vec![1; MAX_MESSAGE]).await.unwrap();
    let waiting = {
        let sender = sender.clone();
        tokio::spawn(async move { sender.send(vec![2; 2 << 20]).await })
    };
    tokio::time::sleep(Duration::from_millis(100)).await;
    sender.finish();
    assert!(soon(waiting).await.unwrap().is_err());
}

/// A peer that writes frames by hand, for what a well-behaved one never sends.
async fn raw_peer() -> (
    Connection,
    crate::SecureWrite<impl WireWrite>,
    crate::SecureRead<impl WireRead>,
) {
    raw_peer_with(Limits::default(), 1 << 20).await
}

/// A raw peer whose transport holds `buffer` bytes each way.
async fn raw_peer_with(
    limits: Limits,
    buffer: usize,
) -> (
    Connection,
    crate::SecureWrite<impl WireWrite>,
    crate::SecureRead<impl WireRead>,
) {
    let client = Identity::generate();
    let server = Identity::generate();
    let (a, b) = tokio::io::duplex(buffer);
    let (ar, aw) = byte_stream(a);
    let (br, bw) = byte_stream(b);
    let (secure_client, served) = tokio::join!(
        initiate(ar, aw, &client, Some(server.fingerprint()), Want::Link),
        respond(br, bw, &server),
    );
    let raw = secure_client.unwrap();
    (
        Connection::with_limits(served.unwrap().0, Role::Server, limits),
        raw.write,
        raw.read,
    )
}

#[tokio::test]
async fn a_send_to_a_peer_that_reads_nothing_waits_once_the_queue_is_full() {
    let (server, _write, _read) = raw_peer_with(Limits { queued: 64 << 10 }, 1 << 20).await;
    let stream = server.open("s").unwrap();

    let sent = tokio::time::timeout(Duration::from_secs(1), stream.send(vec![0; 4 << 20])).await;

    assert!(sent.is_err(), "the send was queued whole");
    let closed = tokio::time::timeout(Duration::from_millis(100), server.closed()).await;
    assert!(
        closed.is_err(),
        "a send that waits does not close the link: {closed:?}"
    );
}

#[tokio::test]
async fn a_peer_that_reads_nothing_while_its_frames_are_answered_has_the_link_closed() {
    let (server, mut write, _read) = raw_peer_with(Limits { queued: 64 << 10 }, 16 << 10).await;

    // Each open past the most a peer may have open is answered with a reset;
    // the flood ends once the transport is gone, the connection still held.
    soon(async {
        for n in 0.. {
            let frame = Frame::Open {
                id: 2 * n + 1,
                name: "s".into(),
            };
            if write.send(&frame.encode()).await.is_err() {
                return;
            }
        }
    })
    .await;

    assert!(!soon(server.closed()).await.is_empty());
}

#[tokio::test]
async fn a_peer_that_opens_an_id_again_breaks_the_link() {
    let (server, mut write, _read) = raw_peer().await;
    for frame in [
        Frame::Open {
            id: 1,
            name: "a".into(),
        },
        Frame::Reset {
            id: 1,
            reason: "x".into(),
        },
        Frame::Open {
            id: 1,
            name: "b".into(),
        },
    ] {
        write.send(&frame.encode()).await.unwrap();
    }
    soon(server.closed()).await;
}

#[tokio::test]
async fn a_peer_that_opens_too_many_streams_has_the_next_reset() {
    let (mut server, mut write, mut read) = raw_peer().await;
    for n in 0..=MAX_STREAMS as u32 {
        let frame = Frame::Open {
            id: 2 * n + 1,
            name: format!("s{n}"),
        };
        write.send(&frame.encode()).await.unwrap();
    }
    let mut accepted = Vec::new();
    for _ in 0..MAX_STREAMS {
        accepted.push(soon(server.accept()).await.unwrap());
    }
    let refused = Frame::decode(&soon(read.recv()).await.unwrap().unwrap()).unwrap();
    assert_eq!(
        refused,
        Frame::Reset {
            id: 2 * MAX_STREAMS as u32 + 1,
            reason: "too many streams".into()
        }
    );
}

#[tokio::test]
async fn empty_frames_take_from_the_window_too() {
    let (mut server, mut write, mut read) = raw_peer().await;
    write
        .send(
            &Frame::Open {
                id: 1,
                name: "empty".into(),
            }
            .encode(),
        )
        .await
        .unwrap();
    for _ in 0..3 {
        let frame = Frame::Data {
            id: 1,
            last: true,
            bytes: Vec::new(),
        };
        write.send(&frame.encode()).await.unwrap();
    }
    let mut stream = soon(server.accept()).await.unwrap();
    for _ in 0..3 {
        assert_eq!(soon(stream.recv()).await.unwrap().unwrap(), b"");
        let credit = Frame::decode(&soon(read.recv()).await.unwrap().unwrap()).unwrap();
        assert_eq!(credit, Frame::Credit { id: 1, credit: 1 });
    }
}

#[tokio::test]
async fn a_reset_stream_fails_on_the_other_side() {
    let (client, mut server) = linked().await;
    let ours = client.open("session/2").unwrap();
    ours.send(b"x").await.unwrap();
    let mut theirs = soon(server.accept()).await.unwrap();
    assert_eq!(soon(theirs.recv()).await.unwrap().unwrap(), b"x");
    ours.reset("gone");
    assert!(matches!(soon(theirs.recv()).await, Err(Error::Reset(reason)) if reason == "gone"));
    assert!(matches!(ours.send(b"y").await, Err(Error::Reset(_))));
}

#[tokio::test]
async fn a_stream_dropped_unfinished_ends_on_the_other_side() {
    let (client, mut server) = linked().await;
    let ours = client.open("short").unwrap();
    ours.send(b"only").await.unwrap();
    drop(ours);
    let mut theirs = soon(server.accept()).await.unwrap();
    assert_eq!(soon(theirs.recv()).await.unwrap().unwrap(), b"only");
    assert_eq!(soon(theirs.recv()).await.unwrap(), None);
}

#[tokio::test]
async fn a_closed_link_fails_its_streams_and_accepts_no_more() {
    let (client, mut server) = linked().await;
    let ours = client.open("control").unwrap();
    ours.send(b"x").await.unwrap();
    let mut theirs = soon(server.accept()).await.unwrap();
    assert_eq!(soon(theirs.recv()).await.unwrap().unwrap(), b"x");
    drop(client);
    assert!(matches!(soon(theirs.recv()).await, Err(Error::Closed)));
    assert!(soon(server.accept()).await.is_none());
    assert!(matches!(ours.send(b"y").await, Err(Error::Closed)));
}

#[test]
fn every_frame_reads_back_as_it_was_written() {
    for frame in [
        Frame::Open {
            id: 1,
            name: "session/abc".into(),
        },
        Frame::Data {
            id: 3,
            last: true,
            bytes: b"payload".to_vec(),
        },
        Frame::Data {
            id: 3,
            last: false,
            bytes: Vec::new(),
        },
        Frame::End { id: 2 },
        Frame::Reset {
            id: 4,
            reason: "no such session".into(),
        },
        Frame::Credit {
            id: 5,
            credit: 65536,
        },
    ] {
        assert_eq!(Frame::decode(&frame.encode()).unwrap(), frame);
    }
}

#[test]
fn frames_that_do_not_read_are_refused() {
    for bytes in [
        &[][..],
        &[OPEN, 0, 0, 0][..],
        &[OPEN, 0, 0, 0, 0, b'x'][..],
        &[OPEN, 0, 0, 0, 1][..],
        &[DATA, 0, 0, 0, 1][..],
        &[DATA, 0, 0, 0, 1, 2][..],
        &[END, 0, 0, 0, 1, 0][..],
        &[CREDIT, 0, 0, 0, 1, 0, 0][..],
        &[9, 0, 0, 0, 1][..],
    ] {
        assert!(Frame::decode(bytes).is_err(), "{bytes:?}");
    }
}

#[tokio::test]
async fn streams_reset_before_they_are_accepted_still_count_toward_the_limit() {
    let (_server, mut write, mut read) = raw_peer().await;
    for n in 0..=MAX_STREAMS as u32 {
        let id = 2 * n + 1;
        for frame in [
            Frame::Open {
                id,
                name: format!("s{n}"),
            },
            Frame::Reset {
                id,
                reason: "gone".into(),
            },
        ] {
            write.send(&frame.encode()).await.unwrap();
        }
    }
    let refused = Frame::decode(&soon(read.recv()).await.unwrap().unwrap()).unwrap();
    assert_eq!(
        refused,
        Frame::Reset {
            id: 2 * MAX_STREAMS as u32 + 1,
            reason: "too many streams".into()
        }
    );
}

#[tokio::test]
async fn a_connection_dropped_off_the_runtime_still_sends_what_was_queued() {
    let (client, mut server) = linked().await;
    let ours = client.open("control").unwrap();
    ours.send(b"last words").await.unwrap();
    ours.finish();
    drop(ours);
    // As a Swift thread lets go of the last reference to a link.
    std::thread::spawn(move || drop(client)).join().unwrap();
    let mut theirs = soon(server.accept()).await.unwrap();
    assert_eq!(soon(theirs.recv()).await.unwrap().unwrap(), b"last words");
    assert_eq!(soon(theirs.recv()).await.unwrap(), None);
}

#[tokio::test]
async fn closing_a_connection_returns_once_what_was_queued_is_sent() {
    let (client, mut server) = linked().await;
    let ours = client.open("control").unwrap();
    ours.send(b"last words").await.unwrap();
    ours.finish();
    drop(ours);
    soon(client.close()).await;
    let mut theirs = soon(server.accept()).await.unwrap();
    assert_eq!(soon(theirs.recv()).await.unwrap().unwrap(), b"last words");
    assert_eq!(soon(theirs.recv()).await.unwrap(), None);
    assert!(!soon(server.closed()).await.is_empty());
}

#[tokio::test]
async fn closing_a_connection_whose_peer_reads_nothing_returns_after_the_grace() {
    let client = Identity::generate();
    let server = Identity::generate();
    // A pipe so small the peer, never read, soon holds the writer up.
    let (a, b) = tokio::io::duplex(64);
    let (ar, aw) = byte_stream(a);
    let (br, bw) = byte_stream(b);
    let (secure_client, served) = tokio::join!(
        initiate(ar, aw, &client, Some(server.fingerprint()), Want::Link),
        respond(br, bw, &server),
    );
    let client = Connection::new(secure_client.unwrap(), Role::Client);
    let _server = served.unwrap();
    let ours = client.open("control").unwrap();
    ours.send(vec![7; 4096]).await.unwrap();
    drop(ours);
    let started = tokio::time::Instant::now();
    client.close().await;
    assert!(started.elapsed() >= CLOSING);
}

#[tokio::test]
async fn a_sender_observes_reset_without_consuming_queued_client_input() {
    let (client, mut server) = linked().await;
    let ours = client.open("session/s1").unwrap();
    let theirs = soon(server.accept()).await.unwrap();
    let (sender, _receiver) = theirs.split();
    let closing = sender.closing();
    tokio::pin!(closing);
    ours.send(b"queued prompt").await.unwrap();
    assert!(
        tokio::time::timeout(Duration::from_millis(50), &mut closing)
            .await
            .is_err()
    );
    ours.finish();
    assert!(
        tokio::time::timeout(Duration::from_millis(50), &mut closing)
            .await
            .is_err()
    );
    ours.reset("cancelled");
    soon(closing).await;
}
