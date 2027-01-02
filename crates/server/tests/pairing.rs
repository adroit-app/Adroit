//! A device pairing with a machine whose user approves it, then linking over
//! TCP.

use std::net::SocketAddr;
use std::path::Path;
use std::time::Duration;

use adroit_link::{
    Connection, Error, Identity, PairError, PairingCode, byte_stream, connect, local, pair,
};
use adroit_protocol::pairing::{PairingReply, PairingRequest};
use adroit_protocol::sessions::{SessionsReply, SessionsRequest};
use adroit_server::environments::Opening;
use adroit_server::serve::{Config, serve};
use tokio::net::{TcpStream, UnixStream};

/// A server listening on the local socket, and on a TCP port and a
/// WebSocket port of its own.
async fn start(state: &Path) -> SocketAddr {
    start_with_web(state).await.0
}

async fn start_with_web(state: &Path) -> (SocketAddr, SocketAddr) {
    let tcp = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let web = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addresses = (tcp.local_addr().unwrap(), web.local_addr().unwrap());
    tokio::spawn(serve(Config {
        default: Opening {
            default_profile: None,
            variables: None,
            profile_source: None,
            profile_settings: None,
            host: vec![],
            agents: Default::default(),
            max_entry: adroit_session_host::run::MAX_ENTRY,
            sessions_kept: std::time::Duration::from_secs(30 * 24 * 60 * 60),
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
        tcp: Some(tcp),
        announce: None,
        web: Some(web),
        sites: None,
        tailscale: Vec::new(),
        page: None,
        service: false,
        installed: None,
    }));
    for _ in 0..250 {
        if state.join(local::SOCKET_FILE).exists() {
            return addresses;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the server never listened");
}

/// This machine's user, linked through the local socket.
async fn operator(state: &Path) -> Connection {
    let stream = UnixStream::connect(state.join(local::SOCKET_FILE))
        .await
        .unwrap();
    let (read, write) = byte_stream(stream);
    connect(
        read,
        write,
        &Identity::generate(),
        local::server_in(state).unwrap(),
    )
    .await
    .unwrap()
}

async fn ask<Reply: serde::de::DeserializeOwned>(
    connection: &Connection,
    stream: &str,
    request: impl serde::Serialize,
) -> Result<Reply, Error> {
    let mut stream = connection.open(stream).unwrap();
    stream
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let message = tokio::time::timeout(Duration::from_secs(10), stream.recv())
        .await
        .expect("an answer in time")?
        .expect("an answer");
    Ok(serde_json::from_slice(&message).unwrap())
}

async fn pairing(operator: &Connection, request: PairingRequest) -> PairingReply {
    ask(operator, "pairing", request).await.unwrap()
}

/// The device asks over TCP to pair with `code`.
fn ask_to_pair(
    address: SocketAddr,
    device: Identity,
    code: PairingCode,
) -> tokio::task::JoinHandle<Result<adroit_link::Fingerprint, PairError>> {
    tokio::spawn(async move {
        let (read, write) = byte_stream(TcpStream::connect(address).await.unwrap());
        pair(read, write, &device, "phone", &code, || {}).await
    })
}

async fn link_over_tcp(
    address: SocketAddr,
    device: &Identity,
    server: adroit_link::Fingerprint,
) -> Result<Connection, Error> {
    let (read, write) = byte_stream(TcpStream::connect(address).await.unwrap());
    connect(read, write, device, server).await
}

/// The id of the first request waiting, once one waits.
async fn waiting(operator: &Connection) -> u64 {
    for _ in 0..250 {
        if let PairingReply::Waiting { requests } = pairing(operator, PairingRequest::Waiting).await
            && let Some(request) = requests.first()
        {
            assert_eq!(request.name, "phone");
            return request.id;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("no request ever waited");
}

#[tokio::test]
async fn a_device_that_has_not_paired_is_refused_over_tcp() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let address = start(&state).await;
    let server = local::server_in(&state).unwrap();

    let linked = link_over_tcp(address, &Identity::generate(), server).await;

    assert!(matches!(linked, Err(Error::Refused(_))));
}

#[tokio::test]
async fn a_device_the_user_approves_links_over_tcp_until_it_is_forgotten() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let address = start(&state).await;
    let server = local::server_in(&state).unwrap();
    let operator = operator(&state).await;
    let device = Identity::generate();
    let code = PairingCode::generate();
    assert_eq!(
        pairing(&operator, PairingRequest::Open { seconds: 60 }).await,
        PairingReply::Done
    );

    let paired = ask_to_pair(address, device.clone(), code.clone());
    let id = waiting(&operator).await;
    assert_eq!(
        pairing(
            &operator,
            PairingRequest::Approve {
                id,
                code: code.to_string()
            }
        )
        .await,
        PairingReply::Paired {
            client: device.fingerprint().to_string()
        }
    );
    assert_eq!(paired.await.unwrap().unwrap(), server);

    let linked = link_over_tcp(address, &device, server).await.unwrap();
    let list: SessionsReply = ask(&linked, "sessions", SessionsRequest::List)
        .await
        .unwrap();
    assert_eq!(
        list,
        SessionsReply::Sessions {
            sessions: vec![],
            folders: vec![]
        }
    );
    let PairingReply::Peers { peers } = pairing(&operator, PairingRequest::Peers).await else {
        panic!("expected the peers");
    };
    // The operator's own link is no device.
    let [phone] = &peers[..] else {
        panic!("expected the phone alone: {peers:?}");
    };
    assert_eq!(phone.client, device.fingerprint().to_string());
    assert_eq!(phone.name, "phone");
    assert!(phone.linked && !phone.yours);
    assert!(phone.paired_ms.is_some() && phone.linked_ms >= phone.paired_ms);
    let PairingReply::Peers { peers } = pairing(&linked, PairingRequest::Peers).await else {
        panic!("expected the peers");
    };
    assert!(peers[0].yours);

    drop(linked);
    tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            match pairing(&operator, PairingRequest::Peers).await {
                PairingReply::Peers { peers } if !peers[0].linked => break,
                _ => tokio::time::sleep(Duration::from_millis(20)).await,
            }
        }
    })
    .await
    .expect("a device that went is no longer linked");

    assert_eq!(
        pairing(
            &operator,
            PairingRequest::Forget {
                client: device.fingerprint().to_string()
            }
        )
        .await,
        PairingReply::Done
    );
    assert!(matches!(
        link_over_tcp(address, &device, server).await,
        Err(Error::Refused(_))
    ));
}

#[tokio::test]
async fn forgetting_a_device_cuts_the_link_it_holds() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let address = start(&state).await;
    let server = local::server_in(&state).unwrap();
    let operator = operator(&state).await;
    let device = Identity::generate();
    let code = PairingCode::generate();
    pairing(&operator, PairingRequest::Open { seconds: 60 }).await;
    let paired = ask_to_pair(address, device.clone(), code.clone());
    let id = waiting(&operator).await;
    pairing(
        &operator,
        PairingRequest::Approve {
            id,
            code: code.to_string(),
        },
    )
    .await;
    paired.await.unwrap().unwrap();
    let linked = link_over_tcp(address, &device, server).await.unwrap();

    pairing(
        &operator,
        PairingRequest::Forget {
            client: device.fingerprint().to_string(),
        },
    )
    .await;

    tokio::time::timeout(Duration::from_secs(10), linked.closed())
        .await
        .expect("the forgotten device's link closes");
    // The operator's own link stays.
    let _: SessionsReply = ask(&operator, "sessions", SessionsRequest::List)
        .await
        .unwrap();
}

#[tokio::test]
async fn a_paired_device_can_pair_another_device() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let address = start(&state).await;
    let server = local::server_in(&state).unwrap();
    let operator = operator(&state).await;
    let device = Identity::generate();
    let code = PairingCode::generate();
    pairing(&operator, PairingRequest::Open { seconds: 60 }).await;
    let paired = ask_to_pair(address, device.clone(), code.clone());
    let id = waiting(&operator).await;
    pairing(
        &operator,
        PairingRequest::Approve {
            id,
            code: code.to_string(),
        },
    )
    .await;
    paired.await.unwrap().unwrap();
    let linked = link_over_tcp(address, &device, server).await.unwrap();

    let opened =
        ask::<PairingReply>(&linked, "pairing", PairingRequest::Open { seconds: 60 }).await;

    assert_eq!(opened.unwrap(), PairingReply::Done);
    let second = Identity::generate();
    let code = PairingCode::generate();
    let paired = ask_to_pair(address, second.clone(), code.clone());
    let id = waiting(&linked).await;
    assert!(matches!(
        pairing(
            &linked,
            PairingRequest::Approve {
                id,
                code: code.to_string()
            }
        )
        .await,
        PairingReply::Paired { .. }
    ));
    paired.await.unwrap().unwrap();
    assert!(link_over_tcp(address, &second, server).await.is_ok());
}

#[tokio::test]
async fn a_wrong_code_pairs_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let address = start(&state).await;
    let operator = operator(&state).await;
    pairing(&operator, PairingRequest::Open { seconds: 60 }).await;
    let paired = ask_to_pair(address, Identity::generate(), "111-111".parse().unwrap());
    let id = waiting(&operator).await;

    let reply = pairing(
        &operator,
        PairingRequest::Approve {
            id,
            code: "222-222".into(),
        },
    )
    .await;

    assert!(matches!(reply, PairingReply::Refused { .. }), "{reply:?}");
    assert!(paired.await.unwrap().is_err());
    let PairingReply::Peers { peers } = pairing(&operator, PairingRequest::Peers).await else {
        panic!("expected the peers");
    };
    assert!(peers.iter().all(|peer| peer.name != "phone"));
}

#[tokio::test]
async fn with_pairing_closed_a_device_is_told_so() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let address = start(&state).await;

    let paired = ask_to_pair(address, Identity::generate(), PairingCode::generate());

    assert!(matches!(paired.await.unwrap(), Err(PairError::Closed)));
}

async fn link_over_web_socket(
    address: SocketAddr,
    device: &Identity,
    server: adroit_link::Fingerprint,
) -> Result<Connection, Error> {
    let (socket, _) = tokio_tungstenite::connect_async(format!("ws://{address}"))
        .await
        .unwrap();
    let (read, write) = adroit_link::web_socket(socket);
    connect(read, write, device, server).await
}

#[tokio::test]
async fn a_paired_device_links_over_a_web_socket_as_a_browser_does() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let (address, web) = start_with_web(&state).await;
    let server = local::server_in(&state).unwrap();
    let operator = operator(&state).await;
    let device = Identity::generate();
    let code = PairingCode::generate();
    pairing(&operator, PairingRequest::Open { seconds: 60 }).await;
    let paired = ask_to_pair(address, device.clone(), code.clone());
    let id = waiting(&operator).await;
    pairing(
        &operator,
        PairingRequest::Approve {
            id,
            code: code.to_string(),
        },
    )
    .await;
    paired.await.unwrap().unwrap();

    let linked = link_over_web_socket(web, &device, server).await.unwrap();

    let list: SessionsReply = ask(&linked, "sessions", SessionsRequest::List)
        .await
        .unwrap();
    assert_eq!(
        list,
        SessionsReply::Sessions {
            sessions: vec![],
            folders: vec![]
        }
    );
}

#[tokio::test]
async fn a_device_that_has_not_paired_is_refused_over_a_web_socket() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let (_, web) = start_with_web(&state).await;
    let server = local::server_in(&state).unwrap();

    let linked = link_over_web_socket(web, &Identity::generate(), server).await;

    assert!(matches!(linked, Err(Error::Refused(_))));
}
