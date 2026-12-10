//! The tools an agent is given, and what each does, through [`Adroit`].

use std::future::Future;

use adroit_protocol::sessions::Session;
use serde_json::{Value, json};

use crate::conversation::messages;

/// Where the sessions listed by a tool work; neither filter changes them.
#[derive(Clone, Copy, Debug, Default)]
pub struct SessionsFilter<'a> {
    pub repo: Option<&'a str>,
    pub dir: Option<&'a str>,
}

/// What the tools ask of the machine. Errors are told to the agent as they
/// are.
pub trait Adroit {
    /// Whether a native thread is the conversation this session host opened.
    fn authorize_thread(&self, thread: &str) -> impl Future<Output = Result<(), String>>;
    /// The machine's sessions.
    fn sessions(
        &self,
        filter: SessionsFilter<'_>,
    ) -> impl Future<Output = Result<Vec<Session>, String>>;
    /// Starts a session running `agent` in `cwd`, in a new worktree named
    /// `worktree` when one is given; its id.
    fn start(
        &self,
        cwd: &str,
        agent: &str,
        worktree: Option<&str>,
    ) -> impl Future<Output = Result<String, String>>;
    /// Prompts the session `id` with `text`, not waiting for its answer.
    fn prompt(&self, id: &str, text: &str) -> impl Future<Output = Result<(), String>>;
    /// The last `count` or so ACP messages the session `id` logged, in order.
    fn logged(&self, id: &str, count: u64) -> impl Future<Output = Result<Vec<Value>, String>>;
    /// Names a session as its agent, preserving a name the user gave it.
    fn rename(&self, id: &str, name: &str) -> impl Future<Output = Result<String, String>>;
    /// Closes the calling session, leaving its conversation stopped in Adroit.
    fn close(&self, id: &str) -> impl Future<Output = Result<(), String>>;
    /// Stops the session `id`'s agent, keeping its record to be continued.
    fn release(&self, id: &str) -> impl Future<Output = Result<(), String>>;
}

/// How many messages `read_session` gives when not told.
const READ_BY_DEFAULT: u64 = 20;

/// How many logged ACP messages are read for each message asked for: an
/// answer arrives in many chunks.
const LOGGED_PER_MESSAGE: u64 = 200;

/// The most logged ACP messages one reading reads, so a session that said
/// little over a long log is not read whole.
const MOST_LOGGED: u64 = 1 << 16;

/// The tools, as `tools/list` answers them.
pub fn tools() -> Value {
    let id = json!({"type": "string", "description": "The session's id or short code, as `sessions` lists it."});
    json!([
        {
            "name": "sessions",
            "description": "List the machine's Adroit sessions: each one's id, folder, agent and state. The one marked `yours` is the session calling.",
            "inputSchema": {"type": "object", "properties": {
                "repo":{"type":"string", "description":"An absolute folder in the repository to list, across its worktrees."},
                "dir":{"type":"string", "description":"An absolute folder; include sessions working there or below it."}
            }},
        },
        {
            "name": "start_session",
            "description": "Start a new Adroit session and send it a first prompt. It works beside this one, shown to the user in Adroit; it does not answer to you.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "prompt": {"type": "string", "description": "The first prompt."},
                    "cwd": {"type": "string", "description": "The folder it works in; this session's when left out."},
                    "agent": {"type": "string", "description": "The agent it runs, as `sessions` names agents; this session's when left out."},
                    "worktree": {"type": "string", "description": "A name for a new worktree of the folder's repository to work in, instead of the folder itself."},
                },
                "required": ["prompt"],
            },
        },
        {
            "name": "send",
            "description": "Queue a peer message for another Adroit session's next turn. Acceptance does not mean it has run. Read its answer with `read_session`.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "to": id,
                    "body": {"type": "string", "description": "The message."},
                },
                "required": ["to", "body"],
            },
        },
        {
            "name": "read_session",
            "description": "Read the last messages of an Adroit session's conversation: what was prompted and what its agent answered. Stopped and sleeping conversations are read from their saved history without starting their agents.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "id": id,
                    "last": {"type": "integer", "minimum": 1, "description": format!("How many messages; {READ_BY_DEFAULT} when left out.")},
                },
                "required": ["id"],
            },
        },
        {
            "name": "rename_session",
            "description": "Name your own session for the work it does, in the user's language. Name it after the first answer and when its goal changes; keep a name the user gave it when refused.",
            "inputSchema": {"type":"object", "properties":{"name":{"type":"string", "minLength":1}}, "required":["name"], "additionalProperties":false},
        },
        {
            "name": "close_session",
            "description": "End your own session after the user has agreed to close it and you have summarized its state. Call this last; the answer is sent before the session stops, and its conversation stays available to continue.",
            "inputSchema": {"type":"object", "properties":{}, "additionalProperties":false},
        },
        {
            "name": "stop_session",
            "description": "Stop an Adroit session's agent; it can be continued later. Left out, `id` is this session, which stops once this answer is sent.",
            "inputSchema": {"type": "object", "properties": {"id": id}},
        },
    ])
}

/// Runs the tool `name` with `arguments` for the session `caller`: what to
/// tell the agent, as text.
pub async fn call(
    adroit: &impl Adroit,
    caller: &str,
    name: &str,
    arguments: &Value,
) -> Result<String, String> {
    match name {
        "sessions" => {
            let sessions = adroit
                .sessions(SessionsFilter {
                    repo: optional(arguments, "repo")?,
                    dir: optional(arguments, "dir")?,
                })
                .await?;
            let listed: Vec<Value> = sessions
                .iter()
                .map(|session| {
                    let mut listed = json!({
                        "id": session.id,
                        "cwd": session.cwd,
                        "agent": session.agent,
                        "state": state(session),
                        "yours": session.id == caller,
                    });
                    if let Some(code) = &session.code {
                        listed["code"] = json!(code);
                    }
                    if let Some(title) = &session.title {
                        listed["title"] = json!(title);
                    }
                    listed
                })
                .collect();
            Ok(Value::Array(listed).to_string())
        }
        "start_session" => {
            let prompt = text(arguments, "prompt")?;
            let (cwd, agent) = match (optional(arguments, "cwd")?, optional(arguments, "agent")?) {
                (Some(cwd), Some(agent)) => (cwd.to_string(), agent.to_string()),
                (cwd, agent) => {
                    let sessions = adroit.sessions(SessionsFilter::default()).await?;
                    let own = sessions
                        .iter()
                        .find(|session| session.id == caller)
                        .ok_or("this session is not among the machine's; name `cwd` and `agent`")?;
                    (
                        cwd.unwrap_or(&own.cwd).to_string(),
                        agent.unwrap_or(&own.agent).to_string(),
                    )
                }
            };
            let id = adroit
                .start(&cwd, &agent, optional(arguments, "worktree")?)
                .await?;
            adroit
                .prompt(&id, prompt)
                .await
                .map_err(|e| format!("the session {id} started, but was not prompted: {e}"))?;
            Ok(json!({"id": id}).to_string())
        }
        "send" => {
            let to = text(arguments, "to")?;
            if to == caller {
                return Err("a session cannot prompt itself".into());
            }
            adroit.prompt(to, text(arguments, "body")?).await?;
            Ok(format!("Queued for {to}."))
        }
        "read_session" => {
            let id = text(arguments, "id")?;
            let last = match arguments.get("last") {
                None | Some(Value::Null) => READ_BY_DEFAULT,
                Some(last) => last
                    .as_u64()
                    .filter(|last| *last > 0)
                    .ok_or("`last` is a count of messages, from 1")?,
            };
            // Read further back until a message before those shown is seen,
            // so the first shown is whole, or the log has no more.
            let mut count = last.saturating_mul(LOGGED_PER_MESSAGE);
            let said = loop {
                let logged = adroit.logged(id, count).await?;
                let said = messages(&logged);
                if said.len() as u64 > last || (logged.len() as u64) < count || count >= MOST_LOGGED
                {
                    break said;
                }
                count = count.saturating_mul(4).min(MOST_LOGGED);
            };
            let skip = said
                .len()
                .saturating_sub(usize::try_from(last).unwrap_or(usize::MAX));
            let shown: Vec<Value> = said[skip..]
                .iter()
                .map(|message| json!({"from": message.from.name(), "text": message.text}))
                .collect();
            Ok(Value::Array(shown).to_string())
        }
        "rename_session" => {
            let name = text(arguments, "name")?.trim();
            if name.is_empty() {
                return Err("a session name cannot be empty".into());
            }
            let name = adroit.rename(caller, name).await?;
            Ok(json!({"name":name}).to_string())
        }
        "close_session" => {
            adroit.close(caller).await?;
            Ok(json!({"closing":true}).to_string())
        }
        "stop_session" => {
            let id = optional(arguments, "id")?.unwrap_or(caller);
            adroit.release(id).await?;
            Ok(format!("Stopped {id}."))
        }
        _ => Err(format!("there is no tool named {name}")),
    }
}

fn state(session: &Session) -> &'static str {
    use adroit_protocol::sessions::SessionState;
    if let Some(state) = session.state {
        return match state {
            SessionState::Starting => "starting",
            SessionState::Working => "working",
            SessionState::Waiting => "waiting on the user",
            SessionState::Idle => "idle",
            SessionState::Sleeping => "sleeping",
            SessionState::Stopped => "stopped",
            SessionState::Suspended => "interrupted",
            SessionState::Failed => "failed",
            SessionState::Released => "released",
        };
    }
    if session.released {
        "released"
    } else if !session.running {
        "stopped"
    } else if session.waiting {
        "waiting on the user"
    } else {
        "running"
    }
}

fn text<'a>(arguments: &'a Value, key: &str) -> Result<&'a str, String> {
    optional(arguments, key)?.ok_or_else(|| format!("`{key}` is needed"))
}

fn optional<'a>(arguments: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    match arguments.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value)),
        Some(_) => Err(format!("`{key}` is a string")),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use std::cell::RefCell;

    use super::*;

    /// A machine that records what it is asked and answers from `sessions`
    /// and `logged`.
    #[derive(Default)]
    pub(crate) struct Fake {
        pub(crate) sessions: Vec<Session>,
        pub(crate) logged: Vec<Value>,
        pub(crate) asked: RefCell<Vec<String>>,
    }

    impl Adroit for Fake {
        async fn authorize_thread(&self, thread: &str) -> Result<(), String> {
            if thread == "me" {
                Ok(())
            } else {
                Err("only the session's own conversation can act for it".into())
            }
        }
        async fn sessions(&self, filter: SessionsFilter<'_>) -> Result<Vec<Session>, String> {
            if filter.repo.is_some() || filter.dir.is_some() {
                self.asked
                    .borrow_mut()
                    .push(format!("sessions {:?} {:?}", filter.repo, filter.dir));
            }
            Ok(self.sessions.clone())
        }
        async fn start(
            &self,
            cwd: &str,
            agent: &str,
            worktree: Option<&str>,
        ) -> Result<String, String> {
            self.asked
                .borrow_mut()
                .push(format!("start {cwd} {agent} {worktree:?}"));
            Ok("new".into())
        }
        async fn prompt(&self, id: &str, text: &str) -> Result<(), String> {
            self.asked.borrow_mut().push(format!("prompt {id} {text}"));
            Ok(())
        }
        async fn logged(&self, id: &str, count: u64) -> Result<Vec<Value>, String> {
            self.asked.borrow_mut().push(format!("logged {id} {count}"));
            let skip = self
                .logged
                .len()
                .saturating_sub(usize::try_from(count).unwrap());
            Ok(self.logged[skip..].to_vec())
        }
        async fn rename(&self, id: &str, name: &str) -> Result<String, String> {
            self.asked.borrow_mut().push(format!("rename {id} {name}"));
            Ok(name.into())
        }
        async fn close(&self, id: &str) -> Result<(), String> {
            self.asked.borrow_mut().push(format!("close {id}"));
            Ok(())
        }
        async fn release(&self, id: &str) -> Result<(), String> {
            self.asked.borrow_mut().push(format!("release {id}"));
            Ok(())
        }
    }

    pub(crate) fn session(id: &str, running: bool, waiting: bool) -> Session {
        Session {
            scratch: None,
            title: None,
            code: None,
            state: None,
            completed: 0,
            unread: false,
            id: id.into(),
            cwd: format!("/src/{id}"),
            workspace: format!("/src/{id}"),
            worktree: format!("/src/{id}"),
            agent: "claude".into(),
            started: 0,
            running,
            waiting,
            released: false,
        }
    }

    async fn run(fake: &Fake, name: &str, arguments: Value) -> Result<Value, String> {
        call(fake, "me", name, &arguments)
            .await
            .map(|text| serde_json::from_str(&text).unwrap_or(Value::String(text)))
    }

    #[tokio::test]
    async fn sessions_are_listed_with_their_state_and_the_caller_marked() {
        let fake = Fake {
            sessions: vec![
                session("me", true, false),
                session("other", true, true),
                session("old", false, false),
            ],
            ..Fake::default()
        };

        let listed = run(&fake, "sessions", json!({})).await.unwrap();

        assert_eq!(
            listed,
            json!([
                {"id": "me", "cwd": "/src/me", "agent": "claude", "state": "running", "yours": true},
                {"id": "other", "cwd": "/src/other", "agent": "claude", "state": "waiting on the user", "yours": false},
                {"id": "old", "cwd": "/src/old", "agent": "claude", "state": "stopped", "yours": false},
            ])
        );
    }

    #[tokio::test]
    async fn a_session_started_works_where_the_caller_does_unless_told_and_is_prompted() {
        let fake = Fake {
            sessions: vec![session("me", true, false)],
            ..Fake::default()
        };

        let started = run(
            &fake,
            "start_session",
            json!({"prompt": "Fix it", "worktree": "fix"}),
        )
        .await
        .unwrap();
        run(
            &fake,
            "start_session",
            json!({"prompt": "Go", "cwd": "/elsewhere", "agent": "codex"}),
        )
        .await
        .unwrap();

        assert_eq!(started, json!({"id": "new"}));
        assert_eq!(
            *fake.asked.borrow(),
            [
                "start /src/me claude Some(\"fix\")",
                "prompt new Fix it",
                "start /elsewhere codex None",
                "prompt new Go",
            ]
        );
    }

    #[tokio::test]
    async fn a_session_prompts_another_but_never_itself() {
        let fake = Fake::default();

        run(
            &fake,
            "send",
            json!({"to": "other", "body": "Rebase please"}),
        )
        .await
        .unwrap();
        let itself = run(&fake, "send", json!({"to": "me", "body": "Hi"})).await;

        assert_eq!(*fake.asked.borrow(), ["prompt other Rebase please"]);
        assert_eq!(itself, Err("a session cannot prompt itself".into()));
    }

    #[tokio::test]
    async fn reading_a_session_gives_its_last_messages_as_words() {
        let fake = Fake {
            logged: vec![
                json!({"method": "session/prompt", "params": {"prompt": [{"type": "text", "text": "One"}]}}),
                json!({"method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": "Two"}}}}),
                json!({"method": "session/prompt", "params": {"prompt": [{"type": "text", "text": "Three"}]}}),
            ],
            ..Fake::default()
        };

        let read = run(&fake, "read_session", json!({"id": "other", "last": 2}))
            .await
            .unwrap();

        assert_eq!(
            read,
            json!([{"from": "agent", "text": "Two"}, {"from": "user", "text": "Three"}])
        );
        assert_eq!(*fake.asked.borrow(), ["logged other 400"]);
    }

    #[tokio::test]
    async fn a_message_longer_than_was_first_read_is_read_back_whole() {
        let chunk = |text: &str| json!({"method": "session/update", "params": {"update": {"sessionUpdate": "agent_message_chunk", "messageId": "a", "content": {"type": "text", "text": text}}}});
        let mut logged = vec![
            json!({"method": "session/prompt", "params": {"prompt": [{"type": "text", "text": "Go"}]}}),
        ];
        logged.extend((0..450).map(|_| chunk("x")));
        let fake = Fake {
            logged,
            ..Fake::default()
        };

        let read = run(&fake, "read_session", json!({"id": "other", "last": 1}))
            .await
            .unwrap();

        assert_eq!(read, json!([{"from": "agent", "text": "x".repeat(450)}]));
    }

    #[tokio::test]
    async fn stopping_with_no_id_stops_the_caller() {
        let fake = Fake::default();

        run(&fake, "stop_session", json!({})).await.unwrap();
        run(&fake, "stop_session", json!({"id": "other"}))
            .await
            .unwrap();

        assert_eq!(*fake.asked.borrow(), ["release me", "release other"]);
    }

    #[tokio::test]
    async fn arguments_of_the_wrong_shape_are_told_to_the_agent() {
        let fake = Fake::default();

        assert_eq!(
            run(&fake, "send", json!({"to": "other"})).await,
            Err("`body` is needed".into())
        );
        assert_eq!(
            run(&fake, "read_session", json!({"id": "other", "last": 0})).await,
            Err("`last` is a count of messages, from 1".into())
        );
        assert_eq!(
            run(&fake, "nothing", json!({})).await,
            Err("there is no tool named nothing".into())
        );
    }
    #[tokio::test]
    async fn naming_and_closing_apply_only_to_the_calling_session() {
        let fake = Fake::default();
        let renamed = run(
            &fake,
            "rename_session",
            json!({"name":"Fix login", "id":"someone-else"}),
        )
        .await
        .unwrap();
        let closed = run(&fake, "close_session", json!({"id":"someone-else"}))
            .await
            .unwrap();
        assert_eq!(renamed, json!({"name":"Fix login"}));
        assert_eq!(closed, json!({"closing":true}));
        assert_eq!(*fake.asked.borrow(), ["rename me Fix login", "close me"]);
    }

    #[tokio::test]
    async fn an_empty_agent_name_cannot_release_the_users_name() {
        let fake = Fake::default();
        assert!(
            run(&fake, "rename_session", json!({"name":" \t "}))
                .await
                .is_err()
        );
        assert!(fake.asked.borrow().is_empty());
    }
    #[tokio::test]
    async fn session_filters_have_to_name_folders_instead_of_being_silently_ignored() {
        let fake = Fake::default();
        for filter in [json!({"repo":42}), json!({"dir":["/work"]})] {
            assert!(run(&fake, "sessions", filter).await.is_err());
        }
    }
    #[tokio::test]
    async fn session_filters_reach_the_machine_without_becoming_display_group_filters() {
        let fake = Fake::default();
        run(
            &fake,
            "sessions",
            json!({"repo":"/project", "dir":"/project/src"}),
        )
        .await
        .unwrap();
        assert_eq!(
            *fake.asked.borrow(),
            ["sessions Some(\"/project\") Some(\"/project/src\")"]
        );
    }
}
