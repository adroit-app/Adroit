//! The `site` stream: one request to what the machine serves to itself, at a
//! port of its loopback addresses, and its answer. The machine makes the
//! request, over plain HTTP, so that a window anywhere can show the page.
//!
//! The first message either way is JSON: a [`SiteRequest`], then a
//! [`SiteReply`]. The bytes of a body follow in messages of their own. A
//! request's body, when it has one, ends with an empty message; an answer's
//! ends with the stream, and a stream reset instead tells why there is no
//! answer, or no more of it. The client resets its side to give up.
//!
//! On a request for a WebSocket every later message, either way, is a
//! [`SocketMessage`].

use serde::{Deserialize, Serialize};

/// The stream's name.
pub const STREAM: &str = "site";

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SiteRequest {
    pub port: u16,
    pub method: String,
    /// The path and query, as a request line holds them.
    pub target: String,
    /// The headers as they are sent, `host` among them.
    pub headers: Vec<(String, String)>,
    /// Whether a body follows.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub body: bool,
    /// Whether a WebSocket is asked for, whose own headers the machine adds.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub socket: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SiteReply {
    pub status: u16,
    pub headers: Vec<(String, String)>,
}

/// A message of a WebSocket: a byte that says which kind it is, then what it holds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SocketMessage {
    /// 0, then text in UTF-8.
    Text(String),
    /// 1, then bytes.
    Binary(Vec<u8>),
    /// 2, then the code as 16 bits, the higher first, then the reason.
    Close { code: u16, reason: String },
}

impl SocketMessage {
    pub fn encode(&self) -> Vec<u8> {
        match self {
            Self::Text(text) => [&[0], text.as_bytes()].concat(),
            Self::Binary(bytes) => [&[1], &bytes[..]].concat(),
            Self::Close { code, reason } => {
                [&[2], &code.to_be_bytes()[..], reason.as_bytes()].concat()
            }
        }
    }

    pub fn decode(message: &[u8]) -> Option<Self> {
        let text = |bytes: &[u8]| String::from_utf8(bytes.to_vec()).ok();
        match message.split_first()? {
            (0, rest) => Some(Self::Text(text(rest)?)),
            (1, rest) => Some(Self::Binary(rest.to_vec())),
            (2, [high, low, reason @ ..]) => Some(Self::Close {
                code: u16::from_be_bytes([*high, *low]),
                reason: text(reason)?,
            }),
            _ => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_request_leaves_out_what_it_has_not() {
        let request = SiteRequest {
            port: 5173,
            method: "GET".into(),
            target: "/a?b".into(),
            headers: vec![("host".into(), "localhost:5173".into())],
            body: false,
            socket: false,
        };
        let written = json!({
            "port": 5173, "method": "GET", "target": "/a?b",
            "headers": [["host", "localhost:5173"]],
        });
        assert_eq!(serde_json::to_value(&request).unwrap(), written);
        assert_eq!(
            serde_json::from_value::<SiteRequest>(written).unwrap(),
            request
        );
    }

    #[test]
    fn a_socket_s_messages_are_told_apart_by_their_first_byte() {
        for (message, bytes) in [
            (SocketMessage::Text("hé".into()), &b"\0h\xc3\xa9"[..]),
            (SocketMessage::Binary(vec![0, 255]), b"\x01\0\xff"),
            (
                SocketMessage::Close {
                    code: 1000,
                    reason: "bye".into(),
                },
                b"\x02\x03\xe8bye",
            ),
        ] {
            assert_eq!(message.encode(), bytes);
            assert_eq!(SocketMessage::decode(bytes), Some(message));
        }
        for unread in [&b""[..], b"\x03", b"\x02\x03", b"\0\xff"] {
            assert_eq!(SocketMessage::decode(unread), None, "{unread:?}");
        }
    }
}
