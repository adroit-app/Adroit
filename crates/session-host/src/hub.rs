//! A session as its clients see it: what each client is sent when it
//! subscribes, when it speaks, and when the agent does.
//!
//! The hub does no I/O of its own beyond the log. It says what to send and to
//! whom, and the session host's connections carry it out; so the order of
//! what every client sees is decided here, in one place.

use std::collections::BTreeSet;
use std::io;

use adroit_protocol::session::{AcpRevision, SessionReply, SessionRequest};
use serde_json::{Value, json};

use crate::log::Log;
use crate::router::{ClientId, Route, Router};

/// Something to send.
#[derive(Debug, PartialEq)]
pub enum Out {
    Client(ClientId, SessionReply),
    Agent(Value),
    /// The session ends.
    End,
}

pub struct Hub {
    log: Log,
    router: Router,
    activity: crate::activity::Activity,
    acp: AcpRevision,
    /// The agent's id of the session the host opened.
    session: String,
    /// What the agent answered the host's `initialize` with.
    initialized: Value,
    next: ClientId,
    /// The clients that have subscribed, and so receive each entry as it is
    /// logged.
    subscribed: BTreeSet<ClientId>,
}

impl Hub {
    pub fn new(log: Log, acp: AcpRevision, session: String, initialized: Value) -> Self {
        Self {
            log,
            router: Router::default(),
            activity: crate::activity::Activity::new(session.clone()),
            acp,
            session,
            initialized,
            next: 0,
            subscribed: BTreeSet::new(),
        }
    }

    /// Retains the completion already displayed by the previous host.
    pub fn with_completed(mut self, completed: u64) -> Self {
        self.activity
            .retain_completed(completed.min(self.log.last()));
        self
    }

    pub(crate) fn commit_opening(&mut self) -> io::Result<()> {
        self.log.commit_opening()
    }

    /// Numbers a new client.
    pub fn connect(&mut self) -> ClientId {
        self.next += 1;
        self.next
    }

    /// Whether `acp` is a request that opens a session, or one for a session
    /// other than the host's.
    fn is_for_another_session(&self, acp: &Value) -> bool {
        let Some(method) = acp["method"].as_str() else {
            return false;
        };
        let opens = matches!(
            method,
            "session/new" | "session/load" | "session/resume" | "session/fork"
        );
        let other = acp["params"]["sessionId"]
            .as_str()
            .is_some_and(|id| id != self.session);
        opens || other
    }

    /// Forgets a client that has gone.
    pub fn disconnect(&mut self, client: ClientId) {
        self.subscribed.remove(&client);
        self.router.left(client);
    }

    /// What follows from `request`, received from `client` at `at`
    /// milliseconds since the epoch.
    pub fn from_client(
        &mut self,
        client: ClientId,
        request: SessionRequest,
        at: u64,
    ) -> io::Result<Vec<Out>> {
        match request {
            SessionRequest::Subscribe { from } => Ok(self.subscribe(client, from)),
            SessionRequest::Stop => Ok(vec![Out::End]),
            SessionRequest::Status => Ok(vec![Out::Client(
                client,
                SessionReply::Status {
                    waiting: self.router.is_waiting(),
                    last: self.log.last(),
                    activity: Some(self.activity()),
                },
            )]),
            // Host-private grants and commands must never enter client replies
            // or the conversation log.
            SessionRequest::Acp { acp }
                if matches!(
                    acp["method"].as_str(),
                    Some(
                        "_acp-adapter/session/checkpoint"
                            | "_acp-adapter/session/restore"
                            | "_acp-adapter/session/tui"
                    )
                ) =>
            {
                let Some(id) = acp.get("id") else {
                    return Ok(Vec::new());
                };
                Ok(vec![Out::Client(
                    client,
                    SessionReply::Acp {
                        acp: json!({
                            "jsonrpc":"2.0", "id":id,
                            "error":{"code":-32601,"message":"this method belongs to the session host"}
                        }),
                    },
                )])
            }
            // The agent was initialized once, by the host; a client asking
            // again is told what it answered then.
            SessionRequest::Acp { acp }
                if acp["method"] == "initialize" && acp.get("id").is_some() =>
            {
                Ok(vec![Out::Client(
                    client,
                    SessionReply::Acp {
                        acp: json!({"jsonrpc": "2.0", "id": acp["id"], "result": self.initialized}),
                    },
                )])
            }
            // The host holds one session, the one it opened; another would
            // share this log and be listed nowhere.
            SessionRequest::Acp { acp } if self.is_for_another_session(&acp) => {
                let Some(id) = acp.get("id") else {
                    return Ok(Vec::new());
                };
                Ok(vec![Out::Client(
                    client,
                    SessionReply::Acp {
                        acp: json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": {
                                "code": -32600,
                                "message": format!("this host holds the session {} alone", self.session),
                            },
                        }),
                    },
                )])
            }
            SessionRequest::Acp { acp } => match self.router.from_client(client, acp) {
                Route::ToAgent { acp, log } => {
                    self.activity.sent();
                    // Logged before it is sent, so nothing reaches the agent
                    // that the log, and so every other client, never saw.
                    let mut out = if log {
                        self.log(at, acp.clone())?
                    } else {
                        Vec::new()
                    };
                    out.push(Out::Agent(acp));
                    Ok(out)
                }
                Route::Answer { acp, logged } => {
                    self.activity.sent();
                    let mut out = self.log(at, logged)?;
                    out.push(Out::Agent(acp));
                    Ok(out)
                }
                Route::AlreadyClosed { client, id } => Ok(vec![Out::Client(
                    client,
                    SessionReply::AlreadyAnswered { id },
                )]),
                Route::ToClient { client, acp } => {
                    Ok(vec![Out::Client(client, SessionReply::Acp { acp })])
                }
                Route::ToEveryone { acp } => self.log(at, acp),
                Route::Dropped => Ok(Vec::new()),
            },
        }
    }

    /// What follows from `acp`, received from the agent at `at`.
    pub fn from_agent(&mut self, acp: Value, at: u64) -> io::Result<Vec<Out>> {
        let seq = self.log.last() + u64::from(acp.get("method").is_some());
        self.activity.received(&acp, seq);
        match self.router.from_agent(acp) {
            Route::ToEveryone { acp } => self.log(at, acp),
            Route::ToClient { client, acp } => {
                Ok(vec![Out::Client(client, SessionReply::Acp { acp })])
            }
            Route::ToAgent { acp, .. } => Ok(vec![Out::Agent(acp)]),
            Route::Answer { .. } | Route::AlreadyClosed { .. } | Route::Dropped => Ok(Vec::new()),
        }
    }

    /// The root turn's state; an outstanding user question takes precedence.
    pub fn activity(&self) -> adroit_protocol::sessions::SessionActivity {
        let mut activity = self.activity.status();
        if self.router.is_waiting() {
            activity.state = adroit_protocol::sessions::SessionState::Waiting;
        }
        activity
    }

    /// A hint to request an adapter checkpoint, not permission to stop the host.
    /// ACP can acknowledge a later prompt before an earlier cancelled turn's
    /// idle report. Fence input and require a successful adapter checkpoint
    /// before suspension; that RPC owns pending and accepted prompt state.
    pub fn checkpoint_candidate(&self) -> bool {
        self.acp.protocol == 2
            && self.activity.checkpoint_candidate()
            && !self.router.is_waiting()
            && !self.router.has_pending()
    }

    pub(crate) fn position(&self) -> u64 {
        self.log.last()
    }

    pub(crate) fn native_session(&self) -> &str {
        &self.session
    }

    pub(crate) fn sync(&self) -> io::Result<()> {
        self.log.sync()
    }

    /// Whether the agent waits on an answer from the user.
    pub fn is_waiting(&self) -> bool {
        self.router.is_waiting()
    }

    fn subscribe(&mut self, client: ClientId, from: u64) -> Vec<Out> {
        let replay = self.log.since(from);
        let mut out = vec![Out::Client(
            client,
            SessionReply::Hello {
                acp: self.acp.clone(),
                session: self.session.clone(),
                read_only: false,
            },
        )];
        if let Some(first) = replay.truncated {
            out.push(Out::Client(client, SessionReply::Truncated { first }));
        }
        out.extend(
            replay
                .entries
                .into_iter()
                .map(|entry| Out::Client(client, SessionReply::Entry(entry))),
        );
        out.push(Out::Client(
            client,
            SessionReply::CaughtUp { last: replay.last },
        ));
        self.subscribed.insert(client);
        out
    }

    /// Logs `acp` and sends the entry to every subscribed client.
    fn log(&mut self, at: u64, acp: Value) -> io::Result<Vec<Out>> {
        let entry = self.log.append(at, acp)?;
        Ok(self
            .subscribed
            .iter()
            .map(|&client| Out::Client(client, SessionReply::Entry(entry.clone())))
            .collect())
    }
}

#[cfg(test)]
mod tests {
    use adroit_protocol::session::Entry;
    use serde_json::json;
    use tempfile::TempDir;

    use super::*;

    fn revision() -> AcpRevision {
        AcpRevision {
            protocol: 2,
            sdk: "5.6.1".into(),
        }
    }

    fn hub(cap: u64) -> (Hub, TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let log = Log::open(dir.path().join("log"), cap).unwrap();
        (
            Hub::new(log, revision(), "s1".into(), json!({"protocolVersion": 2})),
            dir,
        )
    }

    #[test]
    fn prompt_retries_and_request_errors_do_not_replace_the_agents_turn_state() {
        use adroit_protocol::sessions::SessionState;
        let (mut hub, _dir) = hub(u64::MAX);
        let client = hub.connect();
        let report = |state| json!({"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"state_update","state":state}}});
        hub.from_agent(report("running"), 1).unwrap();
        let submitted = acp(
            &mut hub,
            client,
            json!({"id":1,"method":"session/prompt","params":{"sessionId":"s1"}}),
        );
        let id = submitted
            .iter()
            .find_map(|out| {
                if let Out::Agent(acp) = out {
                    Some(acp["id"].clone())
                } else {
                    None
                }
            })
            .unwrap();
        hub.from_agent(
            json!({"id":id,"error":{"code":-32602,"message":"Invalid key"}}),
            2,
        )
        .unwrap();
        assert_eq!(hub.activity().state, SessionState::Working);
        assert_eq!(hub.activity().completed, 0);
        hub.from_agent(report("idle"), 3).unwrap();
        let completed = hub.activity().completed;
        let submitted = acp(
            &mut hub,
            client,
            json!({"id":2,"method":"session/prompt","params":{"sessionId":"s1","idempotencyKey":"previous"}}),
        );
        let id = submitted
            .iter()
            .find_map(|out| {
                if let Out::Agent(acp) = out {
                    Some(acp["id"].clone())
                } else {
                    None
                }
            })
            .unwrap();
        hub.from_agent(
            json!({"id":id,"result":{"messageId":"previous-message"}}),
            4,
        )
        .unwrap();
        assert_eq!(hub.activity().state, SessionState::Idle);
        assert_eq!(hub.activity().completed, completed);
    }

    fn subscribe(hub: &mut Hub, from: u64) -> (ClientId, Vec<Out>) {
        let client = hub.connect();
        let out = hub
            .from_client(client, SessionRequest::Subscribe { from }, 0)
            .unwrap();
        (client, out)
    }

    fn acp(hub: &mut Hub, client: ClientId, acp: Value) -> Vec<Out> {
        hub.from_client(client, SessionRequest::Acp { acp }, 0)
            .unwrap()
    }

    fn update(n: u64) -> Value {
        json!({"jsonrpc": "2.0", "method": "session/update", "params": {"n": n}})
    }

    fn ask(id: &str) -> Value {
        json!({"jsonrpc": "2.0", "id": id, "method": "session/request_permission", "params": {}})
    }

    fn answer(id: &str) -> Value {
        json!({"jsonrpc": "2.0", "id": id, "result": {"outcome": {"outcome": "selected"}}})
    }

    fn entry(seq: u64, acp: Value) -> SessionReply {
        SessionReply::Entry(Entry { seq, at: 0, acp })
    }

    #[test]
    fn a_subscription_to_an_empty_log_says_hello_and_is_caught_up_at_once() {
        let (mut hub, _dir) = hub(u64::MAX);

        let (client, out) = subscribe(&mut hub, 1);

        assert_eq!(
            out,
            vec![
                Out::Client(
                    client,
                    SessionReply::Hello {
                        acp: revision(),
                        session: "s1".into(),
                        read_only: false
                    }
                ),
                Out::Client(client, SessionReply::CaughtUp { last: 0 }),
            ]
        );
    }

    #[test]
    fn a_subscription_replays_the_log_from_where_it_asks_then_says_it_is_caught_up() {
        let (mut hub, _dir) = hub(u64::MAX);
        for n in 1..=3 {
            hub.from_agent(update(n), 0).unwrap();
        }

        let (client, out) = subscribe(&mut hub, 2);

        assert_eq!(
            out,
            vec![
                Out::Client(
                    client,
                    SessionReply::Hello {
                        acp: revision(),
                        session: "s1".into(),
                        read_only: false
                    }
                ),
                Out::Client(client, entry(2, update(2))),
                Out::Client(client, entry(3, update(3))),
                Out::Client(client, SessionReply::CaughtUp { last: 3 }),
            ]
        );
    }

    #[test]
    fn a_subscription_to_a_truncated_log_says_where_it_begins_before_the_entries() {
        let (mut hub, _dir) = hub(1);
        hub.from_agent(update(1), 0).unwrap();
        hub.from_agent(update(2), 0).unwrap();

        let (client, out) = subscribe(&mut hub, 1);

        assert_eq!(
            out[1],
            Out::Client(client, SessionReply::Truncated { first: 2 })
        );
        assert_eq!(out[2], Out::Client(client, entry(2, update(2))));
    }

    #[test]
    fn what_the_agent_says_reaches_every_subscribed_client_and_no_other() {
        let (mut hub, _dir) = hub(u64::MAX);
        let (a, _) = subscribe(&mut hub, 1);
        let (b, _) = subscribe(&mut hub, 1);
        let _quiet = hub.connect();

        let out = hub.from_agent(update(1), 0).unwrap();

        assert_eq!(
            out,
            vec![
                Out::Client(a, entry(1, update(1))),
                Out::Client(b, entry(1, update(1))),
            ]
        );
    }

    #[test]
    fn a_client_s_prompt_is_logged_for_every_client_and_sent_to_the_agent() {
        let (mut hub, _dir) = hub(u64::MAX);
        let (a, _) = subscribe(&mut hub, 1);
        let (b, _) = subscribe(&mut hub, 1);
        let prompt = json!({"jsonrpc": "2.0", "id": 7, "method": "session/prompt", "params": {}});

        let out = acp(&mut hub, a, prompt);

        let sent = json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt", "params": {}});
        assert_eq!(
            out,
            vec![
                Out::Client(a, entry(1, sent.clone())),
                Out::Client(b, entry(1, sent.clone())),
                Out::Agent(sent),
            ]
        );
    }

    #[test]
    fn the_agent_s_response_reaches_only_the_client_that_asked_under_its_own_id() {
        let (mut hub, _dir) = hub(u64::MAX);
        let (a, _) = subscribe(&mut hub, 1);
        subscribe(&mut hub, 1);
        acp(
            &mut hub,
            a,
            json!({"jsonrpc": "2.0", "id": 7, "method": "session/prompt", "params": {}}),
        );

        let out = hub
            .from_agent(json!({"jsonrpc": "2.0", "id": 1, "result": {}}), 0)
            .unwrap();

        assert_eq!(
            out,
            vec![Out::Client(
                a,
                SessionReply::Acp {
                    acp: json!({"jsonrpc": "2.0", "id": 7, "result": {}})
                }
            )]
        );
    }

    #[test]
    fn the_first_answer_reaches_the_agent_and_every_client_and_a_later_one_is_told_it_is_late() {
        let (mut hub, _dir) = hub(u64::MAX);
        let (a, _) = subscribe(&mut hub, 1);
        let (b, _) = subscribe(&mut hub, 1);
        let question = hub.from_agent(ask("p"), 0).unwrap();
        let Out::Client(_, SessionReply::Entry(question_entry)) = &question[0] else {
            panic!("expected question entry");
        };
        let public = question_entry.acp["id"].as_str().unwrap().to_string();
        assert!(hub.is_waiting());

        let first = acp(&mut hub, a, answer(&public));
        let second = acp(&mut hub, b, answer(&public));

        assert_eq!(
            first,
            vec![
                Out::Client(a, entry(2, answer(&public))),
                Out::Client(b, entry(2, answer(&public))),
                Out::Agent(answer("p")),
            ]
        );
        assert_eq!(
            second,
            vec![Out::Client(
                b,
                SessionReply::AlreadyAnswered { id: json!(public) }
            )]
        );
        assert!(!hub.is_waiting());
    }

    #[test]
    fn a_client_that_has_not_subscribed_is_told_whether_the_agent_waits() {
        let (mut hub, _dir) = hub(u64::MAX);
        hub.from_agent(update(1), 0).unwrap();
        let quiet = hub.connect();
        let status = |hub: &mut Hub| hub.from_client(quiet, SessionRequest::Status, 0).unwrap();
        assert_eq!(
            status(&mut hub),
            vec![Out::Client(
                quiet,
                SessionReply::Status {
                    waiting: false,
                    last: 1,
                    activity: Some(hub.activity()),
                }
            )]
        );

        hub.from_agent(ask("p"), 0).unwrap();

        assert_eq!(
            status(&mut hub),
            vec![Out::Client(
                quiet,
                SessionReply::Status {
                    waiting: true,
                    last: 2,
                    activity: Some(hub.activity()),
                }
            )]
        );
    }

    #[test]
    fn a_client_that_asks_ends_the_session() {
        let (mut hub, _dir) = hub(u64::MAX);
        let (a, _) = subscribe(&mut hub, 1);

        let out = hub.from_client(a, SessionRequest::Stop, 0).unwrap();

        assert_eq!(out, vec![Out::End]);
    }

    #[test]
    fn a_client_that_left_is_sent_nothing() {
        let (mut hub, _dir) = hub(u64::MAX);
        let (a, _) = subscribe(&mut hub, 1);
        hub.disconnect(a);

        assert_eq!(hub.from_agent(update(1), 0).unwrap(), vec![]);
    }

    #[test]
    fn numbering_goes_on_across_a_new_hub_over_the_same_log() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("log");
        let mut first = Hub::new(
            Log::open(path.clone(), u64::MAX).unwrap(),
            revision(),
            "s1".into(),
            json!({}),
        );
        first.from_agent(update(1), 0).unwrap();
        drop(first);

        let mut woken = Hub::new(
            Log::open(path, u64::MAX).unwrap(),
            revision(),
            "s1".into(),
            json!({}),
        );
        let (client, _) = subscribe(&mut woken, 2);
        let out = woken.from_agent(update(2), 0).unwrap();

        assert_eq!(out, vec![Out::Client(client, entry(2, update(2)))]);
    }

    #[test]
    fn a_client_s_initialize_is_answered_under_its_id_from_the_host_s_and_reaches_no_agent() {
        let (mut hub, _dir) = hub(u64::MAX);
        let client = hub.connect();

        let out = hub
            .from_client(
                client,
                SessionRequest::Acp {
                    acp: json!({"jsonrpc": "2.0", "id": "w1", "method": "initialize", "params": {}}),
                },
                0,
            )
            .unwrap();

        assert_eq!(
            out,
            vec![Out::Client(
                client,
                SessionReply::Acp {
                    acp: json!({"jsonrpc": "2.0", "id": "w1", "result": {"protocolVersion": 2}}),
                }
            )]
        );
    }

    #[test]
    fn a_client_asking_for_another_session_is_refused_and_nothing_reaches_the_agent() {
        let (mut hub, _dir) = hub(u64::MAX);
        let client = hub.connect();
        let asked = [
            json!({"jsonrpc": "2.0", "id": 1, "method": "session/new", "params": {"cwd": "/"}}),
            json!({"jsonrpc": "2.0", "id": 2, "method": "session/load", "params": {"sessionId": "s1"}}),
            json!({"jsonrpc": "2.0", "id": 3, "method": "session/prompt", "params": {"sessionId": "s2"}}),
        ];

        for acp in asked {
            let id = acp["id"].clone();
            let out = hub
                .from_client(client, SessionRequest::Acp { acp }, 0)
                .unwrap();

            let [Out::Client(to, SessionReply::Acp { acp })] = out.as_slice() else {
                panic!("expected one answer to the client, got {out:?}");
            };
            assert_eq!(*to, client);
            assert_eq!(acp["id"], id);
            assert!(acp.get("error").is_some(), "{acp}");
        }
        assert_eq!(
            hub.from_client(
                client,
                SessionRequest::Acp {
                    acp: json!({"jsonrpc": "2.0", "method": "session/cancel", "params": {"sessionId": "s2"}}),
                },
                0,
            )
            .unwrap(),
            vec![]
        );
    }
    #[test]
    fn checkpointing_waits_for_submitted_requests_and_user_answers() {
        let (mut hub, _dir) = hub(u64::MAX);
        let client = hub.connect();
        let idle = || json!({"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"state_update","state":"idle","background":[]}}});
        assert!(!hub.checkpoint_candidate());
        hub.from_agent(idle(), 1).unwrap();
        assert!(hub.checkpoint_candidate());
        let sent = acp(
            &mut hub,
            client,
            json!({"id":7,"method":"session/prompt","params":{"sessionId":"s1"}}),
        );
        let id = sent
            .iter()
            .find_map(|out| match out {
                Out::Agent(acp) => acp.get("id").cloned(),
                _ => None,
            })
            .unwrap();
        assert!(!hub.checkpoint_candidate());
        hub.from_agent(idle(), 2).unwrap();
        assert!(
            !hub.checkpoint_candidate(),
            "an idle report cannot answer an in-flight request"
        );
        hub.from_agent(json!({"id":id,"result":{}}), 3).unwrap();
        assert!(hub.checkpoint_candidate());
        hub.from_agent(ask("permission"), 4).unwrap();
        assert!(!hub.checkpoint_candidate());
        let public = hub.log.since(0).entries.last().unwrap().acp["id"]
            .as_str()
            .unwrap()
            .to_string();
        acp(&mut hub, client, answer(&public));
        assert!(
            !hub.checkpoint_candidate(),
            "the answer still has to reach the agent"
        );
        hub.from_agent(idle(), 5).unwrap();
        assert!(hub.checkpoint_candidate());
    }
    #[test]
    fn a_client_leaving_does_not_make_its_outstanding_agent_request_quiescent() {
        let (mut hub, _dir) = hub(u64::MAX);
        let client = hub.connect();
        let sent = acp(
            &mut hub,
            client,
            json!({"id":7,"method":"session/set_config_option","params":{"sessionId":"s1"}}),
        );
        let id = sent
            .iter()
            .find_map(|out| match out {
                Out::Agent(acp) => acp.get("id").cloned(),
                _ => None,
            })
            .unwrap();
        hub.disconnect(client);
        hub.from_agent(json!({"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"state_update","state":"idle","background":[]}}}), 1).unwrap();
        assert!(!hub.checkpoint_candidate());
        assert!(
            hub.from_agent(json!({"id":id,"result":{}}), 2)
                .unwrap()
                .is_empty()
        );
        assert!(hub.checkpoint_candidate());
    }
    #[test]
    fn private_adapter_state_is_never_obtained_or_logged_through_client_requests() {
        let (mut hub, _dir) = hub(u64::MAX);
        let client = hub.connect();
        for method in [
            "_acp-adapter/session/checkpoint",
            "_acp-adapter/session/restore",
            "_acp-adapter/session/tui",
        ] {
            let request =
                json!({"id":1,"method":method,"params":{"sessionId":"s1","checkpoint":"secret"}});
            let out = acp(&mut hub, client, request.clone());
            assert!(
                matches!(out.as_slice(), [Out::Client(_, SessionReply::Acp { acp })] if acp.get("error").is_some())
            );
            let mut notification = request;
            notification.as_object_mut().unwrap().remove("id");
            assert!(acp(&mut hub, client, notification).is_empty());
        }
        assert_eq!(hub.log.last(), 0);
    }
}
