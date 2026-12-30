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
        /// What the new worktree is made on, when not what `cwd` works on.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<Fetched>,
        /// Initial ACP values, passed unchanged to session setup.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        config_options: Vec<serde_json::Value>,
        /// The folder those selected options were read for.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        options_cwd: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        profile_revision: Option<String>,
    },
    /// Starts a session as an agent's start through MCP does, choosing its
    /// profile, model, permissions, worktree and name.
    Launch(Launch),
    /// The changes of how sessions stand numbered after `since`; with none,
    /// only the number the next change will follow.
    Changes {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        since: Option<u64>,
    },
    /// Continues this Adroit session, keeping its name, with ACP values for
    /// the new agent to start with, passed unchanged as a start's are.
    Resume {
        id: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        config_options: Vec<serde_json::Value>,
    },
    /// Continues this conversation in the agent's native terminal interface.
    Native { id: String, cols: u16, rows: u16 },
    /// The terminal associated with this conversation, including an ended one.
    NativeStatus { id: String },
    /// Returns from an ended native terminal to the same conversation over ACP.
    ReturnNative { id: String, terminal: String },
    /// The sessions `agent` kept that worked in `cwd`, to continue one.
    Kept { agent: String, cwd: String },
    /// The opaque ACP startup snapshot, without creating a conversation.
    Options {
        agent: String,
        cwd: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        profile_revision: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resume: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        worktree: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<Fetched>,
    },
    /// The list, then the list again each time it changes, until the client
    /// ends the stream.
    Watch {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        viewer: Option<String>,
    },
    /// A foreground window displayed this completion, never a later one.
    Seen {
        id: String,
        viewer: String,
        through: u64,
    },
    /// The names of the agents sessions can be started with.
    Agents,
    /// Ends the running session `id` so another client can continue it: its
    /// agent stops, and the record stays, marked as released.
    Release { id: String },
    /// Puts the running session to sleep now: its agent stops, and the next
    /// input wakes it where it was.
    Sleep { id: String },
    /// Moves the session to `cwd`, an absolute path on the machine, where it
    /// goes on with its conversation. One that cannot sleep now, or whose
    /// agent does not go on there, stays where it was.
    Move {
        id: String,
        cwd: String,
        /// Moves it to a new worktree of `cwd`'s repository, named so.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        worktree: Option<String>,
        /// What the new worktree is made on, when not what `cwd` works on.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<Fetched>,
    },
    /// Closes the session: its agent stops when it runs, and the conversation
    /// stays, to be read and continued.
    Stop { id: String },
    /// Deletes an ended or sleeping session: listed no longer, and its log
    /// gone. Its agent's own record stays, for a new session to resume.
    Forget {
        id: String,
        /// Others to delete with it. One that cannot be is left out of the
        /// answer, and is told why when it is asked for by itself.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        more: Vec<String>,
    },
    /// Takes the workspace `path`, where no session works any more, out of
    /// the tree. It stays among the folders offered to start in, and is in
    /// the tree again once a session starts there.
    HideFolder { path: String },
    /// Puts the workspace the folder `path` belongs to in the tree, where it
    /// stays with nothing in it until it is hidden.
    AddFolder { path: String },
    /// Deletes the worktree at `path`, with what is not committed in it. Its
    /// branch and commits stay. One a session or a terminal still runs in is
    /// refused.
    DeleteWorktree { path: String },
    /// Sets a user name, or lets the agent name it again when empty.
    Rename { id: String, title: String },
    /// The processes the running session's agent started.
    Processes { id: String },
    /// What one of them, `pid` started at `started`, works in and listens on.
    ProcessDetails { id: String, pid: u32, started: u64 },
    /// Asks one of them to end: `pid`, started at `started`, so a reused pid
    /// names no other process.
    StopProcess {
        id: String,
        pid: u32,
        started: u64,
        /// End it at once, whether or not it would end when asked.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        force: bool,
        /// Stop what it started as well.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        with_children: bool,
    },
}

/// A change of how a session stands: its state, whether it waits on the
/// user, or whether it runs.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionChange {
    /// Its place among the changes, never repeated.
    pub seq: u64,
    /// When it was seen, in milliseconds since the Unix epoch.
    pub at_ms: u64,
    /// The session as it then stood.
    pub session: Session,
}

/// What a launch chooses. Each choice left out is the machine's default.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Launch {
    /// Where it works, an absolute path on the machine.
    pub cwd: String,
    /// The profile, by its id.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile: Option<String>,
    /// The agent the profile runs: with no profile, its default profile.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub agent: Option<String>,
    /// A model the profile offers in `cwd`, for this launch only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub model: Option<String>,
    /// acp-adapter's launch permission profile, passed on unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub permissions: Option<serde_json::Value>,
    /// A new worktree of `cwd`'s repository to work in, by its name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<String>,
    /// The revision the new worktree starts from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub base: Option<String>,
    /// Its first name, which the user's naming outranks.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// What a new worktree is made on, resolved by its version-control provider.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Fetched {
    /// The remote's branch `branch`: the worktree is on that branch.
    Branch { remote: String, branch: String },
    /// What the remote names `reference`, such as a pull request's head on
    /// GitHub, `refs/pull/12/head`: the worktree starts there.
    Reference { remote: String, reference: String },
    /// A local revision expression in the owning provider's syntax.
    Revision { revision: String },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SessionsReply {
    Options {
        cwd: String,
        /// `None` when the agent does not offer the ACP capability.
        options: Option<serde_json::Value>,
    },
    Native {
        id: String,
        terminal: Option<String>,
    },
    Sessions {
        sessions: Vec<Session>,
        /// The folders sessions worked in, kept beyond the sessions
        /// themselves, the latest first.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        folders: Vec<WorkedFolder>,
    },
    FolderHidden {
        path: String,
    },
    /// The workspace put in the tree.
    FolderAdded {
        path: String,
    },
    WorktreeDeleted {
        path: String,
    },
    Started {
        session: Session,
    },
    /// The changes asked for, oldest first. `next` is what to ask after them;
    /// `missed` tells that some asked for are no longer kept, so the sessions
    /// are to be listed anew.
    Changes {
        events: Vec<SessionChange>,
        next: u64,
        missed: bool,
    },
    /// The agents the machine's settings name, by their ids in order, and
    /// how each is named.
    Agents {
        agents: Vec<String>,
        #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
        labels: std::collections::BTreeMap<String, String>,
        /// The one a session starts with when none is chosen; none from an
        /// older server, or when no agent is named.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        default: Option<String>,
    },
    /// The sessions the agent kept, as it listed them.
    Kept {
        sessions: Vec<KeptSession>,
    },
    /// The session was released: `session` is the agent's own id of it, to
    /// continue it by with `agent` in `cwd`.
    Released {
        agent: String,
        cwd: String,
        session: String,
    },
    Slept {
        id: String,
    },
    /// The session as it runs in the folder it was moved to.
    Moved {
        session: Session,
    },
    Stopped {
        id: String,
    },
    Forgotten {
        id: String,
        /// The others gone with it: those asked for, and the ended sessions
        /// the conversations went on from.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        earlier: Vec<String>,
    },
    Renamed {
        session: Session,
    },
    Seen {
        id: String,
    },
    /// What the session's agent started, each followed by what it started.
    Processes {
        id: String,
        processes: Vec<SessionProcess>,
    },
    ProcessDetails {
        id: String,
        pid: u32,
        /// The folder it works in, when the machine tells it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        folder: Option<String>,
        /// The TCP ports it listens on, in order.
        ports: Vec<u16>,
    },
    ProcessStopped {
        id: String,
        pid: u32,
    },
    /// The agent opens no session until the user signs in to its account.
    SignInRequired {
        reason: String,
    },
    /// The request was not carried out, and why, in words for the user.
    Refused {
        reason: String,
    },
}

/// A folder a session worked in: its project, when it worked in a worktree of
/// its own, as that is where another one starts.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkedFolder {
    pub path: String,
    /// The workspace the tree lists it under.
    pub workspace: String,
    /// The agent that started there last; empty before any did.
    pub agent: String,
    /// When a session last started there, in milliseconds since the Unix epoch.
    pub started: u64,
    /// Whether the user took its workspace out of the tree.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hidden: bool,
}

/// A process a session's agent started.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionProcess {
    pub pid: u32,
    /// When it started, in seconds since the epoch.
    pub started: u64,
    pub name: String,
    pub command: String,
    /// Resident memory, in bytes.
    pub memory: u64,
    /// The process that started it. One the list does not hold is the agent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<u32>,
    /// The processor time it has used since it started, in milliseconds, over
    /// every core: two readings say how busy it was between them.
    #[serde(default)]
    pub cpu_time: u64,
}

/// A session an agent kept, as it names it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct KeptSession {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_revision: Option<String>,
    /// The agent's id for it, to continue it by.
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// When it last changed, in RFC 3339.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
}

/// How a conversation stands, apart from whether its host listens.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SessionState {
    Starting,
    Working,
    Waiting,
    Idle,
    Sleeping,
    Stopped,
    Suspended,
    Failed,
    Released,
}

/// How a conversation's last turn ended, where it ended by itself.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum TurnEnding {
    /// The agent needs the user to answer, decide or do something: it said so
    /// itself, or its answer ends with a question.
    Asked,
    /// Nothing the agent planned is left to do.
    Finished,
}

/// The host's root turn state and the last completed turn's log position.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct SessionActivity {
    pub state: SessionState,
    pub completed: u64,
    /// Whether work the agent started goes on in the background, which an
    /// idle agent can leave behind its turn.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub background: bool,
    /// How the last turn ended; none while one runs, when it was cut short
    /// or left its plan unfinished, and from a host too old to tell.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ending: Option<TurnEnding>,
    /// When the user last cut a turn short, as Unix time in milliseconds.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cancelled: Option<u64>,
}

/// The session another answers to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Parent {
    /// The conversation's code.
    pub code: String,
    /// Whether it is there to be told and to answer: running or asleep, and
    /// told when it last had to be.
    pub present: bool,
}

/// A session as the machine keeps it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Session {
    /// Where project-free work is shown, without changing its repository.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scratch: Option<crate::place::ScratchPlace>,
    /// What its `session/<id>` stream is named by.
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
    /// Whether the user gave it its title, which its agent cannot replace.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub named_by_user: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<SessionState>,
    #[serde(default, skip_serializing_if = "is_zero")]
    pub completed: u64,
    /// Whether work its agent started goes on in the background. Never so
    /// for a session that is not running.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub background: bool,
    /// How the last turn of an idle or sleeping session ended, as its host
    /// tells it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ending: Option<TurnEnding>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub unread: bool,
    /// The session that manages it, whose words count here as the user's.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<Parent>,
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
    /// The revision of the agent's profile it runs with, which the profile
    /// may have moved on from since.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub profile_revision: Option<String>,
    /// When it started, in milliseconds since the Unix epoch.
    pub started: u64,
    /// Whether its session host is running, so its stream can be opened.
    pub running: bool,
    /// Whether its agent waits on the user: a permission to give or a
    /// question to answer. Never so for a session that is not running.
    pub waiting: bool,
    /// Whether it was released to be continued elsewhere: its agent's own
    /// record goes on there, not here.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub released: bool,
    /// When it was closed, in milliseconds since the Unix epoch; none while
    /// it is not.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub closed: Option<u64>,
}

fn is_zero(value: &u64) -> bool {
    *value == 0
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
                profile_revision: None,
                parent: None,
                scratch: None,
                id: "s1".into(),
                title: None,
                code: None,
                state: None,
                completed: 0,
                background: false,
                ending: None,
                unread: false,
                cwd: "/src/adroit".into(),
                workspace: "/src/adroit".into(),
                worktree: "/src/adroit".into(),
                agent: "claude".into(),
                started: 1_700_000_000_000,
                running: true,
                waiting: false,
                named_by_user: false,
                released: false,
                closed: None,
            },
            json!({"id": "s1", "cwd": "/src/adroit", "workspace": "/src/adroit", "worktree": "/src/adroit", "agent": "claude", "started": 1_700_000_000_000u64, "running": true, "waiting": false}),
        )
    }

    #[test]
    fn a_session_says_the_user_named_it_only_when_they_did() {
        let (mut named, mut wire) = session();
        named.named_by_user = true;
        wire["named_by_user"] = json!(true);
        assert_eq!(serde_json::to_value(&named).unwrap(), wire);
        assert_eq!(serde_json::from_value::<Session>(wire).unwrap(), named);
    }

    #[test]
    fn scratch_grouping_does_not_replace_the_real_repository_identity() {
        let (_, mut wire) = session();
        wire["scratch"] =
            json!({"root":"/data/scratch", "directory":"/data/scratch/repo", "temporary":false});
        let parsed: Session = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), wire);
    }

    #[test]
    fn work_left_in_the_background_is_told_beside_the_state() {
        let (_, mut wire) = session();
        wire["state"] = json!("idle");
        wire["background"] = json!(true);
        let parsed: Session = serde_json::from_value(wire.clone()).unwrap();
        assert!(parsed.background);
        assert_eq!(serde_json::to_value(parsed).unwrap(), wire);

        let older: SessionActivity =
            serde_json::from_value(json!({"state": "idle", "completed": 3})).unwrap();
        assert!(!older.background);
    }

    #[test]
    fn how_the_last_turn_ended_is_told_beside_the_state() {
        for (ending, told) in [
            (TurnEnding::Asked, "asked"),
            (TurnEnding::Finished, "finished"),
        ] {
            let (_, mut wire) = session();
            wire["state"] = json!("idle");
            wire["ending"] = json!(told);
            let parsed: Session = serde_json::from_value(wire.clone()).unwrap();
            assert_eq!(parsed.ending, Some(ending));
            assert_eq!(serde_json::to_value(parsed).unwrap(), wire);
        }
        let older: SessionActivity =
            serde_json::from_value(json!({"state": "idle", "completed": 3})).unwrap();
        assert_eq!(older.ending, None);
    }

    #[test]
    fn a_folder_worked_in_is_told_beside_the_sessions_and_can_be_hidden() {
        round_trip_reply(
            SessionsReply::Sessions {
                sessions: vec![],
                folders: vec![WorkedFolder {
                    path: "/src/app/api".into(),
                    workspace: "/src/app".into(),
                    agent: "claude".into(),
                    started: 7,
                    hidden: true,
                }],
            },
            json!({"op": "sessions", "sessions": [], "folders": [
                {"path": "/src/app/api", "workspace": "/src/app", "agent": "claude", "started": 7, "hidden": true}
            ]}),
        );
        round_trip_request(
            SessionsRequest::HideFolder {
                path: "/src/app".into(),
            },
            json!({"op": "hide_folder", "path": "/src/app"}),
        );
    }

    #[test]
    fn a_start_that_needs_a_sign_in_is_told_apart_from_one_refused() {
        round_trip_reply(
            SessionsReply::SignInRequired {
                reason: "signed out".into(),
            },
            json!({"op": "sign_in_required", "reason": "signed out"}),
        );
    }

    #[test]
    fn watching_asks_for_nothing_more() {
        round_trip_request(
            SessionsRequest::Watch { viewer: None },
            json!({"op": "watch"}),
        );
    }

    #[test]
    fn changes_are_asked_for_after_a_number_or_from_now() {
        round_trip_request(
            SessionsRequest::Changes { since: None },
            json!({"op": "changes"}),
        );
        round_trip_request(
            SessionsRequest::Changes { since: Some(7) },
            json!({"op": "changes", "since": 7}),
        );
        let (session, wire) = session();
        round_trip_reply(
            SessionsReply::Changes {
                events: vec![SessionChange {
                    seq: 8,
                    at_ms: 9,
                    session,
                }],
                next: 8,
                missed: false,
            },
            json!({"op": "changes", "events": [{"seq": 8, "at_ms": 9, "session": wire}], "next": 8, "missed": false}),
        );
    }

    #[test]
    fn a_session_is_continued_by_its_id_with_the_settings_chosen_for_it() {
        round_trip_request(
            SessionsRequest::Resume {
                id: "s1".into(),
                config_options: Vec::new(),
            },
            json!({"op": "resume", "id": "s1"}),
        );
        let chosen = vec![json!({"configId": "model", "type": "id", "value": "opus"})];
        round_trip_request(
            SessionsRequest::Resume {
                id: "s1".into(),
                config_options: chosen.clone(),
            },
            json!({"op": "resume", "id": "s1", "config_options": chosen}),
        );
    }

    #[test]
    fn an_ended_session_is_forgotten_by_its_id() {
        round_trip_request(
            SessionsRequest::Forget {
                id: "s1".into(),
                more: vec![],
            },
            json!({"op": "forget", "id": "s1"}),
        );
        round_trip_request(
            SessionsRequest::Forget {
                id: "s1".into(),
                more: vec!["s2".into()],
            },
            json!({"op": "forget", "id": "s1", "more": ["s2"]}),
        );
        round_trip_reply(
            SessionsReply::Forgotten {
                id: "s1".into(),
                earlier: vec![],
            },
            json!({"op": "forgotten", "id": "s1"}),
        );
    }

    #[test]
    fn a_launch_carries_only_the_choices_made() {
        round_trip_request(
            SessionsRequest::Launch(Launch {
                cwd: "/src/api".into(),
                agent: Some("codex".into()),
                model: Some("gpt".into()),
                permissions: Some(json!("read_only")),
                ..Launch::default()
            }),
            json!({"op": "launch", "cwd": "/src/api", "agent": "codex", "model": "gpt", "permissions": "read_only"}),
        );
    }

    #[test]
    fn listing_asks_for_nothing_more() {
        round_trip_request(SessionsRequest::List, json!({"op": "list"}));
    }

    #[test]
    fn native_actions_name_the_source_and_terminal_without_provider_commands() {
        for wire in [
            json!({"op":"native", "id":"s1", "cols":80, "rows":24}),
            json!({"op":"native_status", "id":"s1"}),
            json!({"op":"return_native", "id":"s1", "terminal":"t1"}),
        ] {
            let request: SessionsRequest = serde_json::from_value(wire.clone()).unwrap();
            assert_eq!(serde_json::to_value(request).unwrap(), wire);
        }
        for terminal in [json!(null), json!("t1")] {
            let wire = json!({"op":"native", "id":"s1", "terminal":terminal});
            let reply: SessionsReply = serde_json::from_value(wire.clone()).unwrap();
            assert_eq!(serde_json::to_value(reply).unwrap(), wire);
        }
    }

    #[test]
    fn starting_names_the_workspace_and_the_agent() {
        round_trip_request(
            SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: "/src/adroit".into(),
                agent: "claude".into(),
                resume: None,
                worktree: None,
                from: None,
            },
            json!({"op": "start", "cwd": "/src/adroit", "agent": "claude"}),
        );
    }

    #[test]
    fn a_start_may_ask_for_a_new_worktree_by_name() {
        round_trip_request(
            SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: "/src/adroit".into(),
                agent: "claude".into(),
                resume: None,
                worktree: Some("fix login".into()),
                from: None,
            },
            json!({"op": "start", "cwd": "/src/adroit", "agent": "claude", "worktree": "fix login"}),
        );
    }

    #[test]
    fn a_new_worktree_may_be_made_on_what_a_remote_has() {
        round_trip_request(
            SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: "/src/adroit".into(),
                agent: "claude".into(),
                resume: None,
                worktree: Some("pr-12".into()),
                from: Some(Fetched::Reference {
                    remote: "origin".into(),
                    reference: "refs/pull/12/head".into(),
                }),
            },
            json!({"op": "start", "cwd": "/src/adroit", "agent": "claude", "worktree": "pr-12",
                "from": {"kind": "reference", "remote": "origin", "reference": "refs/pull/12/head"}}),
        );
        round_trip_request(
            SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: "/src/adroit".into(),
                agent: "claude".into(),
                resume: None,
                worktree: Some("fix".into()),
                from: Some(Fetched::Branch {
                    remote: "origin".into(),
                    branch: "fix".into(),
                }),
            },
            json!({"op": "start", "cwd": "/src/adroit", "agent": "claude", "worktree": "fix",
                "from": {"kind": "branch", "remote": "origin", "branch": "fix"}}),
        );
    }

    #[test]
    fn the_list_carries_each_session() {
        let (session, wire) = session();
        round_trip_reply(
            SessionsReply::Sessions {
                sessions: vec![session],
                folders: vec![],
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
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: "/src/adroit".into(),
                agent: "claude".into(),
                resume: Some("kept-1".into()),
                worktree: None,
                from: None,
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
                    profile_revision: None,
                    id: "kept-1".into(),
                    title: Some("earlier".into()),
                    updated_at: None,
                }],
            },
            json!({"op": "kept", "sessions": [{"id": "kept-1", "title": "earlier"}]}),
        );
    }

    #[test]
    fn a_move_names_the_folder_and_the_worktree_to_make_in_it_when_one_is() {
        round_trip_request(
            SessionsRequest::Move {
                id: "s1".into(),
                cwd: "/work".into(),
                worktree: None,
                from: None,
            },
            json!({"op": "move", "id": "s1", "cwd": "/work"}),
        );
        round_trip_request(
            SessionsRequest::Move {
                id: "s1".into(),
                cwd: "/work".into(),
                worktree: Some("fix".into()),
                from: Some(Fetched::Revision {
                    revision: "main".into(),
                }),
            },
            json!({"op": "move", "id": "s1", "cwd": "/work", "worktree": "fix",
                   "from": {"kind": "revision", "revision": "main"}}),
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
                agents: vec!["claude".into(), "work".into()],
                labels: [
                    ("claude".to_string(), "Claude Code".to_string()),
                    ("work".to_string(), "Codex (work)".to_string()),
                ]
                .into(),
                default: Some("work".into()),
            },
            json!({"op": "agents", "agents": ["claude", "work"],
                   "labels": {"claude": "Claude Code", "work": "Codex (work)"},
                   "default": "work"}),
        );
        round_trip_reply(
            SessionsReply::Agents {
                agents: vec!["claude".into()],
                labels: Default::default(),
                default: None,
            },
            json!({"op": "agents", "agents": ["claude"]}),
        );
    }

    #[test]
    fn a_session_is_put_to_sleep_by_its_id() {
        round_trip_request(
            SessionsRequest::Sleep { id: "s1".into() },
            json!({"op":"sleep", "id":"s1"}),
        );
        round_trip_reply(
            SessionsReply::Slept { id: "s1".into() },
            json!({"op":"slept", "id":"s1"}),
        );
    }

    #[test]
    fn stopping_keeps_the_session_by_its_id() {
        round_trip_request(
            SessionsRequest::Stop { id: "s1".into() },
            json!({"op":"stop", "id":"s1"}),
        );
        round_trip_reply(
            SessionsReply::Stopped { id: "s1".into() },
            json!({"op":"stopped", "id":"s1"}),
        );
    }

    #[test]
    fn a_session_lists_and_stops_the_processes_its_agent_started() {
        round_trip_request(
            SessionsRequest::Processes { id: "s1".into() },
            json!({"op":"processes", "id":"s1"}),
        );
        round_trip_reply(
            SessionsReply::Processes {
                id: "s1".into(),
                processes: vec![SessionProcess {
                    pid: 104,
                    started: 1_796_781_600,
                    name: "node".into(),
                    command: "node server.js".into(),
                    memory: 52_428_800,
                    parent: Some(102),
                    cpu_time: 1500,
                }],
            },
            json!({"op":"processes", "id":"s1", "processes":[
                {"pid":104, "started":1_796_781_600, "name":"node", "command":"node server.js", "memory":52_428_800, "parent":102, "cpu_time":1500}
            ]}),
        );
        round_trip_request(
            SessionsRequest::StopProcess {
                id: "s1".into(),
                pid: 104,
                started: 1_796_781_600,
                force: false,
                with_children: false,
            },
            json!({"op":"stop_process", "id":"s1", "pid":104, "started":1_796_781_600}),
        );
        round_trip_request(
            SessionsRequest::StopProcess {
                id: "s1".into(),
                pid: 104,
                started: 1_796_781_600,
                force: true,
                with_children: true,
            },
            json!({"op":"stop_process", "id":"s1", "pid":104, "started":1_796_781_600,
                "force":true, "with_children":true}),
        );
        round_trip_request(
            SessionsRequest::ProcessDetails {
                id: "s1".into(),
                pid: 104,
                started: 1_796_781_600,
            },
            json!({"op":"process_details", "id":"s1", "pid":104, "started":1_796_781_600}),
        );
        round_trip_reply(
            SessionsReply::ProcessDetails {
                id: "s1".into(),
                pid: 104,
                folder: Some("/w".into()),
                ports: vec![5173],
            },
            json!({"op":"process_details", "id":"s1", "pid":104, "folder":"/w", "ports":[5173]}),
        );
        round_trip_reply(
            SessionsReply::ProcessStopped {
                id: "s1".into(),
                pid: 104,
            },
            json!({"op":"process_stopped", "id":"s1", "pid":104}),
        );
    }

    #[test]
    fn releasing_names_the_session() {
        round_trip_request(
            SessionsRequest::Release { id: "s1".into() },
            json!({"op": "release", "id": "s1"}),
        );
    }

    #[test]
    fn a_released_session_is_named_as_its_agent_names_it_to_continue_it_by() {
        round_trip_reply(
            SessionsReply::Released {
                agent: "claude".into(),
                cwd: "/src/adroit".into(),
                session: "sess-1".into(),
            },
            json!({"op": "released", "agent": "claude", "cwd": "/src/adroit", "session": "sess-1"}),
        );
    }

    #[test]
    fn a_released_session_says_so_in_the_list() {
        let (mut session, mut wire) = session();
        session.released = true;
        wire["released"] = json!(true);
        round_trip_reply(
            SessionsReply::Sessions {
                sessions: vec![session],
                folders: vec![],
            },
            json!({"op": "sessions", "sessions": [wire]}),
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
    #[test]
    fn startup_options_keep_the_opaque_acp_response_and_values() {
        round_trip_request(
            SessionsRequest::Options {
                worktree: None,
                profile_revision: None,
                from: None,
                agent: "native".into(),
                cwd: "/future".into(),
                resume: Some("kept".into()),
            },
            json!({"op":"options", "agent":"native", "cwd":"/future", "resume":"kept"}),
        );
        let values = json!([{"configId":"future", "type":"_native", "value":{"one":true}}]);
        let wire = json!({"op":"start", "agent":"native", "cwd":"/work", "config_options":values, "options_cwd":"/work"});
        let request: SessionsRequest = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(request).unwrap(), wire);
        let wire = json!({"op":"options", "cwd":"/future", "options":{"configOptions":[{"native":"opaque"}], "_meta":{"extra":17}}});
        let reply: SessionsReply = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(reply).unwrap(), wire);
    }
    #[test]
    fn startup_options_can_resolve_a_future_worktree_on_the_offered_base() {
        let wire = json!({"op":"options", "agent":"native", "cwd":"/repo", "worktree":"pr-12", "from":{"kind":"reference", "remote":"origin", "reference":"refs/pull/12/head"}});
        let request: SessionsRequest = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(request).unwrap(), wire);
    }
}
