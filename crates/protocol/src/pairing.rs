//! The `pairing` stream: how this machine's user pairs other devices with
//! it, and forgets them.
//!
//! A paired window or the server's own user may open it; agent connections
//! cannot. Like `sessions`, a client
//! opens the stream for one request and the server answers once.
//!
//! A device that wants to pair shows a code and asks over Adroit Link while
//! pairing is open; its request waits until the user approves it with the
//! code the device shows, or rejects it. Fingerprints are written as Adroit
//! Link writes them.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum PairingRequest {
    /// Accepts pairing requests for `seconds`, until one pairs or `close`.
    Open {
        seconds: u64,
    },
    /// Stops accepting requests and refuses those still waiting.
    Close,
    /// The requests waiting for the user.
    Waiting,
    /// Current acceptance state, waiting requests and recent closed attempts.
    Status,
    /// Pairs the request `id` if its device shows `code`.
    Approve {
        id: u64,
        code: String,
    },
    Reject {
        id: u64,
    },
    /// The devices paired with this machine.
    Peers,
    /// Forgets the device `client`; it must pair again to link.
    Forget {
        client: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum PairingReply {
    Done,
    Status {
        open: bool,
        requests: Vec<Waiting>,
        attempts: Vec<Waiting>,
    },
    Waiting {
        requests: Vec<Waiting>,
    },
    Paired {
        client: String,
    },
    Peers {
        peers: Vec<Peer>,
    },
    /// The request was not carried out, and why, in words for the user.
    Refused {
        reason: String,
    },
}

/// A pairing request waiting for the user.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Waiting {
    pub id: u64,
    /// The name the device gave itself.
    pub name: String,
    pub client: String,
}

/// A device paired with this machine.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Peer {
    pub client: String,
    pub name: String,
    /// When it paired, in milliseconds since the Unix epoch, if that is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paired_ms: Option<u64>,
    /// When it last was linked, as `paired_ms` is written, if that is known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_ms: Option<u64>,
    /// Whether it is linked now.
    #[serde(default)]
    pub linked: bool,
    /// Whether it is the device that asks.
    #[serde(default)]
    pub yours: bool,
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn request(request: PairingRequest, wire: Value) {
        assert_eq!(serde_json::to_value(&request).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<PairingRequest>(wire).unwrap(),
            request
        );
    }

    fn reply(reply: PairingReply, wire: Value) {
        assert_eq!(serde_json::to_value(&reply).unwrap(), wire);
        assert_eq!(serde_json::from_value::<PairingReply>(wire).unwrap(), reply);
    }

    #[test]
    fn a_window_reads_acceptance_and_closed_attempts() {
        request(PairingRequest::Status, json!({"op":"status"}));
        reply(
            PairingReply::Status {
                open: false,
                requests: vec![],
                attempts: vec![Waiting {
                    id: 7,
                    name: "phone".into(),
                    client: "key".into(),
                }],
            },
            json!({"op":"status", "open":false, "requests":[], "attempts":[{"id":7,"name":"phone","client":"key"}]}),
        );
    }

    #[test]
    fn the_operator_opens_and_closes_pairing() {
        request(
            PairingRequest::Open { seconds: 300 },
            json!({"op": "open", "seconds": 300}),
        );
        request(PairingRequest::Close, json!({"op": "close"}));
        reply(PairingReply::Done, json!({"op": "done"}));
    }

    #[test]
    fn the_operator_sees_the_waiting_requests() {
        request(PairingRequest::Waiting, json!({"op": "waiting"}));
        reply(
            PairingReply::Waiting {
                requests: vec![Waiting {
                    id: 3,
                    name: "iPhone".into(),
                    client: "ab12".into(),
                }],
            },
            json!({"op": "waiting", "requests": [{"id": 3, "name": "iPhone", "client": "ab12"}]}),
        );
    }

    #[test]
    fn the_operator_approves_with_the_code_the_device_shows_or_rejects() {
        request(
            PairingRequest::Approve {
                id: 3,
                code: "123-456".into(),
            },
            json!({"op": "approve", "id": 3, "code": "123-456"}),
        );
        request(
            PairingRequest::Reject { id: 3 },
            json!({"op": "reject", "id": 3}),
        );
        reply(
            PairingReply::Paired {
                client: "ab12".into(),
            },
            json!({"op": "paired", "client": "ab12"}),
        );
    }

    #[test]
    fn the_operator_lists_and_forgets_paired_devices() {
        request(PairingRequest::Peers, json!({"op": "peers"}));
        request(
            PairingRequest::Forget {
                client: "ab12".into(),
            },
            json!({"op": "forget", "client": "ab12"}),
        );
        reply(
            PairingReply::Peers {
                peers: vec![Peer {
                    client: "ab12".into(),
                    name: "iPhone".into(),
                    paired_ms: Some(1),
                    linked_ms: Some(2),
                    linked: true,
                    yours: false,
                }],
            },
            json!({"op": "peers", "peers": [{"client": "ab12", "name": "iPhone",
                "paired_ms": 1, "linked_ms": 2, "linked": true, "yours": false}]}),
        );
    }

    #[test]
    fn a_refusal_says_why() {
        reply(
            PairingReply::Refused {
                reason: "the codes did not match".into(),
            },
            json!({"op": "refused", "reason": "the codes did not match"}),
        );
    }
}
