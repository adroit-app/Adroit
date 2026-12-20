//! How a server admits a link and a client is let in: after the handshake,
//! the server says whether it knows the client's key, and a link it admits
//! becomes a multiplexed connection.

#[cfg(feature = "native")]
use std::sync::Arc;

use crate::{Connection, Error, Fingerprint, Identity, Role, Want, WireRead, WireWrite, initiate};
#[cfg(feature = "native")]
use crate::{Limits, PairError, Pairing, Peers, respond};

const WELCOME: u8 = 1;
const REFUSED: u8 = 2;

/// Where a link came from, as its transport tells the server.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Origin {
    /// This machine's socket, from a process of the server's own user. It is
    /// admitted with no pairing, since that user could read the server's keys
    /// anyway, and its key is not kept: it admits nothing from elsewhere.
    SameUser,
    /// Anywhere else: only a client that paired is admitted.
    Elsewhere,
}

#[cfg(feature = "native")]
/// What [`Server::accept`] made of a link.
pub enum Accepted {
    Link(Connection),
    /// The link asked to pair, and paired this client.
    Paired(Fingerprint),
}

#[cfg(feature = "native")]
/// A server's side of every link.
pub struct Server {
    identity: Identity,
    peers: Arc<dyn Peers>,
    pairing: Arc<Pairing>,
    limits: Limits,
}

#[cfg(feature = "native")]
impl Server {
    pub fn new(identity: Identity, peers: Arc<dyn Peers>) -> Self {
        let pairing = Arc::new(Pairing::new(identity.fingerprint(), peers.clone()));
        Self {
            identity,
            peers,
            pairing,
            limits: Limits::default(),
        }
    }

    /// Admits each link with `limits` rather than the defaults.
    pub fn with_limits(self, limits: Limits) -> Self {
        Self { limits, ..self }
    }

    pub fn identity(&self) -> &Identity {
        &self.identity
    }

    pub fn pairing(&self) -> &Arc<Pairing> {
        &self.pairing
    }

    /// Answers one link, admitting the client when its key is known or it
    /// comes from the server's own user, or pairing it when it asks to.
    pub async fn accept<R: WireRead, W: WireWrite>(
        &self,
        read: R,
        write: W,
        origin: Origin,
    ) -> Result<Accepted, PairError> {
        let (mut secure, want) = respond(read, write, &self.identity).await?;
        match want {
            Want::Pair => Ok(Accepted::Paired(self.pairing.serve(secure).await?)),
            Want::Link => {
                let client = secure.remote;
                if origin != Origin::SameUser && !self.peers.knows(&client) {
                    let mut refusal = vec![REFUSED];
                    refusal.extend_from_slice(b"this key has not paired");
                    let _ = secure.write.send(&refusal).await;
                    let _ = secure.write.close().await;
                    return Err(Error::Refused("this key has not paired".into()).into());
                }
                secure.write.send(&[WELCOME]).await?;
                Ok(Accepted::Link(Connection::with_limits(
                    secure,
                    Role::Server,
                    self.limits,
                )))
            }
        }
    }
}

/// Links to the server whose key is `server`, as a client it knows.
pub async fn connect<R: WireRead, W: WireWrite>(
    read: R,
    write: W,
    identity: &Identity,
    server: Fingerprint,
) -> Result<Connection, Error> {
    let mut secure = initiate(read, write, identity, Some(server), Want::Link).await?;
    let answer = crate::rt::timeout(crate::HANDSHAKE, secure.read.recv())
        .await
        .map_err(|_| Error::Timeout)??
        .ok_or(Error::Closed)?;
    match answer.split_first() {
        Some((&WELCOME, [])) => Ok(Connection::new(secure, Role::Client)),
        Some((&REFUSED, reason)) => Err(Error::Refused(String::from_utf8_lossy(reason).into())),
        _ => Err(Error::Protocol("the server's admission did not read")),
    }
}
