//! Pairing: how a client and a server learn each other's keys from a short
//! code the client shows and the operator types on the server.
//!
//! The client asks over a handshake that wants [`Want::Pair`]; the request
//! waits where the operator sees it. Once the operator types the code, both
//! sides run SPAKE2 on it and prove the shared secret, bound to the
//! handshake's hash and to both keys, so a relay that terminates the
//! handshake toward each side cannot pair even with the right code.

use std::fmt;
#[cfg(feature = "native")]
use std::sync::{Arc, Mutex};
use std::time::Duration;

use hmac::{KeyInit, Mac};
use spake2::{Ed25519Group, Password, Spake2};
#[cfg(feature = "native")]
use tokio::sync::oneshot;
#[cfg(feature = "native")]
use tokio::time::Instant;

#[cfg(feature = "native")]
use crate::Peers;
use crate::{Error, Fingerprint, Identity, Secure, Want, WireRead, WireWrite, initiate};

/// Requests that may wait for the operator at once.
#[cfg(feature = "native")]
pub const MAX_WAITING: usize = 4;

/// How long either side waits for a message once the operator has decided.
const STEP: Duration = Duration::from_secs(10);

const MAX_NAME: usize = 64;
const MAC_LEN: usize = 32;
const CONTEXT: &[u8] = b"adroit-link pair v1";

const HELLO: u8 = 1;
const REPLY: u8 = 2;
const CONFIRM: u8 = 3;
const DONE: u8 = 4;
const REFUSED: u8 = 5;
/// Not refused: the server is not accepting requests now, or has too many
/// waiting. The client may ask again with the same code, since no exchange
/// ran.
const CLOSED: u8 = 6;
const BUSY: u8 = 7;
/// The request waits where the operator sees it.
const QUEUED: u8 = 8;

/// A one-time code of six decimal digits.
#[derive(Clone, PartialEq, Eq)]
pub struct PairingCode(String);

impl PairingCode {
    pub fn generate() -> Self {
        // The largest multiple of a million below 2^32, so every code is
        // equally likely.
        const BOUND: u32 = 4_294_000_000;
        loop {
            let n = getrandom::u32().expect("the system's random source");
            if n < BOUND {
                return Self(format!("{:06}", n % 1_000_000));
            }
        }
    }
}

impl fmt::Display for PairingCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}-{}", &self.0[..3], &self.0[3..])
    }
}

impl fmt::Debug for PairingCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("PairingCode(..)")
    }
}

impl std::str::FromStr for PairingCode {
    type Err = PairError;

    fn from_str(text: &str) -> Result<Self, PairError> {
        let digits: String = text.chars().filter(|c| !matches!(c, ' ' | '-')).collect();
        if digits.len() != 6 || !digits.bytes().all(|b| b.is_ascii_digit()) {
            return Err(PairError::Code);
        }
        Ok(Self(digits))
    }
}

#[derive(Debug, thiserror::Error)]
pub enum PairError {
    #[error("the code must be six digits")]
    Code,
    #[error("the server is not accepting pairing requests")]
    Closed,
    #[error("the server has too many pairing requests waiting")]
    Busy,
    #[error("the pairing request was refused")]
    Refused,
    #[error("the pairing request is not waiting")]
    Unknown,
    #[error("the client stopped asking before the operator decided")]
    Gone,
    #[error("the codes did not match, or something stood between the machines")]
    Mismatch,
    #[error("the pairing took too long")]
    Timeout,
    #[error("the server {0} may have paired; connect to find out")]
    Unconfirmed(Fingerprint),
    #[error(transparent)]
    Link(#[from] Error),
}

impl From<std::io::Error> for PairError {
    fn from(error: std::io::Error) -> Self {
        Self::Link(Error::Io(error))
    }
}

#[cfg(feature = "native")]
/// A request waiting for the operator, as the operator sees it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Request {
    pub id: u64,
    pub name: String,
    pub client: Fingerprint,
}

#[cfg(feature = "native")]
type Outcome = oneshot::Sender<Result<Fingerprint, PairError>>;

#[cfg(feature = "native")]
enum Decision {
    Try(PairingCode, Outcome),
    Reject,
}

#[cfg(feature = "native")]
struct Waiting {
    request: Request,
    decide: Option<oneshot::Sender<Decision>>,
}

#[cfg(feature = "native")]
struct Attempt {
    request: Request,
    at: Instant,
}

#[cfg(feature = "native")]
#[derive(Default)]
struct State {
    open_until: Option<Instant>,
    waiting: Vec<Waiting>,
    attempts: Vec<Attempt>,
    next_id: u64,
}

#[cfg(feature = "native")]
impl State {
    fn is_open(&self) -> bool {
        self.open_until.is_some_and(|until| Instant::now() < until)
    }
}

#[cfg(feature = "native")]
/// A server's pairing requests and whether it accepts new ones.
pub struct Pairing {
    server: Fingerprint,
    peers: Arc<dyn Peers>,
    state: Mutex<State>,
}

#[cfg(feature = "native")]
impl Pairing {
    pub fn new(server: Fingerprint, peers: Arc<dyn Peers>) -> Self {
        Self {
            server,
            peers,
            state: Mutex::default(),
        }
    }

    /// Accepts requests for `period`, until one pairs or `close` is called.
    pub fn open(&self, period: Duration) {
        let mut state = self.state.lock().unwrap();
        state.open_until = Some(Instant::now() + period);
        state.attempts.clear();
    }

    /// Stops accepting requests and refuses those still waiting.
    pub fn close(&self) {
        let mut state = self.state.lock().unwrap();
        state.open_until = None;
        for waiting in state.waiting.iter_mut() {
            if let Some(decide) = waiting.decide.take() {
                let _ = decide.send(Decision::Reject);
            }
        }
    }

    pub fn is_open(&self) -> bool {
        self.state.lock().unwrap().is_open()
    }

    pub fn requests(&self) -> Vec<Request> {
        let state = self.state.lock().unwrap();
        state
            .waiting
            .iter()
            .filter(|waiting| waiting.decide.is_some())
            .map(|waiting| waiting.request.clone())
            .collect()
    }

    /// Recent devices that asked while pairing was closed, deduplicated by key.
    pub fn attempts(&self) -> Vec<Request> {
        let mut state = self.state.lock().unwrap();
        state
            .attempts
            .retain(|attempt| attempt.at.elapsed() < Duration::from_secs(60));
        state
            .attempts
            .iter()
            .map(|attempt| attempt.request.clone())
            .collect()
    }

    /// Runs the request with `id` against the code the operator typed and
    /// returns the client it paired.
    pub async fn approve(&self, id: u64, code: PairingCode) -> Result<Fingerprint, PairError> {
        let (outcome, result) = oneshot::channel();
        self.decide(id, Decision::Try(code, outcome))?;
        result.await.unwrap_or(Err(PairError::Refused))
    }

    pub fn reject(&self, id: u64) -> Result<(), PairError> {
        self.decide(id, Decision::Reject)
    }

    fn decide(&self, id: u64, decision: Decision) -> Result<(), PairError> {
        let decide = {
            let mut state = self.state.lock().unwrap();
            state
                .waiting
                .iter_mut()
                .find(|waiting| waiting.request.id == id)
                .and_then(|waiting| waiting.decide.take())
                .ok_or(PairError::Unknown)?
        };
        decide.send(decision).map_err(|_| PairError::Unknown)
    }

    /// Serves one link whose handshake wanted [`Want::Pair`].
    pub async fn serve<R: WireRead, W: WireWrite>(
        &self,
        mut secure: Secure<R, W>,
    ) -> Result<Fingerprint, PairError> {
        let client = secure.remote;
        let (name, from_client) = match tokio::time::timeout(STEP, read_hello(&mut secure)).await {
            Ok(hello) => hello?,
            Err(_) => return Err(PairError::Timeout),
        };
        let (id, decided, until) = match self.enqueue(&name, client) {
            Ok(entry) => entry,
            Err(error) => {
                let tag = if matches!(error, PairError::Busy) {
                    BUSY
                } else {
                    CLOSED
                };
                let _ = send(&mut secure, tag, &[]).await;
                let _ = secure.write.close().await;
                return Err(error);
            }
        };
        let _leave = Leave { pairing: self, id };
        if send(&mut secure, QUEUED, &[]).await.is_err() {
            return Err(PairError::Gone);
        }
        // The client says nothing until the operator decides, so anything
        // read meanwhile, or the end of the link, means it stopped asking.
        let decision = tokio::select! {
            decision = decided => decision.ok(),
            _ = tokio::time::sleep_until(until) => None,
            _ = secure.read.recv() => return Err(PairError::Gone),
        };
        let Some(Decision::Try(code, outcome)) = decision else {
            let _ = refuse(&mut secure).await;
            return Err(PairError::Refused);
        };
        let result = self
            .confirm(&mut secure, &code, client, &name, &from_client)
            .await;
        if result.is_ok() {
            self.state.lock().unwrap().open_until = None;
        }
        let _ = outcome.send(match &result {
            Ok(client) => Ok(*client),
            Err(PairError::Mismatch) => Err(PairError::Mismatch),
            Err(PairError::Timeout) => Err(PairError::Timeout),
            Err(_) => Err(PairError::Refused),
        });
        result
    }

    fn enqueue(
        &self,
        name: &str,
        client: Fingerprint,
    ) -> Result<(u64, oneshot::Receiver<Decision>, Instant), PairError> {
        let mut state = self.state.lock().unwrap();
        let Some(until) = state.open_until.filter(|_| state.is_open()) else {
            state.attempts.retain(|attempt| {
                attempt.request.client != client && attempt.at.elapsed() < Duration::from_secs(60)
            });
            if state.attempts.len() >= MAX_WAITING {
                state.attempts.remove(0);
            }
            state.next_id += 1;
            let id = state.next_id;
            state.attempts.push(Attempt {
                request: Request {
                    id,
                    name: name.into(),
                    client,
                },
                at: Instant::now(),
            });
            return Err(PairError::Closed);
        };
        // A client asks again when it lost its first request, or another of
        // its windows asks; the operator sees the client once, as it asks now.
        for waiting in state
            .waiting
            .iter_mut()
            .filter(|waiting| waiting.request.client == client)
        {
            if let Some(decide) = waiting.decide.take() {
                let _ = decide.send(Decision::Reject);
            }
        }
        state
            .waiting
            .retain(|waiting| waiting.request.client != client);
        if state.waiting.len() >= MAX_WAITING {
            return Err(PairError::Busy);
        }
        state.next_id += 1;
        let id = state.next_id;
        let (decide, decided) = oneshot::channel();
        state.waiting.push(Waiting {
            request: Request {
                id,
                name: name.into(),
                client,
            },
            decide: Some(decide),
        });
        Ok((id, decided, until))
    }

    async fn confirm<R: WireRead, W: WireWrite>(
        &self,
        secure: &mut Secure<R, W>,
        code: &PairingCode,
        client: Fingerprint,
        name: &str,
        from_client: &[u8],
    ) -> Result<Fingerprint, PairError> {
        let (spake, from_server) = Spake2::<Ed25519Group>::start_b(
            &Password::new(code.0.as_bytes()),
            &spake2::Identity::new(client.as_bytes()),
            &spake2::Identity::new(self.server.as_bytes()),
        );
        let shared = spake.finish(from_client).map_err(|_| PairError::Mismatch)?;
        let keys = Confirmation::new(
            &shared,
            &secure.hash,
            client,
            self.server,
            from_client,
            &from_server,
        );
        let mut reply = from_server.clone();
        reply.extend_from_slice(&keys.mac(Side::Server));
        send(secure, REPLY, &reply).await?;
        let mac = match tokio::time::timeout(STEP, recv(secure)).await {
            Ok(Ok((CONFIRM, mac))) => mac,
            Ok(Ok(_)) | Ok(Err(_)) => return Err(PairError::Mismatch),
            Err(_) => return Err(PairError::Timeout),
        };
        if !keys.matches(Side::Client, &mac) {
            let _ = refuse(secure).await;
            return Err(PairError::Mismatch);
        }
        self.peers.enroll(client, name)?;
        send(secure, DONE, &[]).await?;
        let _ = secure.write.close().await;
        Ok(client)
    }
}

#[cfg(feature = "native")]
/// Takes a request off the list however its link ends.
struct Leave<'a> {
    pairing: &'a Pairing,
    id: u64,
}

#[cfg(feature = "native")]
impl Drop for Leave<'_> {
    fn drop(&mut self) {
        let mut state = self.pairing.state.lock().unwrap();
        state
            .waiting
            .retain(|waiting| waiting.request.id != self.id);
    }
}

/// Asks the server at the other end of `read` and `write` to pair under
/// `name`, telling `queued` once its operator can see the request, and
/// returns its key once both sides proved they hold `code`.
pub async fn pair<R: WireRead, W: WireWrite>(
    read: R,
    write: W,
    identity: &Identity,
    name: &str,
    code: &PairingCode,
    queued: impl FnOnce(),
) -> Result<Fingerprint, PairError> {
    let name: String = name.chars().filter(|c| !c.is_control()).collect();
    let name = truncate_bytes(&name, MAX_NAME);
    let mut secure = initiate(read, write, identity, None, Want::Pair).await?;
    let server = secure.remote;
    let client = identity.fingerprint();
    let (spake, from_client) = Spake2::<Ed25519Group>::start_a(
        &Password::new(code.0.as_bytes()),
        &spake2::Identity::new(client.as_bytes()),
        &spake2::Identity::new(server.as_bytes()),
    );
    let mut hello = vec![name.len() as u8];
    hello.extend_from_slice(name.as_bytes());
    hello.extend_from_slice(&from_client);
    send(&mut secure, HELLO, &hello).await?;
    let mut answer = recv(&mut secure).await?;
    if answer.0 == QUEUED {
        queued();
        answer = recv(&mut secure).await?;
    }
    let reply = match answer {
        (REPLY, reply) if reply.len() > MAC_LEN => reply,
        (REFUSED, _) => return Err(PairError::Refused),
        (CLOSED, _) => return Err(PairError::Closed),
        (BUSY, _) => return Err(PairError::Busy),
        _ => return Err(Error::Protocol("a pairing answer of no known kind").into()),
    };
    let (from_server, mac) = reply.split_at(reply.len() - MAC_LEN);
    let shared = spake.finish(from_server).map_err(|_| PairError::Mismatch)?;
    let keys = Confirmation::new(
        &shared,
        &secure.hash,
        client,
        server,
        &from_client,
        from_server,
    );
    if !keys.matches(Side::Server, mac) {
        return Err(PairError::Mismatch);
    }
    send(&mut secure, CONFIRM, &keys.mac(Side::Client)).await?;
    match crate::rt::timeout(STEP, recv(&mut secure)).await {
        Ok(Ok((DONE, _))) => Ok(server),
        Ok(Ok((REFUSED, _))) => Err(PairError::Mismatch),
        _ => Err(PairError::Unconfirmed(server)),
    }
}

fn truncate_bytes(text: &str, limit: usize) -> &str {
    let mut end = text.len().min(limit);
    while !text.is_char_boundary(end) {
        end -= 1;
    }
    &text[..end]
}

#[derive(Clone, Copy)]
enum Side {
    Client,
    Server,
}

/// The keys each side proves the shared secret with, bound to this link's
/// handshake and to both keys and messages of the exchange.
struct Confirmation {
    client_key: [u8; 32],
    server_key: [u8; 32],
    transcript: Vec<u8>,
}

impl Confirmation {
    fn new(
        shared: &[u8],
        hash: &[u8],
        client: Fingerprint,
        server: Fingerprint,
        from_client: &[u8],
        from_server: &[u8],
    ) -> Self {
        let mut okm = [0; 64];
        hkdf::Hkdf::<sha2::Sha256>::new(Some(hash), shared)
            .expand(b"adroit-link pair v1 confirmation", &mut okm)
            .expect("64 bytes is a valid HKDF-SHA256 length");
        let mut transcript = CONTEXT.to_vec();
        for part in [
            hash,
            client.as_bytes(),
            server.as_bytes(),
            from_client,
            from_server,
        ] {
            transcript.extend_from_slice(&(part.len() as u16).to_be_bytes());
            transcript.extend_from_slice(part);
        }
        let (client_key, server_key) = okm.split_at(32);
        Self {
            client_key: client_key.try_into().unwrap(),
            server_key: server_key.try_into().unwrap(),
            transcript,
        }
    }

    fn hmac(&self, side: Side) -> hmac::Hmac<sha2::Sha256> {
        let (key, role): (&[u8], &[u8]) = match side {
            Side::Client => (&self.client_key, b"client"),
            Side::Server => (&self.server_key, b"server"),
        };
        let mut mac = hmac::Hmac::<sha2::Sha256>::new_from_slice(key).expect("any key length");
        mac.update(role);
        mac.update(&self.transcript);
        mac
    }

    fn mac(&self, side: Side) -> Vec<u8> {
        self.hmac(side).finalize().into_bytes().to_vec()
    }

    fn matches(&self, side: Side, mac: &[u8]) -> bool {
        self.hmac(side).verify_slice(mac).is_ok()
    }
}

#[cfg(feature = "native")]
async fn read_hello<R: WireRead, W>(
    secure: &mut Secure<R, W>,
) -> Result<(String, Vec<u8>), PairError> {
    let (HELLO, body) = recv(secure).await? else {
        return Err(Error::Protocol("a pairing request did not start with hello").into());
    };
    let malformed = || PairError::Link(Error::Protocol("a pairing hello did not read"));
    let (&length, rest) = body.split_first().ok_or_else(malformed)?;
    let length = usize::from(length);
    if length > MAX_NAME || rest.len() <= length {
        return Err(malformed());
    }
    let name = std::str::from_utf8(&rest[..length]).map_err(|_| malformed())?;
    if name.chars().any(char::is_control) {
        return Err(malformed());
    }
    Ok((name.to_string(), rest[length..].to_vec()))
}

#[cfg(feature = "native")]
async fn refuse<R, W: WireWrite>(secure: &mut Secure<R, W>) -> Result<(), PairError> {
    send(secure, REFUSED, &[]).await?;
    secure.write.close().await?;
    Ok(())
}

async fn send<R, W: WireWrite>(
    secure: &mut Secure<R, W>,
    tag: u8,
    body: &[u8],
) -> Result<(), PairError> {
    let mut message = vec![tag];
    message.extend_from_slice(body);
    secure.write.send(&message).await?;
    Ok(())
}

async fn recv<R: WireRead, W>(secure: &mut Secure<R, W>) -> Result<(u8, Vec<u8>), PairError> {
    let mut message = secure.read.recv().await?.ok_or(Error::Closed)?;
    if message.is_empty() {
        return Err(Error::Protocol("an empty pairing message").into());
    }
    let tag = message.remove(0);
    Ok((tag, message))
}

#[cfg(all(test, feature = "native"))]
mod tests;
