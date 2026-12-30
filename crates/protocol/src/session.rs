//! The `session/<id>` stream: a session's ACP messages in a numbered envelope.
//!
//! The session host numbers what it logs from 1. A client subscribes from the
//! number after the last one it holds, and the host answers with what it has
//! logged from there, then `caught_up`, then each entry as it is logged. The
//! ACP inside an entry is the agent's JSON-RPC message as it was sent; only
//! `standing` reads it, for what a client joining late would otherwise miss.
//!
//! Each side writes its envelopes as lines, JSON each ended by a newline, and
//! the stream carries those lines as one run of bytes: a message may hold
//! part of a line or several, so the messages are joined and the lines read
//! out of them, and a line longer than a link message takes many. The
//! session host takes no line longer than the most it is set to: an agent
//! that sends one ends the session, as what waits on that message would
//! wait for good, and a client that sends one is cut off.

pub mod host;
mod standing;

use serde::{Deserialize, Serialize};
use serde_json::Value;

pub use standing::*;

/// How the ACP tool call ids of the host's own progress rows begin. Each entry
/// of one says the whole row, so a later one leaves nothing of it to tell.
pub const PROGRESS_ROW: &str = "adroit-progress-";

/// The id of the progress row `update` shows, when it shows one.
fn progress_row(update: &Value) -> Option<&str> {
    update["toolCallId"]
        .as_str()
        .filter(|id| id.starts_with(PROGRESS_ROW))
}

/// The revision of ACP a session host speaks, as it names it when a client
/// subscribes: the protocol's major version and the SDK release it is built
/// with, since v2 changes between SDK releases until it is stable.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct AcpRevision {
    pub protocol: u32,
    pub sdk: String,
}

/// One entry of a session's log.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    /// Its place in the session's log, from 1. It never repeats and never
    /// skips, across suspension and across a restarted session host.
    pub seq: u64,
    /// When it was logged, in milliseconds since the Unix epoch.
    pub at: u64,
    /// The ACP JSON-RPC message, as the agent sent it.
    pub acp: Value,
}

/// What a client says on a session's stream.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SessionRequest {
    /// The log from `from` on, then each entry as it is logged.
    Subscribe { from: u64 },
    /// An ACP JSON-RPC message for the agent: a request, a notification, or
    /// the response to one of the agent's requests.
    Acp { acp: Value },
    /// Accepts an ACP prompt for the next root turn without interrupting one
    /// already running. `enqueued` acknowledges acceptance, not completion.
    Enqueue { acp: Value },
    /// Wakes delivery of a message already committed to the machine store.
    Deliver { id: String },
    /// Ends the session: its agent is stopped and every client's stream
    /// ends. The log stays.
    Stop,
    /// Whether the agent waits on the user, answered at once and needing no
    /// subscription: what a list of sessions shows of each.
    Status,
    /// The latest `most` entries logged before `before`, answered at once and
    /// needing no subscription: history older than what a client holds.
    Earlier { before: u64, most: u32 },
    /// What still holds of the entries logged before `before`, answered at
    /// once and needing no subscription: what a client that subscribes from
    /// there would otherwise not know. Asked only of a host whose `status`
    /// says it tells.
    Standing { before: u64 },
}

/// What a session host says on a session's stream.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SessionReply {
    /// The first reply to a subscription: the revision of ACP the entries
    /// that follow are written in, and the agent's id of the session the host
    /// opened, which ACP requests about it name.
    Hello {
        acp: AcpRevision,
        session: String,
        /// The host has ended; this stream only replays its saved conversation.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        read_only: bool,
        /// This host reads correspondence from the machine store.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        correspondence: bool,
        /// This host applies live work-request grants at handover.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        requests: bool,
        /// This host preserves window-approved words and direct input order.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        relays: bool,
        /// This host takes in what a parent is told of its children.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        notices: bool,
        /// This host follows a script's progress into a row of the conversation.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        progress: bool,
        /// This host asks for the server what an agent's permission request asks.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        asks: bool,
    },
    Entry(Entry),
    /// The log no longer holds entries before `first`: the client starts
    /// over from there.
    Truncated {
        first: u64,
    },
    /// Every entry the log held when the subscription began has been sent,
    /// up to `last` (0 for none); what follows arrives as it is logged.
    CaughtUp {
        last: u64,
    },
    /// An ACP JSON-RPC message that is not logged: the response to a request
    /// this client sent, whose effects reach every client as an entry, or
    /// acp-adapter's word on what the agent is doing right now.
    Acp {
        acp: Value,
    },
    /// The prompt was accepted into the host's turn queue.
    Enqueued {
        id: Value,
    },
    /// The delivery result, including an error if no boundary can be verified,
    /// addressed to subscribers even when the sender has gone.
    EnqueueResult {
        acp: Value,
    },
    /// The client answered the agent's request `id` after another client
    /// had; the agent took the first answer, and this one went nowhere.
    AlreadyAnswered {
        id: Value,
    },
    /// The answer to `status`: whether a request of the agent's waits for an
    /// answer, and the last entry logged (0 for none).
    Status {
        waiting: bool,
        last: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        activity: Option<crate::sessions::SessionActivity>,
        /// This host answers `standing`.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        standing: bool,
    },
    /// The answer to `earlier`, oldest first, and whether the log still holds
    /// anything older than them.
    Earlier {
        entries: Vec<Entry>,
        more: bool,
    },
    /// The answer to `standing`, oldest first.
    Standing {
        entries: Vec<Entry>,
    },
}

/// The most entries one `earlier` is answered with, however many it asks for.
pub const MOST_EARLIER: u32 = 512;

/// The answer to `earlier` from `log`, oldest first: of the entries before
/// `before`, the latest `most`, with only the first and the latest of each
/// progress row, as a script can log thousands.
pub fn earlier<'a>(
    log: impl IntoIterator<Item = &'a Entry>,
    before: u64,
    most: u32,
) -> SessionReply {
    fn row(entry: &Entry) -> Option<&str> {
        progress_row(&entry.acp["params"]["update"])
    }
    let most = most.min(MOST_EARLIER) as usize;
    let mut entries = std::collections::VecDeque::with_capacity(most.min(1024));
    let mut more = false;
    let log: Vec<&Entry> = log
        .into_iter()
        .take_while(|entry| entry.seq < before)
        .collect();
    let mut rows = std::collections::BTreeMap::new();
    for entry in &log {
        if let Some(id) = row(entry) {
            rows.entry(id).or_insert((entry.seq, 0)).1 = entry.seq;
        }
    }
    let told = |entry: &&Entry| {
        row(entry).is_none_or(|id| rows[id].0 == entry.seq || rows[id].1 == entry.seq)
    };
    for entry in log.iter().copied().filter(told) {
        if entries.len() == most {
            more = true;
            entries.pop_front();
        }
        if most > 0 {
            entries.push_back(entry.clone());
        }
    }
    SessionReply::Earlier {
        entries: entries.into(),
        more,
    }
}

/// `envelope` as a session stream carries it: its JSON and a newline.
pub fn line(envelope: &impl Serialize) -> serde_json::Result<Vec<u8>> {
    let mut line = serde_json::to_vec(envelope)?;
    line.push(b'\n');
    Ok(line)
}

/// The lines of a session stream, read out of its messages as they come.
#[derive(Debug, Default)]
pub struct Lines {
    /// What has come of a line not yet ended.
    partial: Vec<u8>,
}

impl Lines {
    /// The lines `message` ends, without their newlines, in order.
    pub fn push(&mut self, message: &[u8]) -> Vec<Vec<u8>> {
        let mut ended = Vec::new();
        let mut rest = message;
        while let Some(at) = rest.iter().position(|&b| b == b'\n') {
            self.partial.extend_from_slice(&rest[..at]);
            ended.push(std::mem::take(&mut self.partial));
            rest = &rest[at + 1..];
        }
        self.partial.extend_from_slice(rest);
        ended
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn an_envelope_is_carried_as_its_json_and_a_newline() {
        assert_eq!(
            line(&SessionRequest::Stop).unwrap(),
            b"{\"op\":\"stop\"}\n".to_vec()
        );
    }

    #[test]
    fn lines_are_read_out_of_messages_however_they_were_cut() {
        let mut lines = Lines::default();

        assert_eq!(lines.push(b"{\"a\""), Vec::<Vec<u8>>::new());
        assert_eq!(
            lines.push(b":1}\n{}\n{\"b\""),
            vec![b"{\"a\":1}".to_vec(), b"{}".to_vec()]
        );
        assert_eq!(lines.push(b":2}\n"), vec![b"{\"b\":2}".to_vec()]);
    }

    fn round_trip_reply(reply: SessionReply, wire: Value) {
        assert_eq!(serde_json::to_value(&reply).unwrap(), wire);
        assert_eq!(serde_json::from_value::<SessionReply>(wire).unwrap(), reply);
    }

    #[test]
    fn the_status_is_asked_without_subscribing_and_says_whether_the_agent_waits() {
        round_trip_request(SessionRequest::Status, json!({"op": "status"}));
        round_trip_reply(
            SessionReply::Status {
                waiting: true,
                last: 9,
                activity: None,
                standing: false,
            },
            json!({"op": "status", "waiting": true, "last": 9}),
        );
        round_trip_reply(
            SessionReply::Status {
                waiting: false,
                last: 9,
                activity: None,
                standing: true,
            },
            json!({"op": "status", "waiting": false, "last": 9, "standing": true}),
        );
    }

    #[test]
    fn earlier_entries_are_asked_without_subscribing_and_say_whether_more_are_older() {
        round_trip_request(
            SessionRequest::Earlier {
                before: 40,
                most: 2,
            },
            json!({"op": "earlier", "before": 40, "most": 2}),
        );
        let entry = Entry {
            seq: 38,
            at: 0,
            acp: json!({}),
        };
        round_trip_reply(
            SessionReply::Earlier {
                entries: vec![entry],
                more: true,
            },
            json!({"op": "earlier", "entries": [{"seq": 38, "at": 0, "acp": {}}], "more": true}),
        );
    }

    #[test]
    fn earlier_tells_the_latest_entries_before_the_one_named_and_whether_any_is_older() {
        let log: Vec<Entry> = (3..=9)
            .map(|seq| Entry {
                seq,
                at: 0,
                acp: json!(seq),
            })
            .collect();
        let seqs = |reply: SessionReply| match reply {
            SessionReply::Earlier { entries, more } => (
                entries.iter().map(|entry| entry.seq).collect::<Vec<_>>(),
                more,
            ),
            other => panic!("expected earlier, got {other:?}"),
        };

        assert_eq!(seqs(earlier(&log, 8, 2)), (vec![6, 7], true));
        assert_eq!(seqs(earlier(&log, 5, 2)), (vec![3, 4], false));
        assert_eq!(seqs(earlier(&log, 3, 2)), (vec![], false));
        assert_eq!(seqs(earlier(&log, 99, 100)), ((3..=9).collect(), false));
    }

    #[test]
    fn earlier_tells_a_progress_row_by_its_first_and_latest_entries_alone() {
        let row = |id: &str| json!({"params": {"update": {"toolCallId": id}}});
        let log: Vec<Entry> = [
            json!(1),
            row("adroit-progress-a"),
            row("adroit-progress-a"),
            row("adroit-progress-b"),
            row("agent's own"),
            row("agent's own"),
            row("agent's own"),
            row("adroit-progress-a"),
            row("adroit-progress-a"),
        ]
        .into_iter()
        .zip(1..)
        .map(|(acp, seq)| Entry { seq, at: 0, acp })
        .collect();
        let seqs = |before, most| match earlier(&log, before, most) {
            SessionReply::Earlier { entries, more } => (
                entries.iter().map(|entry| entry.seq).collect::<Vec<_>>(),
                more,
            ),
            other => panic!("expected earlier, got {other:?}"),
        };

        assert_eq!(seqs(10, 9), (vec![1, 2, 4, 5, 6, 7, 9], false));
        assert_eq!(seqs(9, 6), (vec![2, 4, 5, 6, 7, 8], true));
    }

    #[test]
    fn what_stands_is_asked_from_before_an_entry_and_told_as_entries() {
        round_trip_request(
            SessionRequest::Standing { before: 40 },
            json!({"op": "standing", "before": 40}),
        );
        round_trip_reply(
            SessionReply::Standing {
                entries: vec![Entry {
                    seq: 2,
                    at: 0,
                    acp: json!({}),
                }],
            },
            json!({"op": "standing", "entries": [{"seq": 2, "at": 0, "acp": {}}]}),
        );
    }

    #[test]
    fn stopping_asks_for_nothing_more() {
        round_trip_request(SessionRequest::Stop, json!({"op": "stop"}));
    }

    fn round_trip_request(request: SessionRequest, wire: Value) {
        assert_eq!(serde_json::to_value(&request).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<SessionRequest>(wire).unwrap(),
            request
        );
    }

    #[test]
    fn a_late_answer_names_the_request_it_came_too_late_for() {
        round_trip_reply(
            SessionReply::AlreadyAnswered { id: json!("p1") },
            json!({"op": "already_answered", "id": "p1"}),
        );
    }

    #[test]
    fn an_entry_carries_the_agent_s_message_untouched_with_its_place_and_time() {
        let acp = json!({"jsonrpc": "2.0", "method": "session/update", "params": {"x": 1}});
        round_trip_reply(
            SessionReply::Entry(Entry {
                seq: 7,
                at: 1_700_000_000_000,
                acp: acp.clone(),
            }),
            json!({"op": "entry", "seq": 7, "at": 1_700_000_000_000u64, "acp": acp}),
        );
    }

    #[test]
    fn a_work_request_host_does_not_claim_window_approved_relay_support() {
        let hello: SessionReply = serde_json::from_value(json!({"op":"hello","acp":{"protocol":2,"sdk":"test"},"session":"native","correspondence":true,"requests":true})).unwrap();
        let SessionReply::Hello { relays, .. } = hello else {
            panic!("a hello")
        };
        assert!(!relays);
    }

    #[test]
    fn an_older_correspondence_host_does_not_claim_work_request_policy_support() {
        let hello: SessionReply = serde_json::from_value(json!({"op":"hello","acp":{"protocol":2,"sdk":"test"},"session":"native","correspondence":true})).unwrap();
        let SessionReply::Hello { requests, .. } = hello else {
            panic!("a hello")
        };
        assert!(!requests);
    }

    #[test]
    fn hello_names_the_protocol_the_sdk_release_and_the_agent_s_session() {
        round_trip_reply(
            SessionReply::Hello {
                acp: AcpRevision {
                    protocol: 2,
                    sdk: "5.6.1".into(),
                },
                session: "sess-1".into(),
                read_only: false,
                correspondence: false,
                requests: false,
                relays: false,
                notices: false,
                progress: false,
                asks: false,
            },
            json!({"op": "hello", "acp": {"protocol": 2, "sdk": "5.6.1"}, "session": "sess-1"}),
        );
    }

    #[test]
    fn the_catch_up_ends_with_the_last_seq_sent() {
        round_trip_reply(
            SessionReply::CaughtUp { last: 0 },
            json!({"op": "caught_up", "last": 0}),
        );
    }

    #[test]
    fn truncation_names_the_first_seq_still_held() {
        round_trip_reply(
            SessionReply::Truncated { first: 120 },
            json!({"op": "truncated", "first": 120}),
        );
    }

    #[test]
    fn a_response_to_one_client_goes_outside_the_log() {
        let acp = json!({"jsonrpc": "2.0", "id": 3, "result": {}});
        round_trip_reply(
            SessionReply::Acp { acp: acp.clone() },
            json!({"op": "acp", "acp": acp}),
        );
    }

    #[test]
    fn a_client_subscribes_from_the_seq_after_the_last_it_holds() {
        round_trip_request(
            SessionRequest::Subscribe { from: 8 },
            json!({"op": "subscribe", "from": 8}),
        );
    }

    #[test]
    fn a_client_s_acp_message_is_carried_untouched() {
        let acp = json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt", "params": {}});
        round_trip_request(
            SessionRequest::Acp { acp: acp.clone() },
            json!({"op": "acp", "acp": acp}),
        );
    }

    #[test]
    fn an_unknown_op_is_refused() {
        assert!(serde_json::from_value::<SessionRequest>(json!({"op": "dance"})).is_err());
    }

    #[test]
    fn queue_acceptance_and_the_agents_later_result_are_separate_envelopes() {
        let request = json!({"id":"peer-1","method":"session/prompt","params":{"sessionId":"native","prompt":[],"_vendor":{"future":true}}});
        round_trip_request(
            SessionRequest::Enqueue {
                acp: request.clone(),
            },
            json!({"op":"enqueue","acp":request}),
        );
        round_trip_reply(
            SessionReply::Enqueued {
                id: json!("peer-1"),
            },
            json!({"op":"enqueued","id":"peer-1"}),
        );
        let response =
            json!({"id":"peer-1","error":{"code":-32000,"message":"refused","data":{"_vendor":1}}});
        round_trip_reply(
            SessionReply::EnqueueResult {
                acp: response.clone(),
            },
            json!({"op":"enqueue_result","acp":response}),
        );
    }
}
