//! The `blob` stream: the images a session's prompts carry, kept beside the
//! session on its machine rather than in its log, and read back to be shown;
//! and the contents of a file opened to be shown, read through its ticket.
//!
//! A client opens the stream for one request, sent as JSON in the first
//! message. Storing, it then sends the image's bytes in messages of their own
//! and ends its side; the server answers once all of them arrived. Reading,
//! the server answers, then sends the bytes in messages of their own and ends
//! the stream.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum BlobRequest {
    /// Stores the image of `size` bytes that follows as one of `session`'s.
    Put {
        session: String,
        mime_type: String,
        size: u64,
    },
    /// Reads back the image `session` holds under `name`.
    Get { session: String, name: String },
    /// Reads the bytes from `start` up to `end`, or to the end of the file
    /// with none, of the file `ticket` opened on a `file` stream; or, for a
    /// folder's ticket, of the file `path` within that folder.
    Read {
        ticket: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        #[serde(default)]
        start: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        end: Option<u64>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum BlobReply {
    /// Stored under `name`, the file `uri` names on the machine. The same
    /// image stored twice is stored once, under the same name.
    Stored { name: String, uri: String },
    /// The image's `size` bytes follow.
    Found { mime_type: String, size: u64 },
    /// The `size` bytes from `start` of the file, `total` bytes long in all,
    /// follow.
    Part {
        mime_type: String,
        start: u64,
        size: u64,
        total: u64,
    },
    /// The request was not carried out, and why, in words for the user;
    /// with its kind when a client can act on it.
    Refused {
        reason: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        kind: Option<Refusal>,
    },
}

/// What a client can act on in a refusal to read a file within a folder:
/// nothing lies at the path, or it leads out of the folders the ticket
/// reads. Any other refusal has only its words.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Refusal {
    Missing,
    Outside,
}

/// The most bytes one image may hold.
pub const MAX_BLOB: u64 = 64 << 20;

/// The most bytes one message of the image's bytes holds.
pub const BLOB_PIECE: usize = 1 << 20;

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn round_trip_request(request: BlobRequest, wire: Value) {
        assert_eq!(serde_json::to_value(&request).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<BlobRequest>(wire).unwrap(),
            request
        );
    }

    fn round_trip_reply(reply: BlobReply, wire: Value) {
        assert_eq!(serde_json::to_value(&reply).unwrap(), wire);
        assert_eq!(serde_json::from_value::<BlobReply>(wire).unwrap(), reply);
    }

    #[test]
    fn storing_names_the_session_the_type_and_the_size() {
        round_trip_request(
            BlobRequest::Put {
                session: "s1".into(),
                mime_type: "image/png".into(),
                size: 42,
            },
            json!({"op": "put", "session": "s1", "mime_type": "image/png", "size": 42}),
        );
    }

    #[test]
    fn reading_names_the_session_and_the_image() {
        round_trip_request(
            BlobRequest::Get {
                session: "s1".into(),
                name: "ab.png".into(),
            },
            json!({"op": "get", "session": "s1", "name": "ab.png"}),
        );
    }

    #[test]
    fn a_stored_image_is_named_with_where_it_lies() {
        round_trip_reply(
            BlobReply::Stored {
                name: "ab.png".into(),
                uri: "file:///state/ab.png".into(),
            },
            json!({"op": "stored", "name": "ab.png", "uri": "file:///state/ab.png"}),
        );
    }

    #[test]
    fn a_found_image_says_its_type_and_size() {
        round_trip_reply(
            BlobReply::Found {
                mime_type: "image/png".into(),
                size: 42,
            },
            json!({"op": "found", "mime_type": "image/png", "size": 42}),
        );
    }

    #[test]
    fn reading_a_file_names_its_ticket_and_the_range_and_is_answered_with_the_part() {
        round_trip_request(
            BlobRequest::Read {
                ticket: "t1".into(),
                path: None,
                start: 10,
                end: Some(20),
            },
            json!({"op": "read", "ticket": "t1", "start": 10, "end": 20}),
        );
        assert_eq!(
            serde_json::from_value::<BlobRequest>(json!({"op": "read", "ticket": "t1"})).unwrap(),
            BlobRequest::Read {
                ticket: "t1".into(),
                path: None,
                start: 0,
                end: None,
            }
        );
        round_trip_request(
            BlobRequest::Read {
                ticket: "t1".into(),
                path: Some("/src/docs/a.png".into()),
                start: 0,
                end: None,
            },
            json!({"op": "read", "ticket": "t1", "path": "/src/docs/a.png", "start": 0}),
        );
        round_trip_reply(
            BlobReply::Part {
                mime_type: "text/plain".into(),
                start: 10,
                size: 10,
                total: 100,
            },
            json!({"op": "part", "mime_type": "text/plain", "start": 10, "size": 10, "total": 100}),
        );
    }

    #[test]
    fn a_refusal_says_why() {
        round_trip_reply(
            BlobReply::Refused {
                reason: "no such session".into(),
                kind: None,
            },
            json!({"op": "refused", "reason": "no such session"}),
        );
    }

    #[test]
    fn a_refused_read_within_a_folder_says_what_kind_it_is_when_the_client_can_act_on_it() {
        round_trip_reply(
            BlobReply::Refused {
                reason: "/w/a.png could not be read: No such file or directory".into(),
                kind: Some(Refusal::Missing),
            },
            json!({"op": "refused", "reason": "/w/a.png could not be read: No such file or directory", "kind": "missing"}),
        );
        round_trip_reply(
            BlobReply::Refused {
                reason: "/etc/a.png is not within the folder opened".into(),
                kind: Some(Refusal::Outside),
            },
            json!({"op": "refused", "reason": "/etc/a.png is not within the folder opened", "kind": "outside"}),
        );
    }
}
