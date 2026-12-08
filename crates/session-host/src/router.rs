//! Routing between one agent and the clients that watch its session.
//!
//! Every client numbers its own requests, so two clients can send the same
//! id; the router gives each request an id of its own towards the agent and
//! hands the response back to the client that asked, under the client's id.
//! The agent's requests (a permission, an elicitation) go to every client and
//! are closed by the first answer; a later answer is refused.

use std::collections::{HashMap, HashSet};

use serde_json::Value;

/// A client of the session, as the session host numbers its connections.
pub type ClientId = u64;

#[derive(Debug, PartialEq)]
pub enum Route {
    /// Send `acp` to the agent, and log it when `log` says so.
    ToAgent { acp: Value, log: bool },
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

#[derive(Default)]
pub struct Router {
    next: u64,
    /// The agent-facing id of each request a client is waiting on.
    pending: HashMap<u64, (Option<ClientId>, Value)>,
    /// The ids of the agent's requests no client has answered yet, as JSON.
    open: HashSet<String>,
}

impl Router {
    /// Routes a message a client sent.
    pub fn from_client(&mut self, client: ClientId, mut acp: Value) -> Route {
        let id = acp.get("id").cloned();
        let is_request = acp.get("method").is_some();
        match (id, is_request) {
            (Some(id), true) => {
                self.next += 1;
                self.pending.insert(self.next, (Some(client), id));
                acp["id"] = self.next.into();
                Route::ToAgent { acp, log: true }
            }
            (None, true) => Route::ToAgent { acp, log: true },
            (Some(id), false) => {
                if self.open.remove(&key(&id)) {
                    Route::ToAgent { acp, log: true }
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
        let is_request = acp.get("method").is_some();
        match (id, is_request) {
            (Some(id), true) => {
                self.open.insert(key(&id));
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
        let ask = json!({"jsonrpc": "2.0", "id": 0, "method": "session/request_permission"});
        let update = json!({"jsonrpc": "2.0", "method": "session/update"});

        assert_eq!(
            router.from_agent(ask.clone()),
            Route::ToEveryone { acp: ask }
        );
        assert_eq!(
            router.from_agent(update.clone()),
            Route::ToEveryone { acp: update }
        );
    }

    #[test]
    fn the_first_answer_closes_an_agent_request_and_a_later_one_is_refused() {
        let mut router = Router::default();
        router
            .from_agent(json!({"jsonrpc": "2.0", "id": 0, "method": "session/request_permission"}));

        let first = router.from_client(1, response(json!(0)));
        let second = router.from_client(2, response(json!(0)));

        assert_eq!(
            first,
            Route::ToAgent {
                acp: response(json!(0)),
                log: true
            }
        );
        assert_eq!(
            second,
            Route::AlreadyClosed {
                client: 2,
                id: json!(0)
            }
        );
    }

    #[test]
    fn the_agent_waits_while_one_of_its_requests_is_open() {
        let mut router = Router::default();
        router.from_agent(
            json!({"jsonrpc": "2.0", "id": "p", "method": "session/request_permission"}),
        );
        assert!(router.is_waiting());

        router.from_client(1, response(json!("p")));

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
