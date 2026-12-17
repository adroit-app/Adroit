use std::sync::Mutex;

use tokio::io::DuplexStream;

use super::*;
use crate::{byte_stream, respond};

#[derive(Default)]
struct Enrolled(Mutex<Vec<(Fingerprint, String)>>);

impl Peers for Enrolled {
    fn knows(&self, client: &Fingerprint) -> bool {
        self.0
            .lock()
            .unwrap()
            .iter()
            .any(|(known, _)| known == client)
    }

    fn enroll(&self, client: Fingerprint, name: &str) -> std::io::Result<()> {
        self.0.lock().unwrap().push((client, name.into()));
        Ok(())
    }
}

struct Server {
    identity: Identity,
    enrolled: Arc<Enrolled>,
    pairing: Arc<Pairing>,
}

fn server() -> Server {
    let identity = Identity::generate();
    let enrolled = Arc::new(Enrolled::default());
    let pairing = Arc::new(Pairing::new(identity.fingerprint(), enrolled.clone()));
    Server {
        identity,
        enrolled,
        pairing,
    }
}

/// Answers one pairing link on `far` and serves it.
fn serving(
    server: &Server,
    far: DuplexStream,
) -> tokio::task::JoinHandle<Result<Fingerprint, PairError>> {
    let identity = server.identity.clone();
    let pairing = server.pairing.clone();
    tokio::spawn(async move {
        let (read, write) = byte_stream(far);
        let (secure, want) = respond(read, write, &identity).await?;
        assert_eq!(want, Want::Pair);
        pairing.serve(secure).await
    })
}

fn asking(
    client: &Identity,
    near: DuplexStream,
    code: &PairingCode,
) -> tokio::task::JoinHandle<Result<Fingerprint, PairError>> {
    let (client, code) = (client.clone(), code.clone());
    tokio::spawn(async move {
        let (read, write) = byte_stream(near);
        pair(read, write, &client, "laptop", &code, || {}).await
    })
}

async fn waiting(pairing: &Pairing) -> Request {
    for _ in 0..500 {
        if let Some(request) = pairing.requests().pop() {
            return request;
        }
        tokio::time::sleep(Duration::from_millis(2)).await;
    }
    panic!("no request arrived");
}

#[test]
fn a_code_is_six_digits_and_reads_back_with_or_without_separators() {
    let code = PairingCode::generate();
    let shown = code.to_string();
    assert_eq!(shown.len(), 7, "{shown}");
    assert_eq!(shown.parse::<PairingCode>().unwrap(), code);
    let digits: String = shown.chars().filter(char::is_ascii_digit).collect();
    assert_eq!(digits.len(), 6);
    assert_eq!(digits.parse::<PairingCode>().unwrap(), code);
    assert_eq!(format!(" {digits} ").parse::<PairingCode>().unwrap(), code);
}

#[test]
fn a_code_refuses_anything_but_six_digits() {
    for text in ["", "12345", "1234567", "12a456", "１２３４５６"] {
        assert!(text.parse::<PairingCode>().is_err(), "{text:?}");
    }
}

#[tokio::test]
async fn the_right_code_pairs_both_sides_once() {
    let server = server();
    server.pairing.open(Duration::from_secs(60));
    let client = Identity::generate();
    let code = PairingCode::generate();
    let (near, far) = tokio::io::duplex(64 * 1024);
    let served = serving(&server, far);
    let asked = asking(&client, near, &code);
    let request = waiting(&server.pairing).await;
    assert_eq!(request.name, "laptop");
    assert_eq!(request.client, client.fingerprint());
    let paired = server.pairing.approve(request.id, code).await.unwrap();
    assert_eq!(paired, client.fingerprint());
    assert_eq!(asked.await.unwrap().unwrap(), server.identity.fingerprint());
    assert_eq!(served.await.unwrap().unwrap(), client.fingerprint());
    assert_eq!(
        *server.enrolled.0.lock().unwrap(),
        vec![(client.fingerprint(), "laptop".to_string())]
    );
    assert!(!server.pairing.is_open(), "a success closes pairing");
    assert!(server.pairing.requests().is_empty());
}

#[tokio::test]
async fn a_wrong_code_pairs_neither_side() {
    let server = server();
    server.pairing.open(Duration::from_secs(60));
    let client = Identity::generate();
    let (near, far) = tokio::io::duplex(64 * 1024);
    let served = serving(&server, far);
    let asked = asking(&client, near, &"111-111".parse().unwrap());
    let request = waiting(&server.pairing).await;
    assert!(matches!(
        server
            .pairing
            .approve(request.id, "222-222".parse().unwrap())
            .await,
        Err(PairError::Mismatch)
    ));
    assert!(matches!(asked.await.unwrap(), Err(PairError::Mismatch)));
    assert!(served.await.unwrap().is_err());
    assert!(server.enrolled.0.lock().unwrap().is_empty());
    assert!(server.pairing.requests().is_empty(), "a code is tried once");
}

#[tokio::test]
async fn a_closed_server_refuses_requests() {
    let server = server();
    let client = Identity::generate();
    let (near, far) = tokio::io::duplex(64 * 1024);
    let served = serving(&server, far);
    let asked = asking(&client, near, &PairingCode::generate());
    assert!(matches!(asked.await.unwrap(), Err(PairError::Closed)));
    assert!(matches!(served.await.unwrap(), Err(PairError::Closed)));
}

#[tokio::test]
async fn a_rejected_request_is_refused() {
    let server = server();
    server.pairing.open(Duration::from_secs(60));
    let client = Identity::generate();
    let (near, far) = tokio::io::duplex(64 * 1024);
    let served = serving(&server, far);
    let asked = asking(&client, near, &PairingCode::generate());
    let request = waiting(&server.pairing).await;
    server.pairing.reject(request.id).unwrap();
    assert!(matches!(asked.await.unwrap(), Err(PairError::Refused)));
    assert!(served.await.unwrap().is_err());
    assert!(server.pairing.requests().is_empty());
    assert!(server.pairing.is_open(), "a rejection leaves pairing open");
}

#[tokio::test]
async fn the_client_is_told_once_the_operator_can_see_its_request() {
    let server = server();
    server.pairing.open(Duration::from_secs(60));
    let client = Identity::generate();
    let (near, far) = tokio::io::duplex(64 * 1024);
    let _served = serving(&server, far);
    let (seen, told) = oneshot::channel();
    let _asking = tokio::spawn(async move {
        let (read, write) = byte_stream(near);
        pair(
            read,
            write,
            &client,
            "laptop",
            &PairingCode::generate(),
            || {
                let _ = seen.send(());
            },
        )
        .await
    });
    tokio::time::timeout(Duration::from_secs(5), told)
        .await
        .expect("the client was not told")
        .unwrap();
    assert_eq!(server.pairing.requests().len(), 1);
}

#[tokio::test]
async fn a_client_that_hangs_up_while_waiting_leaves_no_request() {
    let server = server();
    server.pairing.open(Duration::from_secs(60));
    let client = Identity::generate();
    let (near, far) = tokio::io::duplex(64 * 1024);
    let served = serving(&server, far);
    let asked = asking(&client, near, &PairingCode::generate());
    waiting(&server.pairing).await;
    asked.abort();
    let _ = asked.await;
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(5), served)
            .await
            .expect("the server kept waiting")
            .unwrap(),
        Err(PairError::Gone)
    ));
    assert!(server.pairing.requests().is_empty());
}

#[tokio::test]
async fn a_new_request_with_the_same_key_replaces_the_one_waiting() {
    let server = server();
    server.pairing.open(Duration::from_secs(60));
    let client = Identity::generate();
    let (near, far) = tokio::io::duplex(64 * 1024);
    let _first_served = serving(&server, far);
    let first = asking(&client, near, &PairingCode::generate());
    let replaced = waiting(&server.pairing).await;
    let (near, far) = tokio::io::duplex(64 * 1024);
    let _second_served = serving(&server, far);
    let code = PairingCode::generate();
    let second = asking(&client, near, &code);
    assert!(matches!(
        tokio::time::timeout(Duration::from_secs(5), first)
            .await
            .unwrap()
            .unwrap(),
        Err(PairError::Refused)
    ));
    let request = waiting(&server.pairing).await;
    assert_ne!(request.id, replaced.id);
    assert_eq!(server.pairing.requests(), vec![request.clone()]);
    server.pairing.approve(request.id, code).await.unwrap();
    assert!(second.await.unwrap().is_ok());
}

#[tokio::test]
async fn requests_beyond_the_waiting_limit_are_refused() {
    let server = server();
    server.pairing.open(Duration::from_secs(60));
    let mut tasks = Vec::new();
    for _ in 0..MAX_WAITING {
        let (near, far) = tokio::io::duplex(64 * 1024);
        tasks.push(serving(&server, far));
        tasks.push(asking(
            &Identity::generate(),
            near,
            &PairingCode::generate(),
        ));
    }
    for _ in 0..500 {
        if server.pairing.requests().len() == MAX_WAITING {
            break;
        }
        tokio::time::sleep(Duration::from_millis(2)).await;
    }
    assert_eq!(server.pairing.requests().len(), MAX_WAITING);
    let (near, far) = tokio::io::duplex(64 * 1024);
    let served = serving(&server, far);
    let asked = asking(&Identity::generate(), near, &PairingCode::generate());
    assert!(matches!(asked.await.unwrap(), Err(PairError::Busy)));
    assert!(matches!(served.await.unwrap(), Err(PairError::Busy)));
    tasks.iter().for_each(|task| task.abort());
}

/// Answers the client's handshake with a key of its own, starts one toward
/// the server with another, and relays what each says to the other.
#[tokio::test]
async fn a_relay_between_the_machines_cannot_pair_even_with_the_right_code() {
    let server = server();
    server.pairing.open(Duration::from_secs(60));
    let client = Identity::generate();
    let relay = Identity::generate();
    let code = PairingCode::generate();

    let (client_near, relay_far) = tokio::io::duplex(64 * 1024);
    let (relay_near, server_far) = tokio::io::duplex(64 * 1024);
    let served = serving(&server, server_far);
    let relaying = {
        let relay = relay.clone();
        tokio::spawn(async move {
            let (read, write) = byte_stream(relay_far);
            let (toward_client, _) = respond(read, write, &relay).await?;
            let (read, write) = byte_stream(relay_near);
            let toward_server = initiate(read, write, &relay, None, Want::Pair).await?;
            let (mut client_read, mut client_write) = (toward_client.read, toward_client.write);
            let (mut server_read, mut server_write) = (toward_server.read, toward_server.write);
            let up = async {
                while let Ok(Some(message)) = client_read.recv().await {
                    if server_write.send(&message).await.is_err() {
                        break;
                    }
                }
                let _ = server_write.close().await;
            };
            let down = async {
                while let Ok(Some(message)) = server_read.recv().await {
                    if client_write.send(&message).await.is_err() {
                        break;
                    }
                }
                let _ = client_write.close().await;
            };
            tokio::join!(up, down);
            Ok::<_, Error>(())
        })
    };
    let asked = asking(&client, client_near, &code);
    let request = waiting(&server.pairing).await;
    assert_eq!(
        request.client,
        relay.fingerprint(),
        "the operator sees the relay"
    );
    assert!(matches!(
        server.pairing.approve(request.id, code).await,
        Err(PairError::Mismatch)
    ));
    assert!(asked.await.unwrap().is_err());
    assert!(served.await.unwrap().is_err());
    assert!(server.enrolled.0.lock().unwrap().is_empty());
    relaying.abort();
}

#[tokio::test]
async fn closed_attempts_are_visible_without_a_code_or_a_waiting_request() {
    let server = server();
    let client = Identity::generate();
    for _ in 0..3 {
        let (near, far) = tokio::io::duplex(64 * 1024);
        let served = serving(&server, far);
        let asked = asking(&client, near, &PairingCode::generate());
        assert!(matches!(asked.await.unwrap(), Err(PairError::Closed)));
        assert!(matches!(served.await.unwrap(), Err(PairError::Closed)));
    }
    assert!(server.pairing.requests().is_empty());
    let attempts = server.pairing.attempts();
    assert_eq!(attempts.len(), 1);
    assert_eq!(attempts[0].client, client.fingerprint());
    assert_eq!(attempts[0].name, "laptop");
    server.pairing.open(Duration::from_secs(60));
    assert!(server.pairing.attempts().is_empty());
}

#[tokio::test]
async fn closed_attempts_expire_and_have_a_fixed_limit() {
    let server = server();
    for _ in 0..20 {
        let (near, far) = tokio::io::duplex(64 * 1024);
        let served = serving(&server, far);
        let asked = asking(&Identity::generate(), near, &PairingCode::generate());
        let _ = asked.await.unwrap();
        let _ = served.await.unwrap();
    }
    assert_eq!(server.pairing.attempts().len(), MAX_WAITING);
    for attempt in &mut server.pairing.state.lock().unwrap().attempts {
        attempt.at = Instant::now() - Duration::from_secs(61);
    }
    assert!(server.pairing.attempts().is_empty());
}
