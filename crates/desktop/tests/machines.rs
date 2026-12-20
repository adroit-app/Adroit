//! The shell pairing and linking with a machine other than its own.

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use adroit_desktop::{link_machine, pair_machine};
use adroit_link::nearby::Found;
use adroit_link::{Accepted, Identity, Origin, PairingCode, PeerFile, Server, byte_stream};
use tokio::net::TcpListener;

/// Another machine's server, and where it links paired devices.
async fn machine(dir: &Path) -> (Arc<Server>, String) {
    let peers = Arc::new(PeerFile::open(dir.join("peers.json")).unwrap());
    let server = Arc::new(Server::new(Identity::generate(), peers));
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap().to_string();
    let serving = server.clone();
    tokio::spawn(async move {
        loop {
            let (stream, _) = listener.accept().await.unwrap();
            let server = serving.clone();
            tokio::spawn(async move {
                let (read, write) = byte_stream(stream);
                if let Ok(Accepted::Link(mut connection)) =
                    server.accept(read, write, Origin::Elsewhere).await
                {
                    while let Some(mut stream) = connection.accept().await {
                        while let Ok(Some(message)) = stream.recv().await {
                            stream.send(message).await.unwrap();
                        }
                    }
                }
            });
        }
    });
    (server, address)
}

#[tokio::test]
async fn a_machine_paired_with_links_this_computer_from_then_on() {
    let there = tempfile::tempdir().unwrap();
    let here = tempfile::tempdir().unwrap();
    let state = here.path().join("state");
    let (server, address) = machine(there.path()).await;
    let key = server.identity().fingerprint().to_string();

    let refused = link_machine(&state, &address, &key, Vec::new)
        .await
        .err()
        .unwrap();
    assert!(refused.contains("refused"), "{refused}");

    server.pairing().open(Duration::from_secs(60));
    let code = PairingCode::generate();
    let (queued, shown) = tokio::sync::oneshot::channel();
    let asking = {
        let (state, address, code) = (state.clone(), address.clone(), code.to_string());
        tokio::spawn(async move {
            pair_machine(&state, &address, &code, Vec::new, || {
                queued.send(()).unwrap()
            })
            .await
        })
    };
    shown.await.unwrap();
    let request = server.pairing().requests().pop().unwrap();
    server.pairing().approve(request.id, code).await.unwrap();
    assert_eq!(asking.await.unwrap().unwrap(), key);

    let link = link_machine(&state, &address, &key, Vec::new)
        .await
        .unwrap();
    let mut stream = link.open("work").unwrap();
    stream.send(b"ping").await.unwrap();
    assert_eq!(stream.recv().await.unwrap().unwrap(), b"ping");
}

#[tokio::test]
async fn a_machine_not_open_to_pairing_says_so_in_the_words_the_page_waits_on() {
    let there = tempfile::tempdir().unwrap();
    let here = tempfile::tempdir().unwrap();
    let (_server, address) = machine(there.path()).await;

    let why = pair_machine(here.path(), &address, "123-456", Vec::new, || {})
        .await
        .unwrap_err();

    assert!(why.contains("not accepting pairing"), "{why}");
}

#[tokio::test]
async fn another_machine_at_the_address_is_not_linked() {
    let there = tempfile::tempdir().unwrap();
    let here = tempfile::tempdir().unwrap();
    let (_server, address) = machine(there.path()).await;
    let expected = Identity::generate().fingerprint().to_string();

    assert!(
        link_machine(here.path(), &address, &expected, Vec::new)
            .await
            .is_err()
    );
}

/// An address of this machine where nothing listens.
async fn nowhere() -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    listener.local_addr().unwrap().to_string()
}

#[tokio::test]
async fn a_machine_that_moved_is_paired_with_and_linked_where_it_is_heard() {
    let there = tempfile::tempdir().unwrap();
    let here = tempfile::tempdir().unwrap();
    let state = here.path().join("state");
    let (server, address) = machine(there.path()).await;
    let key = server.identity().fingerprint();
    let gone = nowhere().await;
    let heard = vec![Found {
        server: key,
        name: "Studio".into(),
        addresses: vec![gone.clone(), address.clone()],
    }];

    let told = heard.clone();
    let refused = link_machine(&state, &gone, &key.to_string(), || told)
        .await
        .err()
        .unwrap();
    assert!(
        refused.contains(&gone) && refused.contains("refused"),
        "{refused}"
    );

    server.pairing().open(Duration::from_secs(60));
    let code = PairingCode::generate();
    let (queued, shown) = tokio::sync::oneshot::channel();
    let asking = {
        let (state, gone, code, told) =
            (state.clone(), gone.clone(), code.to_string(), heard.clone());
        tokio::spawn(async move {
            pair_machine(&state, &gone, &code, || told, || queued.send(()).unwrap()).await
        })
    };
    shown.await.unwrap();
    let request = server.pairing().requests().pop().unwrap();
    server.pairing().approve(request.id, code).await.unwrap();
    assert_eq!(asking.await.unwrap().unwrap(), key.to_string());

    assert!(
        link_machine(&state, &gone, &key.to_string(), || heard)
            .await
            .is_ok()
    );
}

#[tokio::test]
async fn another_machine_heard_is_not_linked_in_its_place() {
    let there = tempfile::tempdir().unwrap();
    let here = tempfile::tempdir().unwrap();
    let (_server, address) = machine(there.path()).await;
    let expected = Identity::generate().fingerprint();
    let heard = vec![Found {
        server: expected,
        name: "Studio".into(),
        addresses: vec![address],
    }];

    assert!(
        link_machine(here.path(), &nowhere().await, &expected.to_string(), || {
            heard
        })
        .await
        .is_err()
    );
}
