//! The `sessions` stream: the sessions a machine runs, and starting one.
//!
//! A client opens the stream for one request, and the server answers once
//! and ends it.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SessionsRequest {
    /// Every session the machine has, running or not.
    List,
    /// Starts a session of `agent`, one of the agents the machine's settings
    /// name, working in `cwd`, an absolute path on the machine: the one the
    /// agent kept as `resume`, or else a new one.
    Start {
        cwd: String,
        agent: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resume: Option<String>,
        /// Starts it in a new worktree of `cwd`'s repository, named so, rather
        /// than in `cwd` itself.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        worktree: Option<String>,
    },
    /// The sessions `agent` kept that worked in `cwd`, to continue one.
    Kept { agent: String, cwd: String },
    /// The list, then the list again each time it changes, until the client
    /// ends the stream.
    Watch,
    /// The names of the agents sessions can be started with.
    Agents,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SessionsReply {
    Sessions {
        sessions: Vec<Session>,
    },
    Started {
        session: Session,
    },
    /// The agents the machine's settings name, in the order of their names.
    Agents {
        agents: Vec<String>,
    },
    /// The sessions the agent kept, as it listed them.
    Kept {
        sessions: Vec<KeptSession>,
    },
    /// The request was not carried out, and why, in words for the user.
    Refused {
        reason: String,
    },
}

/// A session an agent kept, as it names it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeptSession {
    /// The agent's id for it, to continue it by.
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// When it last changed, in RFC 3339.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

/// A session as the machine keeps it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Session {
    /// What its `session/<id>` stream is named by.
    pub id: String,
    /// The directory it works in.
    pub cwd: String,
    /// The workspace the tree lists it under: the git repository its
    /// directory is in, named by its main worktree, or else the directory.
    pub workspace: String,
    /// The worktree of the workspace its directory is in, or the directory
    /// outside git.
    pub worktree: String,
    /// The name of the agent it runs, as the machine's settings give it.
    pub agent: String,
    /// When it started, in milliseconds since the Unix epoch.
    pub started: u64,
    /// Whether its session host is running, so its stream can be opened.
    pub running: bool,
    /// Whether its agent waits on the user: a permission to give or a
    /// question to answer. Never so for a session that is not running.
    pub waiting: bool,
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn round_trip_request(request: SessionsRequest, wire: Value) {
        assert_eq!(serde_json::to_value(&request).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<SessionsRequest>(wire).unwrap(),
            request
        );
    }

    fn round_trip_reply(reply: SessionsReply, wire: Value) {
        assert_eq!(serde_json::to_value(&reply).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<SessionsReply>(wire).unwrap(),
            reply
        );
    }

    fn session() -> (Session, Value) {
        (
            Session {
                id: "s1".into(),
                cwd: "/src/adroit".into(),
                workspace: "/src/adroit".into(),
                worktree: "/src/adroit".into(),
                agent: "claude".into(),
                started: 1_700_000_000_000,
                running: true,
                waiting: false,
            },
            json!({"id": "s1", "cwd": "/src/adroit", "workspace": "/src/adroit", "worktree": "/src/adroit", "agent": "claude", "started": 1_700_000_000_000u64, "running": true, "waiting": false}),
        )
    }

    #[test]
    fn watching_asks_for_nothing_more() {
        round_trip_request(SessionsRequest::Watch, json!({"op": "watch"}));
    }

    #[test]
    fn listing_asks_for_nothing_more() {
        round_trip_request(SessionsRequest::List, json!({"op": "list"}));
    }

    #[test]
    fn starting_names_the_workspace_and_the_agent() {
        round_trip_request(
            SessionsRequest::Start {
                cwd: "/src/adroit".into(),
                agent: "claude".into(),
                resume: None,
                worktree: None,
            },
            json!({"op": "start", "cwd": "/src/adroit", "agent": "claude"}),
        );
    }

    #[test]
    fn a_start_may_ask_for_a_new_worktree_by_name() {
        round_trip_request(
            SessionsRequest::Start {
                cwd: "/src/adroit".into(),
                agent: "claude".into(),
                resume: None,
                worktree: Some("fix login".into()),
            },
            json!({"op": "start", "cwd": "/src/adroit", "agent": "claude", "worktree": "fix login"}),
        );
    }

    #[test]
    fn the_list_carries_each_session() {
        let (session, wire) = session();
        round_trip_reply(
            SessionsReply::Sessions {
                sessions: vec![session],
            },
            json!({"op": "sessions", "sessions": [wire]}),
        );
    }

    #[test]
    fn a_started_session_is_named_back() {
        let (session, wire) = session();
        round_trip_reply(
            SessionsReply::Started { session },
            json!({"op": "started", "session": wire}),
        );
    }

    #[test]
    fn a_start_names_the_session_to_continue_when_it_continues_one() {
        round_trip_request(
            SessionsRequest::Start {
                cwd: "/src/adroit".into(),
                agent: "claude".into(),
                resume: Some("kept-1".into()),
                worktree: None,
            },
            json!({"op": "start", "cwd": "/src/adroit", "agent": "claude", "resume": "kept-1"}),
        );
    }

    #[test]
    fn the_sessions_an_agent_kept_are_named_with_what_it_told_of_them() {
        round_trip_request(
            SessionsRequest::Kept {
                agent: "claude".into(),
                cwd: "/src/adroit".into(),
            },
            json!({"op": "kept", "agent": "claude", "cwd": "/src/adroit"}),
        );
        round_trip_reply(
            SessionsReply::Kept {
                sessions: vec![KeptSession {
                    id: "kept-1".into(),
                    title: Some("earlier".into()),
                    updated_at: None,
                }],
            },
            json!({"op": "kept", "sessions": [{"id": "kept-1", "title": "earlier"}]}),
        );
    }

    #[test]
    fn asking_for_the_agents_asks_for_nothing_more() {
        round_trip_request(SessionsRequest::Agents, json!({"op": "agents"}));
    }

    #[test]
    fn the_agents_are_named() {
        round_trip_reply(
            SessionsReply::Agents {
                agents: vec!["claude".into(), "codex".into()],
            },
            json!({"op": "agents", "agents": ["claude", "codex"]}),
        );
    }

    #[test]
    fn a_refusal_says_why() {
        round_trip_reply(
            SessionsReply::Refused {
                reason: "no agent named x".into(),
            },
            json!({"op": "refused", "reason": "no agent named x"}),
        );
    }
}
