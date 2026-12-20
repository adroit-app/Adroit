//! The answers to the `pairing` stream.

use std::time::Duration;

use adroit_link::{Fingerprint, Pairing, PairingCode, PeerFile};
use adroit_protocol::pairing::{PairingReply, PairingRequest, Peer, Waiting};

/// The longest pairing stays open for one request.
pub const LONGEST: Duration = Duration::from_secs(60 * 60);

/// Answers `request`, from the paired device `asker` unless the server's own
/// user asks; `linked` says which devices are linked now.
pub async fn answer(
    pairing: &Pairing,
    peers: &PeerFile,
    asker: Option<Fingerprint>,
    linked: impl Fn(&Fingerprint) -> bool,
    request: PairingRequest,
) -> PairingReply {
    let refused = |reason: String| PairingReply::Refused { reason };
    match request {
        PairingRequest::Open { seconds } => {
            pairing.open(Duration::from_secs(seconds).min(LONGEST));
            PairingReply::Done
        }
        PairingRequest::Close => {
            pairing.close();
            PairingReply::Done
        }
        PairingRequest::Status => PairingReply::Status {
            open: pairing.is_open(),
            requests: pairing
                .requests()
                .into_iter()
                .map(|request| Waiting {
                    id: request.id,
                    name: request.name,
                    client: request.client.to_string(),
                })
                .collect(),
            attempts: pairing
                .attempts()
                .into_iter()
                .map(|request| Waiting {
                    id: request.id,
                    name: request.name,
                    client: request.client.to_string(),
                })
                .collect(),
        },
        PairingRequest::Waiting => PairingReply::Waiting {
            requests: pairing
                .requests()
                .into_iter()
                .map(|request| Waiting {
                    id: request.id,
                    name: request.name,
                    client: request.client.to_string(),
                })
                .collect(),
        },
        PairingRequest::Approve { id, code } => {
            let Ok(code) = code.parse::<PairingCode>() else {
                return refused("the code must be six digits".into());
            };
            match pairing.approve(id, code).await {
                Ok(client) => PairingReply::Paired {
                    client: client.to_string(),
                },
                Err(e) => refused(e.to_string()),
            }
        }
        PairingRequest::Reject { id } => match pairing.reject(id) {
            Ok(()) => PairingReply::Done,
            Err(e) => refused(e.to_string()),
        },
        PairingRequest::Peers => PairingReply::Peers {
            peers: peers
                .list()
                .into_iter()
                .map(|(client, peer)| Peer {
                    client: client.to_string(),
                    name: peer.name,
                    paired_ms: peer.paired_ms,
                    linked_ms: peer.linked_ms,
                    linked: linked(&client),
                    yours: asker == Some(client),
                })
                .collect(),
        },
        PairingRequest::Forget { client } => {
            let Ok(client) = client.parse::<Fingerprint>() else {
                return refused(format!("{client} is not a fingerprint"));
            };
            match peers.forget(&client) {
                Ok(true) => PairingReply::Done,
                Ok(false) => refused(format!("no device {client} is paired")),
                Err(e) => refused(format!("the paired devices could not be written: {e}")),
            }
        }
    }
}
