//! Routing between one agent and the clients that watch its session.
//!
//! Every client numbers its own requests, so two clients can send the same
//! id; the router gives each request an id of its own towards the agent and
//! hands the response back to the client that asked, under the client's id.
//! The agent's requests (a permission, an elicitation) go to every client and
//! are closed by the first answer; a later answer is refused.

use std::collections::HashMap;

use serde_json::Value;

/// A client's request to change one of the session's settings.
pub(crate) const SET_CONFIG: &str = "session/set_config_option";

/// What a client asks about the session that is no part of its conversation.
/// The address that ends an MCP server's sign-in, which a change carries, is
/// also a secret the log must not keep. A changed setting is logged by what
/// the agent makes of it.
const UNLOGGED: [&str; 4] = [
    SET_CONFIG,
    "_acp-adapter/session/context",
    "_acp-adapter/session/mcp",
    "_acp-adapter/session/mcp/change",
];

/// A client of the session, as the session host numbers its connections.
pub type ClientId = u64;

#[derive(Debug, PartialEq)]
pub enum Route {
    /// Send `acp` to the agent, and log it when `log` says so.
    ToAgent { acp: Value, log: bool },
    /// The client-visible answer is logged; the agent receives its own id.
    Answer { acp: Value, logged: Value },
    /// Send `acp` to one client alone, unlogged.
    ToClient { client: ClientId, acp: Value },
    /// Log `acp` and send it to every client.
    ToEveryone { acp: Value },
    /// `client` answered an agent request that is closed already.
    AlreadyClosed { client: ClientId, id: Value },
    /// Nothing to send: a response for a client that left, or one that
    /// answers nothing.
    Dropped,
}

pub struct Router {
    namespace: String,
    next_question: u64,
    next: u64,
    /// The agent-facing id of each request a client is waiting on.
    pending: HashMap<u64, (Option<ClientId>, Value)>,
    /// The ids of the agent's requests no client has answered yet, as JSON.
    open: HashMap<String, Value>,
    /// Native ids of questions that remain open, mapped to their public ids.
    questions: HashMap<String, Value>,
}

impl Default for Router {
    fn default() -> Self {
        Self {
            namespace: uuid::Uuid::new_v4().simple().to_string(),
            next_question: 0,
            next: 0,
            pending: HashMap::new(),
            open: HashMap::new(),
            questions: HashMap::new(),
        }
    }
}

impl Router {
    /// Routes a message a client sent.
    pub fn from_client(&mut self, client: ClientId, mut acp: Value) -> Route {
        let id = acp.get("id").cloned();
        if id.is_none()
            && let Some(cancelled) = cancellation(&mut acp)
        {
            let Some((&routed, _)) = self
                .pending
                .iter()
                .find(|(_, (owner, original))| *owner == Some(client) && *original == *cancelled)
            else {
                return Route::Dropped;
            };
            *cancelled = routed.into();
        }
        let is_request = acp.get("method").is_some();
        match (id, is_request) {
            (Some(id), true) => {
                self.next += 1;
                self.pending.insert(self.next, (Some(client), id));
                acp["id"] = self.next.into();
                let log = !UNLOGGED.iter().any(|method| acp["method"] == *method);
                Route::ToAgent { acp, log }
            }
            (None, true) => Route::ToAgent { acp, log: true },
            (Some(id), false) => {
                if let Some(original) = self.open.remove(&key(&id)) {
                    self.questions.remove(&key(&original));
                    let logged = acp.clone();
                    acp["id"] = original;
                    Route::Answer { acp, logged }
                } else {
                    Route::AlreadyClosed { client, id }
                }
            }
            (None, false) => Route::Dropped,
        }
    }

    /// Routes a message the agent sent.
    pub fn from_agent(&mut self, mut acp: Value) -> Route {
        let id = acp.get("id").cloned();
        if id.is_none()
            && let Some(cancelled) = cancellation(&mut acp)
            && let Some(public) = self.questions.remove(&key(cancelled))
        {
            self.open.remove(&key(&public));
            *cancelled = public;
        }
        let is_request = acp.get("method").is_some();
        match (id, is_request) {
            (Some(id), true) => {
                let public = if let Some(public) = self.questions.get(&key(&id)) {
                    public.clone()
                } else {
                    self.next_question += 1;
                    let public = Value::String(format!(
                        "adroit-question:{}:{}",
                        self.namespace, self.next_question
                    ));
                    self.questions.insert(key(&id), public.clone());
                    self.open.insert(key(&public), id);
                    public
                };
                acp["id"] = public;
                Route::ToEveryone { acp }
            }
            (None, true) => Route::ToEveryone { acp },
            (Some(id), false) => {
                let Some((Some(client), theirs)) =
                    id.as_u64().and_then(|n| self.pending.remove(&n))
                else {
                    return Route::Dropped;
                };
                acp["id"] = theirs;
                Route::ToClient { client, acp }
            }
            (None, false) => Route::Dropped,
        }
    }

    /// Stops routing replies to a client that left, keeping outstanding work.
    pub fn left(&mut self, client: ClientId) {
        for (waiting, _) in self.pending.values_mut() {
            if *waiting == Some(client) {
                *waiting = None;
            }
        }
    }

    /// Whether the agent still owes a reply, including to a client that left.
    pub fn has_pending(&self) -> bool {
        !self.pending.is_empty()
    }

    /// Whether the agent waits on an answer from the user.
    pub fn is_waiting(&self) -> bool {
        !self.open.is_empty()
    }

    /// Whether `id` names one of the agent's requests no client has answered yet.
    pub fn is_open(&self, id: &Value) -> bool {
        self.open.contains_key(&key(id))
    }
}

/// Protocol cancellation can be wrapped by an ACP successor envelope.
fn cancellation(message: &mut Value) -> Option<&mut Value> {
    match message.get("method")?.as_str()? {
        "$/cancel_request" => message.get_mut("params")?.get_mut("requestId"),
        "proxy/successor" => cancellation(message.get_mut("params")?),
        _ => None,
    }
}

/// An id as a key: JSON-RPC ids are numbers or strings, and `1` and `"1"`
/// are different ids.
fn key(id: &Value) -> String {
    id.to_string()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn request(id: Value) -> Value {
        json!({"jsonrpc": "2.0", "id": id, "method": "session/prompt", "params": {}})
    }

    fn response(id: Value) -> Value {
        json!({"jsonrpc": "2.0", "id": id, "result": {}})
    }

    fn to_agent_id(route: Route) -> Value {
        let Route::ToAgent { acp, .. } = route else {
            panic!("expected the agent, got {route:?}");
        };
        acp["id"].clone()
    }

    #[test]
    fn two_clients_may_use_the_same_request_id() {
        let mut router = Router::default();

        let a = to_agent_id(router.from_client(1, request(json!(1))));
        let b = to_agent_id(router.from_client(2, request(json!(1))));

        assert_ne!(a, b);
    }

    #[test]
    fn a_response_goes_back_to_the_client_that_asked_under_its_own_id() {
        let mut router = Router::default();
        router.from_client(1, request(json!("x")));
        let theirs = to_agent_id(router.from_client(2, request(json!(1))));

        let route = router.from_agent(response(theirs));

        assert_eq!(
            route,
            Route::ToClient {
                client: 2,
                acp: response(json!(1))
            }
        );
    }

    #[test]
    fn a_client_s_requests_and_notifications_are_logged() {
        let mut router = Router::default();
        let note = json!({"jsonrpc": "2.0", "method": "session/cancel", "params": {}});

        let routes = [
            router.from_client(1, request(json!(1))),
            router.from_client(1, note),
        ];

        assert!(
            routes
                .iter()
                .all(|r| matches!(r, Route::ToAgent { log: true, .. }))
        );
    }

    #[test]
    fn the_agent_s_requests_and_notifications_go_to_everyone() {
        let mut router = Router::default();
        let mut ask = json!({"jsonrpc":"2.0","id":0,"method":"session/request_permission"});
        let Route::ToEveryone { acp } = router.from_agent(ask.clone()) else {
            panic!("expected question");
        };
        assert_ne!(acp["id"], ask["id"]);
        ask["id"] = acp["id"].clone();
        assert_eq!(acp, ask);
        let update = json!({"jsonrpc":"2.0","method":"session/update"});
        assert_eq!(
            router.from_agent(update.clone()),
            Route::ToEveryone { acp: update }
        );
    }

    #[test]
    fn the_first_answer_closes_an_agent_request_and_a_later_one_is_refused() {
        let mut router = Router::default();
        let Route::ToEveryone { acp } = router
            .from_agent(json!({"jsonrpc":"2.0","id":0,"method":"session/request_permission"}))
        else {
            panic!("expected question");
        };
        let id = acp["id"].clone();
        assert_eq!(
            router.from_client(1, response(id.clone())),
            Route::Answer {
                acp: response(json!(0)),
                logged: response(id.clone())
            }
        );
        assert_eq!(
            router.from_client(2, response(id.clone())),
            Route::AlreadyClosed { client: 2, id }
        );
    }

    #[test]
    fn the_agent_waits_while_one_of_its_requests_is_open() {
        let mut router = Router::default();
        let Route::ToEveryone { acp } = router
            .from_agent(json!({"jsonrpc":"2.0","id":"p","method":"session/request_permission"}))
        else {
            panic!("expected question");
        };
        assert!(router.is_waiting());
        router.from_client(1, response(acp["id"].clone()));
        assert!(!router.is_waiting());
    }

    #[test]
    fn a_numeric_id_and_the_same_digits_as_a_string_are_different_requests() {
        let mut router = Router::default();
        router
            .from_agent(json!({"jsonrpc": "2.0", "id": 1, "method": "session/request_permission"}));

        let route = router.from_client(1, response(json!("1")));

        assert_eq!(
            route,
            Route::AlreadyClosed {
                client: 1,
                id: json!("1")
            }
        );
    }

    #[test]
    fn a_response_for_a_client_that_left_is_dropped() {
        let mut router = Router::default();
        let theirs = to_agent_id(router.from_client(1, request(json!(1))));
        router.left(1);

        assert_eq!(router.from_agent(response(theirs)), Route::Dropped);
    }

    #[test]
    fn a_response_that_answers_nothing_is_dropped() {
        let mut router = Router::default();

        assert_eq!(router.from_agent(response(json!(99))), Route::Dropped);
    }
}

#[cfg(test)]
mod incarnation_tests {
    use super::*;
    use serde_json::json;

    fn question(router: &mut Router, native: Value) -> Value {
        let Route::ToEveryone { acp } = router.from_agent(
            json!({"jsonrpc":"2.0","id":native,"method":"session/request_permission","params":{}}),
        ) else {
            panic!("question must reach clients");
        };
        acp["id"].clone()
    }

    #[test]
    fn an_answer_from_a_previous_host_cannot_close_a_resumed_agents_reused_question_id() {
        let old = question(&mut Router::default(), json!("p1"));
        let mut resumed = Router::default();
        let current = question(&mut resumed, json!("p1"));
        assert_ne!(old, current);
        assert!(matches!(
            resumed.from_client(1, json!({"id":old,"result":{}})),
            Route::AlreadyClosed { .. }
        ));
        assert!(resumed.is_waiting());
        assert_eq!(
            resumed.from_client(1, json!({"id":current,"result":{}})),
            Route::Answer {
                acp: json!({"id":"p1","result":{}}),
                logged: json!({"id":current,"result":{}})
            }
        );
        assert!(!resumed.is_waiting());
    }
    #[test]
    fn reusing_a_closed_native_question_id_does_not_reuse_its_public_id() {
        let mut router = Router::default();
        let first = question(&mut router, json!(1));
        router.from_client(1, json!({"id":first,"result":{}}));
        let second = question(&mut router, json!(1));
        assert_ne!(first, second);
        assert!(matches!(
            router.from_client(1, json!({"id":first,"result":{}})),
            Route::AlreadyClosed { .. }
        ));
        assert!(router.is_waiting());
    }

    #[test]
    fn cancellation_references_follow_routed_ids_in_both_directions_and_successor_envelopes() {
        let mut router = Router::default();
        let public = question(&mut router, json!(7));
        let note = json!({"method":"proxy/successor","params":{"protocolVersion":2,"method":"$/cancel_request","params":{"requestId":7,"_meta":{"why":"cancel"}}}});
        let Route::ToEveryone { acp } = router.from_agent(note.clone()) else {
            panic!("expected cancellation");
        };
        let mut expected = note;
        expected["params"]["params"]["requestId"] = public;
        assert_eq!(acp, expected);
        assert!(!router.is_waiting());
        assert!(matches!(
            router.from_client(
                1,
                json!({"id":expected["params"]["params"]["requestId"],"result":{}})
            ),
            Route::AlreadyClosed { .. }
        ));
        router.from_client(1, json!({"id":99,"method":"session/prompt"}));
        let Route::ToAgent { acp: second, .. } =
            router.from_client(2, json!({"id":99,"method":"session/prompt"}))
        else {
            panic!("expected prompt");
        };
        assert_eq!(
            router.from_client(
                2,
                json!({"method":"$/cancel_request","params":{"requestId":99}})
            ),
            Route::ToAgent {
                acp: json!({"method":"$/cancel_request","params":{"requestId":second["id"]}}),
                log: true
            }
        );
        assert_eq!(
            router.from_client(
                3,
                json!({"method":"$/cancel_request","params":{"requestId":99}})
            ),
            Route::Dropped
        );
    }
}
