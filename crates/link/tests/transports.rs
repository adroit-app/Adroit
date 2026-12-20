//! A server and a client linking over each transport a link runs on.

use std::sync::Arc;
use std::time::Duration;

use adroit_link::{
    Accepted, Connection, Error, Identity, Origin, PairError, PairingCode, PeerFile, Peers, Server,
    byte_stream, connect, pair, web_socket,
};
use tokio::net::{TcpListener, TcpStream};

fn server(dir: &std::path::Path) -> (Arc<Server>, Arc<PeerFile>) {
    let peers = Arc::new(PeerFile::open(dir.join("peers.json")).unwrap());
    let server = Arc::new(Server::new(Identity::generate(), peers.clone()));
    (server, peers)
}

async fn echo_once(mut connection: Connection) {
    let mut stream = connection.accept().await.unwrap();
    while let Ok(Some(message)) = stream.recv().await {
        stream.send(message).await.unwrap();
    }
}

async fn round_trip(connection: &Connection) {
    let mut stream = connection.open("control").unwrap();
    stream.send(b"ping").await.unwrap();
    let answer = tokio::time::timeout(Duration::from_secs(10), stream.recv())
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(answer, b"ping");
}

#[cfg(unix)]
#[tokio::test]
async fn a_client_of_the_same_user_on_the_local_socket_links_with_no_pairing() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let (server, peers) = server(&state);
    adroit_link::local::publish(&state, server.identity()).unwrap();
    let path = state.join("link.sock");
    let listener = tokio::net::UnixListener::bind(&path).unwrap();
    let serving = {
        let server = server.clone();
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let origin = adroit_link::local::origin_of(&stream).unwrap();
            let (read, write) = byte_stream(stream);
            match server.accept(read, write, origin).await {
                Ok(Accepted::Link(connection)) => echo_once(connection).await,
                _ => panic!("not admitted"),
            }
        })
    };
    let client = Identity::generate();
    let known = adroit_link::local::server_in(&state).unwrap();
    let (read, write) = byte_stream(tokio::net::UnixStream::connect(&path).await.unwrap());
    let connection = connect(read, write, &client, known).await.unwrap();
    round_trip(&connection).await;
    // Nothing is kept of it: each such client brings a key of its own.
    assert!(peers.list().is_empty());
    drop(connection);
    serving.await.unwrap();
}

#[tokio::test]
async fn an_unpaired_client_over_tcp_is_refused_then_links_once_paired() {
    let dir = tempfile::tempdir().unwrap();
    let (server, peers) = server(dir.path());
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let serving = {
        let server = server.clone();
        tokio::spawn(async move {
            loop {
                let (stream, _) = listener.accept().await.unwrap();
                let (read, write) = byte_stream(stream);
                match server.accept(read, write, Origin::Elsewhere).await {
                    Ok(Accepted::Link(connection)) => return echo_once(connection).await,
                    Ok(Accepted::Paired(_)) | Err(_) => continue,
                }
            }
        })
    };
    let client = Identity::generate();
    let server_key = server.identity().fingerprint();

    let (read, write) = byte_stream(TcpStream::connect(address).await.unwrap());
    assert!(matches!(
        connect(read, write, &client, server_key).await,
        Err(Error::Refused(_))
    ));
    assert!(!peers.knows(&client.fingerprint()));

    server.pairing().open(Duration::from_secs(60));
    let code = PairingCode::generate();
    let asking = {
        let (client, code) = (client.clone(), code.clone());
        tokio::spawn(async move {
            let (read, write) = byte_stream(TcpStream::connect(address).await.unwrap());
            pair(read, write, &client, "laptop", &code, || {}).await
        })
    };
    let request = loop {
        if let Some(request) = server.pairing().requests().pop() {
            break request;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    };
    server.pairing().approve(request.id, code).await.unwrap();
    let paired: Result<_, PairError> = asking.await.unwrap();
    assert_eq!(paired.unwrap(), server_key);

    let (read, write) = byte_stream(TcpStream::connect(address).await.unwrap());
    let connection = connect(read, write, &client, server_key).await.unwrap();
    round_trip(&connection).await;
    drop(connection);
    serving.await.unwrap();
}

#[tokio::test]
async fn a_known_client_links_over_a_web_socket() {
    let dir = tempfile::tempdir().unwrap();
    let (server, peers) = server(dir.path());
    let client = Identity::generate();
    peers.enroll(client.fingerprint(), "browser").unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let serving = {
        let server = server.clone();
        tokio::spawn(async move {
            let (stream, _) = listener.accept().await.unwrap();
            let socket = tokio_tungstenite::accept_async(stream).await.unwrap();
            let (read, write) = web_socket(socket);
            match server.accept(read, write, Origin::Elsewhere).await {
                Ok(Accepted::Link(connection)) => echo_once(connection).await,
                _ => panic!("not admitted"),
            }
        })
    };
    let stream = TcpStream::connect(address).await.unwrap();
    let (socket, _) = tokio_tungstenite::client_async(format!("ws://{address}/link"), stream)
        .await
        .unwrap();
    let (read, write) = web_socket(socket);
    let connection = connect(read, write, &client, server.identity().fingerprint())
        .await
        .unwrap();
    round_trip(&connection).await;
    drop(connection);
    serving.await.unwrap();
}
