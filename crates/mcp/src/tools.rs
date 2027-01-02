//! The tools an agent is given, and what each does, through [`Adroit`].

use std::collections::HashMap;
use std::future::Future;

use adroit_protocol::delegation::Party;
use adroit_protocol::session::host::Shown;
use adroit_protocol::sessions::Session;
use adroit_protocol::timeline::{Op, Report, Tree};
use serde_json::{Value, json};

use crate::conversation::{Message, messages};
use crate::edited::edited;
use crate::family::{Child, shown};

/// Where the sessions listed by a tool work; neither filter changes them.
#[derive(Clone, Copy, Debug, Default)]
pub struct SessionsFilter<'a> {
    pub repo: Option<&'a str>,
    pub dir: Option<&'a str>,
}

/// Choices for one peer launch; omitted selectors belong to the machine.
pub struct StartSession<'a> {
    pub cwd: &'a str,
    pub agent: Option<&'a str>,
    pub profile: Option<&'a str>,
    pub model: Option<&'a str>,
    pub permissions: Option<&'a Value>,
    pub worktree: Option<&'a str>,
    pub name: Option<&'a str>,
    pub base: Option<&'a str>,
    /// Answers to the user alone, rather than to the session starting it.
    pub independent: bool,
    /// The caller, in scratch, means to stay there while the child works in
    /// a repository.
    pub stays_in_scratch: bool,
}

/// Where the calling session is to go on.
pub struct MoveSession<'a> {
    pub cwd: &'a str,
    pub worktree: Option<&'a str>,
    pub base: Option<&'a str>,
}

/// A move of the calling session that is to come.
pub struct Moving {
    pub folder: String,
    /// Whether the user has to allow it first.
    pub asks: bool,
    /// What the move it asked for before leaves behind.
    pub left: Option<String>,
}

/// What a script writes to move its progress row.
const PROGRESS_LINES: &str = "Have the script append one line to the file for each event, ended by a newline: `+ <item>` succeeded, `! <item>` failed, `> <item>` is being handled now, `= <n>` handled so far, `total <n>`, and `done` at the very end, also when it gives up. In a shell: printf '+ %s\\n' \"$item\" >> \"$file\"";

/// What the tools ask of the machine. Errors are told to the agent as they
/// are.
pub trait Adroit: crate::TerminalTools {
    /// Native startup choices for configured profiles, without a conversation.
    fn models(
        &self,
        profile: Option<&str>,
        cwd: Option<&str>,
    ) -> impl Future<Output = Result<Value, String>>;
    /// Whether a native thread is the conversation this session host opened.
    fn authorize_thread(&self, thread: &str) -> impl Future<Output = Result<(), String>>;
    /// The machine's sessions.
    fn sessions(
        &self,
        filter: SessionsFilter<'_>,
    ) -> impl Future<Output = Result<Vec<Session>, String>>;
    /// The authenticated opener snapshot kept for a stable conversation code.
    fn opened_by(&self, code: &str) -> impl Future<Output = Result<Option<Party>, String>>;
    /// Starts a session running `agent` in `cwd`, in a new worktree named
    /// `worktree` when one is given; its public retained identity.
    fn start(&self, choices: StartSession<'_>) -> impl Future<Output = Result<Party, String>>;
    /// The calling conversation's children, or the one `id` names.
    fn children(&self, id: Option<&str>) -> impl Future<Output = Result<Vec<Child>, String>>;
    /// Answers the request `question` of the child `id`'s agent as
    /// `arguments` choose.
    fn answer_child(
        &self,
        id: &str,
        question: &str,
        arguments: &Value,
    ) -> impl Future<Output = Result<(), String>>;
    /// Brings the child `id` back from its agent's record.
    fn continue_child(&self, id: &str) -> impl Future<Output = Result<Party, String>>;
    /// Prompts the session `id` with `text`, not waiting for its answer.
    fn prompt(&self, id: &str, text: &str) -> impl Future<Output = Result<(), String>>;
    fn request(
        &self,
        id: &str,
        text: &str,
    ) -> impl Future<Output = Result<adroit_protocol::delegation::Asked, String>>;
    fn propose_relay(
        &self,
        to: &[String],
        body: &str,
    ) -> impl Future<Output = Result<adroit_protocol::relay::Proposed, String>>;
    /// The last `count` or so ACP messages the session `id` logged, in order.
    fn logged(&self, id: &str, count: u64) -> impl Future<Output = Result<Vec<Value>, String>>;
    /// The last `count` or so ACP messages each of the running sessions `ids`
    /// logged, in order, read without counting as input to any of them. A
    /// session that does not tell them in time is left out.
    fn logged_lately(
        &self,
        ids: &[&str],
        count: u32,
    ) -> impl Future<Output = HashMap<String, Vec<Value>>>;
    /// The calling conversation's task trees, independent of its current host.
    fn timeline(&self) -> impl Future<Output = Result<Vec<Tree>, String>>;
    fn record_timeline(&self, ops: Vec<Op>) -> impl Future<Output = Result<Report, String>>;
    /// Shows the progress a script appends to `file` in the calling
    /// conversation.
    fn progress(
        &self,
        title: &str,
        file: &str,
        total: Option<u64>,
    ) -> impl Future<Output = Result<Shown, String>>;
    /// Names a session as its agent, preserving a name the user gave it.
    fn rename(&self, id: &str, name: &str) -> impl Future<Output = Result<String, String>>;
    /// Has the calling session go on in another folder once its turn is over.
    fn move_to(
        &self,
        id: &str,
        to: MoveSession<'_>,
    ) -> impl Future<Output = Result<Moving, String>>;
    /// Has the calling session sleep once its turn is over.
    fn sleep(&self, id: &str) -> impl Future<Output = Result<(), String>>;
    /// Has the calling session stand as waiting on the user once its turn is
    /// over, or no longer when not `needed`.
    fn await_user(&self, id: &str, needed: bool) -> impl Future<Output = Result<(), String>>;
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

/// How many of the latest logged ACP messages `sessions` looks through for the
/// files an agent edited.
const LOOKED_THROUGH: u32 = 500;

/// The most edited files `sessions` names of one session.
const MOST_EDITED: usize = 20;

/// The tools, as `tools/list` answers them.
pub fn tools() -> Value {
    let id = json!({"type": "string", "description": "The session's id or short code, as `sessions` lists it."});
    let mut tools = json!([
        {
            "name":"models",
            "description":"Read native startup options for configured agent profiles without opening a conversation. Each profile id can be passed as start_session.agent. Native options are returned unchanged; null means discovery is unsupported.",
            "inputSchema":{"type":"object", "properties":{
                "profile":{"type":"string", "description":"One configured profile id; all profiles when omitted."},
                "cwd":{"type":"string", "description":"An absolute existing folder; this conversation's folder when omitted."}
            }}
        },
        {
            "name": "sessions",
            "description": "List the machine's Adroit sessions: each one's id, folder, agent, state and recorded opener. The one marked `yours` is the session calling. `parent` is the code of the session that manages it, if one does. `opened_by` is the authenticated identity snapshot from when it was opened through MCP, or null when none was recorded. `named_by_user` marks a name the user gave, which `rename_session` keeps. `edited` names the files the agent of a running session edited lately, the latest first, apart from those it changed through shell commands: look there before you edit files another session may be working on.",
            "inputSchema": {"type": "object", "properties": {
                "repo":{"type":"string", "description":"An absolute folder in the repository to list, across its worktrees."},
                "dir":{"type":"string", "description":"An absolute folder; include sessions working there or below it."}
            }},
        },
        {
            "name": "start_session",
            "description": "Start a new Adroit session and send it a first prompt. Use it for work that is complex or takes longer than a few minutes, so that the user can go on talking with you, and for work in a different context or another repository, even when it came up in your own work, unless a session is already on it; simple work belongs to you and your own subagents, as does the work you were given as a child. It is listed in Adroit without opening in the user's window. It is your child: your words count there as the user's, and Adroit tells you when its turn ends, with its last answer, and when it asks something, fails or goes quiet, so do not wait for it. The receipt reports whether the prompt is taken up.",
            "inputSchema": {
                "type": "object",
                "properties": {
                    "prompt": {"type": "string", "description": "The first prompt."},
                    "cwd": {"type": "string", "description": "The folder it works in, the one the work belongs to; this session's when left out."},
                    "agent": {"type": "string", "description": "A configured profile id or adapter provider. Omitted selectors use the machine default, never the caller's account."},
                    "profile": {"type":"string", "description":"The configured profile id from models. Must match agent when both are named."},
                    "model": {"type":"string", "description":"The model that fits the work, which you judge from what the work asks and how models describes those the profile offers: an exact value from its native options. A strong one for work that needs judgement, an efficient one for work whose steps are settled, a fast one for mechanical work; the most capable one only when the user asks for it or a lesser one got stuck. What the user says about models goes first. Needed when the profile offers several: without it nothing starts, and the refusal lists them. Confirmed before sending the first prompt."},
                    "permissions": {"type":["string","object"],"description":"An acp-adapter native launch permission profile: default, read_only, or a provider-specific custom object. The adapter validates the value; unsupported profiles fail before the first prompt. See acp-adapter's native launch permissions specification."},
                    "worktree": {"type": "string", "description": "A name for a new worktree of the folder's repository to work in, instead of the folder itself."},
                    "name": {"type": "string", "description": "A short initial name for the new session."},
                    "independent": {"type": "boolean", "description": "True for work the user wants to follow apart from this conversation: it is not your child, does not answer to you and is not reported to you. False when left out."},
                    "stays_in_scratch": {"type": "boolean", "description": "Only for a session in scratch whose conversation spans several repositories, or whose child's work is in a different context than this conversation: true starts the child in its folder while this session stays in scratch. Without it, a session in scratch is told to move with move_session first."},
                    "base": {"type": "string", "description": "The revision for the new worktree, in its version-control provider's syntax. Requires worktree."},
                },
                "required": ["prompt"],
            },
        },
        {
            "name": "move_session",
            "description": "Move your own session, with its conversation, to the folder its work belongs to. Use it once you know that what this conversation is about belongs to one repository, above all when the session began in scratch; when the work spans several, stay and start a session in each instead. The move is made once this turn is over: end the turn, and you are told there of the move, or here of why it was not made, and go on without the user. The folder's own instructions and settings then apply. Out of a folder someone chose for the session, the user is asked first. Its name, code, timeline, parent and children stay; files you made stay where they are.",
            "inputSchema": {"type":"object", "properties":{
                "cwd": {"type":"string", "minLength":1, "description":"The absolute path of an existing folder."},
                "worktree": {"type":"string", "description":"A name for a new worktree of the folder's repository to work in, instead of the folder itself."},
                "base": {"type":"string", "description":"The revision for the new worktree, in its version-control provider's syntax. Requires worktree."}
            }, "required":["cwd"], "additionalProperties":false},
        },
        {
            "name": "children",
            "description": "How the sessions you manage stand: each child's state, what its agent asks, the progress of its plan, and for how long a working one was quiet. Read it before telling the user of their progress. With `id`, that child alone with its whole plan.",
            "inputSchema": {"type": "object", "properties": {"id": id}, "additionalProperties": false},
        },
        {
            "name": "answer_child",
            "description": "Answer what a child's agent asks, as `children` or Adroit's notice shows it, on the user's behalf: a permission with `option`, the optionId of a choice that holds once; a form with `content`, an object of its fields; or either with `decline`. Allow only what the user asked for, allowed or plainly expects, and ask the user about anything else. What a child asks in words is answered with `send`.",
            "inputSchema": {"type": "object", "properties": {
                "id": id,
                "question": {"type": "string", "description": "The question's id."},
                "option": {"type": "string"},
                "content": {"type": "object"},
                "decline": {"type": "boolean"},
            }, "required": ["id", "question"], "additionalProperties": false},
        },
        {
            "name": "continue_session",
            "description": "Bring back a child that was interrupted, failed to run on or was closed, from its agent's record. It waits for what you `send` it next.",
            "inputSchema": {"type": "object", "properties": {"id": id}, "required": ["id"], "additionalProperties": false},
        },
        {
            "name": "send",
            "description": "Queue a message for another Adroit session's next turn. It counts as the user's word for your child, and as information for any other. Acceptance does not mean it has run. Read its answer with `read_session`.",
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
            "name":"request",
            "description":"Queue a work request for another conversation. To pass on the user's own words, use propose_relay instead. The receipt reports the current work grant; it is checked again at actual handover. Without a grant the words arrive as information only. This grants no native permissions and never changes approval dialogs.",
            "inputSchema":{"type":"object","properties":{"to":id,"body":{"type":"string"}},"required":["to","body"],"additionalProperties":false},
        },
        {
            "name":"propose_relay",
            "description":"Pass the user's exact words to other conversations. When the body is the whole text of a prompt the user typed to you, unchanged, Adroit sends it at once as the user's words. Any other body sends nothing: Adroit shows the complete body and recipients for the user to review, exclude recipients, approve once or decline, and you cannot approve it. Your parent and your children need none of this: use `send` for them. Words relayed to you are not yours to relay again until the user writes directly to you.",
            "inputSchema":{"type":"object","properties":{"to":{"type":"array","minItems":1,"maxItems":32,"items":id},"body":{"type":"string","description":"The user's prompt exactly as typed, or other exact visible words for the user to review, within 64 KiB."}},"required":["to","body"],"additionalProperties":false},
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
            "description": "Name your own session for the work it does, in the user's language. Name it when you record a plan, or after the first answer without one, and again when a timeline update shows the name no longer fits the work; keep a name the user gave it when refused.",
            "inputSchema": {"type":"object", "properties":{"name":{"type":"string", "minLength":1}}, "required":["name"], "additionalProperties":false},
        },
        {
            "name": "wait_for_user",
            "description": "Have your own session shown as waiting on the user once this turn is over. Call it whenever the turn ends with something the user has to answer, decide or do before the work can go on, before you write the answer that says what; the user is told of it, and would otherwise take the session for completed. It is for what they can do now, even while background work runs, not for what you only expect to need from them later, once work, a watcher or another session wakes you: call it in the turn where that need has arisen. It holds until the user's next prompt or your next turn: call it again when a later turn ends with it still open. Do not call it when no reply is needed: call it once you know that one is, not beside a call whose result may settle it. When it turns out before the turn is over that no reply is needed after all, take it back with `waiting` false. It does not pause your turn or bring an answer back.",
            "inputSchema": {"type":"object", "properties":{"waiting":{"type":"boolean", "description":"False to take back an earlier call of this turn; true when left out."}}, "additionalProperties":false},
        },
        {
            "name": "sleep_session",
            "description": "Put your own session to sleep once this turn is over. Call it on your own, as your last action, when you are certain its work is over, with nothing left to run, answer, review or decide. Never ask whether to: in any doubt, leave the session awake and say nothing about it. Asleep, it stays where the user has it and goes on when it is next sent something; a prompt that arrives before the turn is over keeps it awake.",
            "inputSchema": {"type":"object", "properties":{}, "additionalProperties":false},
        },
        {
            "name": "close_session",
            "description": "End your own session and move it to the archive, only when the user told you to close it; one whose work is over sleeps instead, with sleep_session. Never ask whether to close it. Summarize its state first and call this last; the answer is sent before the session stops, and its conversation stays available to continue.",
            "inputSchema": {"type":"object", "properties":{}, "additionalProperties":false},
        },
        {
            "name": "timeline_tasks",
            "description": "Record your multi-step plan as task trees in Adroit and keep it current. Add a root for each goal and children for its steps; weight siblings by their relative size. Mark tasks in_progress, completed or blocked as work changes, explaining results in note. Operations apply in order: invalid ones are reported and valid neighbors remain. You can change only your own conversation's timeline. With each update, check that your session's name still says what the work is now, and change it with rename_session when it does not.",
            "inputSchema": {"type":"object","properties":{"ops":{"type":"array","minItems":1,"maxItems":256,"items":{
                "type":"object","properties":{
                    "op":{"type":"string","enum":["add","update","remove"]},
                    "id":{"type":"string","minLength":1,"maxLength":128},
                    "parent":{"type":"string","description":"For add only: an existing parent, omitted for a new goal."},
                    "title":{"type":"string","description":"Required for add; the goal or step."},
                    "status":{"type":"string","enum":["pending","in_progress","completed","blocked"]},
                    "weight":{"type":"number","exclusiveMinimum":0,"description":"A positive finite size beside siblings; 1 when omitted on add."},
                    "description":{"type":"string","description":"What the task will do."},
                    "note":{"type":"string","description":"Its result or why it is blocked."}
                },"required":["op","id"],"additionalProperties":false
            }}},"required":["ops"],"additionalProperties":false},
        },
        {
            "name":"timeline",
            "description":"Read your conversation's retained task trees, weighted progress, notes and task history.",
            "inputSchema":{"type":"object","properties":{},"additionalProperties":false},
        },
        {
            "name": "progress",
            "description": "Show the user a row with a progress bar in your conversation, moved by a script rather than by you. Start one before you run a script or loop that handles many items, and have it append a line to `file` for each; the answer says which lines. Put a new file for each run where your commands can write, such as under $TMPDIR. It is not for the steps of a plan, which belong on the timeline. Naming the file of a row still running changes its title and total. Returns at once; the row ends by the script's `done`, or when the file is removed.",
            "inputSchema": {"type":"object","properties":{
                "title":{"type":"string","minLength":1,"description":"What the script does, in the user's language."},
                "file":{"type":"string","description":"The absolute path of the file the script appends to; it need not exist yet."},
                "total":{"type":"integer","minimum":1,"description":"How many items there are, when known."}
            },"required":["title","file"],"additionalProperties":false},
        },
        {
            "name": "stop_session",
            "description": "Stop an Adroit session's agent; it can be continued later. Left out, `id` is this session, which stops once this answer is sent.",
            "inputSchema": {"type": "object", "properties": {"id": id}},
        },
    ]);
    tools
        .as_array_mut()
        .unwrap()
        .extend(crate::terminals::tools());
    tools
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
        "terminals" | "start_terminal" | "terminal_input" | "terminal_screen"
        | "watch_terminal" | "stop_terminal" => {
            crate::terminals::call(adroit, name, arguments).await
        }
        "models" => serde_json::to_string(
            &adroit
                .models(optional(arguments, "profile")?, optional(arguments, "cwd")?)
                .await?,
        )
        .map_err(|error| error.to_string()),
        "sessions" => {
            let sessions = adroit
                .sessions(SessionsFilter {
                    repo: optional(arguments, "repo")?,
                    dir: optional(arguments, "dir")?,
                })
                .await?;
            // The saved log of one that does not run is only read whole, which
            // is too much to do for every session of a list.
            let running: Vec<&str> = sessions
                .iter()
                .filter(|session| session.running)
                .map(|session| session.id.as_str())
                .collect();
            let lately = adroit.logged_lately(&running, LOOKED_THROUGH).await;
            let mut listed = Vec::with_capacity(sessions.len());
            for session in &sessions {
                let mut entry = json!({
                    "id": session.id,
                    "cwd": session.cwd,
                    "agent": session.agent,
                    "state": state(session),
                    "yours": session.id == caller,
                    "opened_by": null,
                });
                if let Some(parent) = &session.parent {
                    entry["parent"] = json!(parent.code);
                }
                if let Some(code) = &session.code {
                    entry["code"] = json!(code);
                    entry["opened_by"] = json!(adroit.opened_by(code).await?);
                }
                if let Some(title) = &session.title {
                    entry["title"] = json!(title);
                }
                if session.named_by_user {
                    entry["named_by_user"] = json!(true);
                }
                let edited = lately
                    .get(&session.id)
                    .map(|logged| edited(logged, MOST_EDITED))
                    .unwrap_or_default();
                if !edited.is_empty() {
                    entry["edited"] = json!(edited);
                }
                listed.push(entry);
            }
            Ok(Value::Array(listed).to_string())
        }
        "start_session" => {
            let prompt = text(arguments, "prompt")?;
            let independent = flag(arguments, "independent")?.unwrap_or(false);
            let stays_in_scratch = flag(arguments, "stays_in_scratch")?.unwrap_or(false);
            let agent = optional(arguments, "agent")?;
            let profile = optional(arguments, "profile")?;
            let cwd = match optional(arguments, "cwd")? {
                Some(cwd) => cwd.to_string(),
                None => {
                    let sessions = adroit.sessions(SessionsFilter::default()).await?;
                    let own = sessions
                        .iter()
                        .find(|session| session.id == caller)
                        .ok_or("this session is not among the machine's; name `cwd`")?;
                    own.cwd.clone()
                }
            };
            let started = adroit
                .start(StartSession {
                    cwd: &cwd,
                    agent,
                    profile,
                    model: optional(arguments, "model")?,
                    permissions: arguments
                        .get("permissions")
                        .filter(|value| !value.is_null()),
                    worktree: optional(arguments, "worktree")?,
                    name: optional(arguments, "name")?,
                    base: optional(arguments, "base")?,
                    independent,
                    stays_in_scratch,
                })
                .await?;
            let id = &started.session;
            let receipt = adroit
                .request(id, prompt)
                .await
                .map_err(|e| format!("the session {id} started, but was not prompted: {e}"))?;
            let mut answer = json!({"id":id,"code":started.code,"name":started.name,"cwd":started.cwd,"child":!independent,"taken_up":receipt.taken_up});
            if let Some(note) = receipt.note {
                answer["note"] = json!(note);
            }
            Ok(answer.to_string())
        }
        "children" => {
            let id = optional(arguments, "id")?;
            let children = adroit.children(id).await?;
            Ok(children
                .iter()
                .map(|child| shown(child, id.is_some()))
                .collect::<Value>()
                .to_string())
        }
        "answer_child" => {
            adroit
                .answer_child(
                    text(arguments, "id")?,
                    text(arguments, "question")?,
                    arguments,
                )
                .await?;
            Ok("Answered.".into())
        }
        "continue_session" => {
            let continued = adroit.continue_child(text(arguments, "id")?).await?;
            serde_json::to_string(&continued).map_err(|error| error.to_string())
        }
        "send" => {
            let to = text(arguments, "to")?;
            if to == caller {
                return Err("a session cannot prompt itself".into());
            }
            adroit.prompt(to, text(arguments, "body")?).await?;
            Ok(format!("Queued for {to}."))
        }
        "request" => {
            let to = text(arguments, "to")?;
            if to == caller {
                return Err("a session cannot request work from itself".into());
            }
            let receipt = adroit.request(to, text(arguments, "body")?).await?;
            serde_json::to_string(&receipt).map_err(|error| error.to_string())
        }
        "propose_relay" => {
            let to = arguments
                .get("to")
                .and_then(Value::as_array)
                .filter(|to| !to.is_empty() && to.len() <= 32)
                .ok_or("a relay proposal needs between 1 and 32 recipients")?;
            let to = to
                .iter()
                .map(|value| {
                    value
                        .as_str()
                        .filter(|value| !value.trim().is_empty())
                        .map(str::to_string)
                        .ok_or("every relay recipient must be a session id or code")
                })
                .collect::<Result<Vec<_>, _>>()?;
            if to.iter().any(|to| to == caller) {
                return Err("a session cannot relay words to itself".into());
            }
            let proposed = adroit.propose_relay(&to, text(arguments, "body")?).await?;
            serde_json::to_string(&proposed).map_err(|error| error.to_string())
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
            let said = said(adroit, id, last).await?;
            let shown: Vec<Value> = said
                .iter()
                .map(|message| json!({"from": message.from.name(), "text": message.text}))
                .collect();
            Ok(Value::Array(shown).to_string())
        }
        "timeline_tasks" => {
            let ops: Vec<Op> = serde_json::from_value(
                arguments
                    .get("ops")
                    .cloned()
                    .ok_or("`ops` names the timeline changes")?,
            )
            .map_err(|error| format!("invalid timeline operations: {error}"))?;
            if ops.is_empty() || ops.len() > 256 {
                return Err("`ops` holds between 1 and 256 changes".into());
            }
            serde_json::to_string(&adroit.record_timeline(ops).await?)
                .map_err(|error| error.to_string())
        }
        "timeline" => Ok(json!({"trees":adroit.timeline().await?}).to_string()),
        "progress" => {
            let title = text(arguments, "title")?;
            let file = text(arguments, "file")?;
            if title.trim().is_empty() {
                return Err("`title` says what the script does".into());
            }
            if !std::path::Path::new(file).is_absolute() {
                return Err(
                    "`file` is an absolute path, as the script's folder is not known here".into(),
                );
            }
            let total = match arguments.get("total") {
                None | Some(Value::Null) => None,
                Some(total) => Some(
                    total
                        .as_u64()
                        .filter(|total| *total > 0)
                        .ok_or("`total` is a count of items, from 1")?,
                ),
            };
            let shown = adroit.progress(title, file, total).await?;
            Ok(json!({"id":shown.id,"updated":shown.updated,"how":PROGRESS_LINES}).to_string())
        }
        "rename_session" => {
            let name = text(arguments, "name")?.trim();
            if name.is_empty() {
                return Err("a session name cannot be empty".into());
            }
            let name = adroit.rename(caller, name).await?;
            Ok(json!({"name":name}).to_string())
        }
        "wait_for_user" => {
            let waiting = flag(arguments, "waiting")?.unwrap_or(true);
            adroit.await_user(caller, waiting).await?;
            Ok(json!({"waiting_after_this_turn":waiting}).to_string())
        }
        "move_session" => {
            let moving = adroit
                .move_to(
                    caller,
                    MoveSession {
                        cwd: text(arguments, "cwd")?,
                        worktree: optional(arguments, "worktree")?,
                        base: optional(arguments, "base")?,
                    },
                )
                .await?;
            let note = if moving.asks {
                "The user is asked to allow it. End your turn now: once they allow it you go on there, and are told if they do not."
            } else {
                "End your turn now: you go on there, and are told once you do."
            };
            let mut told = json!({"moving_after_this_turn":true,"to":moving.folder,"user_is_asked":moving.asks,"note":note});
            if let Some(left) = moving.left {
                told["left_behind"] = format!("Of the move you asked for before, {left}. Leave it as it is, and tell the user where it is.").into();
            }
            Ok(told.to_string())
        }
        "sleep_session" => {
            adroit.sleep(caller).await?;
            Ok(json!({"sleeping_after_this_turn":true}).to_string())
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

/// The last `last` messages of the session `id`'s conversation.
pub async fn said(adroit: &impl Adroit, id: &str, last: u64) -> Result<Vec<Message>, String> {
    // Read further back until a message before those shown is seen, so the
    // first shown is whole, or the log has no more.
    let mut count = last.saturating_mul(LOGGED_PER_MESSAGE);
    let mut said = loop {
        let logged = adroit.logged(id, count).await?;
        let said = messages(&logged);
        if said.len() as u64 > last || (logged.len() as u64) < count || count >= MOST_LOGGED {
            break said;
        }
        count = count.saturating_mul(4).min(MOST_LOGGED);
    };
    let skip = said
        .len()
        .saturating_sub(usize::try_from(last).unwrap_or(usize::MAX));
    Ok(said.split_off(skip))
}

pub(crate) fn state(session: &Session) -> &'static str {
    use adroit_protocol::sessions::{SessionState, TurnEnding};
    if let Some(state) = session.state {
        return match state {
            SessionState::Starting => "starting",
            SessionState::Working => "working",
            SessionState::Waiting => "waiting on the user",
            SessionState::Idle if session.ending == Some(TurnEnding::Asked) => {
                "waiting on the user"
            }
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

pub(crate) fn text<'a>(arguments: &'a Value, key: &str) -> Result<&'a str, String> {
    optional(arguments, key)?.ok_or_else(|| format!("`{key}` is needed"))
}

pub(crate) fn optional<'a>(arguments: &'a Value, key: &str) -> Result<Option<&'a str>, String> {
    match arguments.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(value)) => Ok(Some(value)),
        Some(_) => Err(format!("`{key}` is a string")),
    }
}

/// A boolean argument, if given. A client that does not know the argument from
/// the tool's schema sends its value as text.
pub(crate) fn flag(arguments: &Value, key: &str) -> Result<Option<bool>, String> {
    match arguments.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(value)) => Ok(Some(*value)),
        Some(Value::String(value)) if value == "true" => Ok(Some(true)),
        Some(Value::String(value)) if value == "false" => Ok(Some(false)),
        Some(_) => Err(format!("`{key}` is true or false")),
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
        pub(crate) catalog: Value,
        pub(crate) sessions: Vec<Session>,
        pub(crate) openers: std::collections::HashMap<String, adroit_protocol::delegation::Party>,
        pub(crate) logged: Vec<Value>,
        /// What each session logged lately, by its id.
        pub(crate) lately: HashMap<String, Vec<Value>>,
        pub(crate) asked: RefCell<Vec<String>>,
    }

    impl Adroit for Fake {
        async fn models(&self, profile: Option<&str>, cwd: Option<&str>) -> Result<Value, String> {
            self.asked
                .borrow_mut()
                .push(format!("models {profile:?} {cwd:?}"));
            Ok(self.catalog.clone())
        }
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
        async fn opened_by(&self, code: &str) -> Result<Option<Party>, String> {
            Ok(self.openers.get(code).cloned())
        }
        async fn start(&self, choices: StartSession<'_>) -> Result<Party, String> {
            let StartSession {
                cwd,
                agent,
                profile,
                model,
                permissions,
                worktree,
                name,
                base,
                independent,
                stays_in_scratch,
            } = choices;
            let agent = agent.unwrap_or("default");
            let mut description = format!("start {cwd} {agent} {worktree:?}");
            if independent {
                description.push_str(" independent");
            }
            if stays_in_scratch {
                description.push_str(" stays_in_scratch");
            }
            if profile.is_some() {
                description.push_str(&format!(" profile={profile:?}"));
            }
            if model.is_some() {
                description.push_str(&format!(" model={model:?}"));
            }
            if let Some(permissions) = permissions {
                description.push_str(&format!(" permissions={permissions}"));
            }
            if name.is_some() || base.is_some() {
                description.push_str(&format!(" name={name:?} base={base:?}"));
            }
            self.asked.borrow_mut().push(description);
            Ok(Party {
                session: "new".into(),
                code: "abcd".into(),
                name: name.map(str::to_string),
                cwd: cwd.into(),
            })
        }
        async fn children(&self, id: Option<&str>) -> Result<Vec<Child>, String> {
            self.asked.borrow_mut().push(format!("children {id:?}"));
            Ok(self
                .sessions
                .iter()
                .map(|session| Child {
                    session: session.clone(),
                    quiet_seconds: None,
                    asks: Vec::new(),
                    plan: Vec::new(),
                })
                .collect())
        }
        async fn answer_child(
            &self,
            id: &str,
            question: &str,
            arguments: &Value,
        ) -> Result<(), String> {
            self.asked
                .borrow_mut()
                .push(format!("answer {id} {question} {}", arguments["option"]));
            Ok(())
        }
        async fn continue_child(&self, id: &str) -> Result<Party, String> {
            self.asked.borrow_mut().push(format!("continue {id}"));
            Err(format!("{id} is no child of this session"))
        }
        async fn prompt(&self, id: &str, text: &str) -> Result<(), String> {
            self.asked.borrow_mut().push(format!("prompt {id} {text}"));
            Ok(())
        }
        async fn request(
            &self,
            id: &str,
            text: &str,
        ) -> Result<adroit_protocol::delegation::Asked, String> {
            self.asked.borrow_mut().push(format!("request {id} {text}"));
            Ok(adroit_protocol::delegation::Asked {
                sent: "receipt".into(),
                taken_up: false,
                note: Some("information only".into()),
            })
        }
        async fn propose_relay(
            &self,
            to: &[String],
            body: &str,
        ) -> Result<adroit_protocol::relay::Proposed, String> {
            self.asked
                .borrow_mut()
                .push(format!("propose_relay {} {body}", to.join(",")));
            Ok(adroit_protocol::relay::Proposed {
                proposed: "proposal".into(),
                to: to
                    .iter()
                    .map(|id| adroit_protocol::delegation::Party {
                        code: id.clone(),
                        session: id.clone(),
                        name: None,
                        cwd: "/work".into(),
                    })
                    .collect(),
                sent: Vec::new(),
                note: "Waiting for the user's review; nothing has been sent.".into(),
            })
        }
        async fn logged(&self, id: &str, count: u64) -> Result<Vec<Value>, String> {
            self.asked.borrow_mut().push(format!("logged {id} {count}"));
            let skip = self
                .logged
                .len()
                .saturating_sub(usize::try_from(count).unwrap());
            Ok(self.logged[skip..].to_vec())
        }
        async fn logged_lately(&self, ids: &[&str], count: u32) -> HashMap<String, Vec<Value>> {
            let mut lately = self.lately.clone();
            lately.retain(|id, _| ids.contains(&id.as_str()));
            for logged in lately.values_mut() {
                let skip = logged.len().saturating_sub(count as usize);
                logged.drain(..skip);
            }
            lately
        }
        async fn timeline(&self) -> Result<Vec<Tree>, String> {
            self.asked.borrow_mut().push("timeline".into());
            Ok(Vec::new())
        }
        async fn record_timeline(&self, ops: Vec<Op>) -> Result<Report, String> {
            self.asked.borrow_mut().push(format!(
                "timeline_tasks {:?}",
                ops.iter().map(Op::id).collect::<Vec<_>>()
            ));
            Ok(Report {
                trees: Vec::new(),
                refused: Vec::new(),
            })
        }
        async fn progress(
            &self,
            title: &str,
            file: &str,
            total: Option<u64>,
        ) -> Result<Shown, String> {
            self.asked
                .borrow_mut()
                .push(format!("progress {title} {file} {total:?}"));
            Ok(Shown {
                id: "adroit-progress-1".into(),
                updated: false,
            })
        }
        async fn rename(&self, id: &str, name: &str) -> Result<String, String> {
            self.asked.borrow_mut().push(format!("rename {id} {name}"));
            Ok(name.into())
        }
        async fn move_to(&self, id: &str, to: MoveSession<'_>) -> Result<Moving, String> {
            let MoveSession {
                cwd,
                worktree,
                base,
            } = to;
            self.asked
                .borrow_mut()
                .push(format!("move {id} {cwd} {worktree:?} {base:?}"));
            Ok(Moving {
                folder: cwd.into(),
                asks: cwd == "/asks",
                left: (cwd == "/again")
                    .then(|| "the worktree made for it is left at /fix: why".into()),
            })
        }
        async fn sleep(&self, id: &str) -> Result<(), String> {
            self.asked.borrow_mut().push(format!("sleep {id}"));
            Ok(())
        }
        async fn await_user(&self, id: &str, needed: bool) -> Result<(), String> {
            self.asked
                .borrow_mut()
                .push(format!("await user {id} {needed}"));
            Ok(())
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
            profile_revision: None,
            parent: None,
            scratch: None,
            title: None,
            code: None,
            state: None,
            completed: 0,
            background: false,
            ending: None,
            unread: false,
            id: id.into(),
            cwd: format!("/src/{id}"),
            workspace: format!("/src/{id}"),
            worktree: format!("/src/{id}"),
            agent: "claude".into(),
            started: 0,
            running,
            waiting,
            named_by_user: false,
            released: false,
            closed: None,
        }
    }

    async fn run(fake: &Fake, name: &str, arguments: Value) -> Result<Value, String> {
        call(fake, "me", name, &arguments)
            .await
            .map(|text| serde_json::from_str(&text).unwrap_or(Value::String(text)))
    }

    #[tokio::test]
    async fn models_keep_the_native_catalog_and_pass_its_profile_and_folder_filters() {
        let catalog = json!({"profiles":[{"id":"work", "agent":"claude", "options":{"configOptions":[{"configId":"native-model", "type":"select", "category":"model", "currentValue":"native-large", "options":[{"value":"native-large", "name":"Large 日本語"}], "_meta":{"native":17}}], "_meta":{"opaque":"kept"}}}]});
        let fake = Fake {
            catalog: catalog.clone(),
            ..Fake::default()
        };
        assert_eq!(
            run(
                &fake,
                "models",
                json!({"profile":"work","cwd":"/src/target"})
            )
            .await
            .unwrap(),
            catalog
        );
        assert_eq!(
            *fake.asked.borrow(),
            ["models Some(\"work\") Some(\"/src/target\")"]
        );
    }

    #[tokio::test]
    async fn session_openers_are_the_recorded_identity_for_the_retained_code() {
        let mut child = session("replacement", true, false);
        child.code = Some("efgh".into());
        let opener = adroit_protocol::delegation::Party {
            code: "abcd".into(),
            session: "original-opener".into(),
            name: Some("Name when opened".into()),
            cwd: "/src/parent".into(),
        };
        let fake = Fake {
            sessions: vec![child, session("unrecorded", false, false)],
            openers: [("efgh".into(), opener.clone())].into(),
            ..Fake::default()
        };
        let listed = run(&fake, "sessions", json!({})).await.unwrap();
        assert_eq!(listed[0]["opened_by"], json!(opener));
        assert_eq!(listed[1]["opened_by"], Value::Null);
        assert!(
            listed[1].get("opened_by").is_some(),
            "unknown origins are explicitly null"
        );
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
                {"id": "me", "cwd": "/src/me", "agent": "claude", "state": "running", "yours": true, "opened_by": null},
                {"id": "other", "cwd": "/src/other", "agent": "claude", "state": "waiting on the user", "yours": false, "opened_by": null},
                {"id": "old", "cwd": "/src/old", "agent": "claude", "state": "stopped", "yours": false, "opened_by": null},
            ])
        );
    }

    #[tokio::test]
    async fn a_listed_session_is_marked_only_where_the_user_named_it() {
        let mut theirs = session("theirs", true, false);
        theirs.title = Some("Fix the cart".into());
        theirs.named_by_user = true;
        let mut agents = session("agents", true, false);
        agents.title = Some("Fix the cart".into());
        let fake = Fake {
            sessions: vec![theirs, agents],
            ..Fake::default()
        };

        let listed = run(&fake, "sessions", json!({})).await.unwrap();

        assert_eq!(listed[0]["named_by_user"], true);
        assert_eq!(listed[1].get("named_by_user"), None);
    }

    #[tokio::test]
    async fn a_running_session_is_listed_with_the_files_its_agent_edited_lately() {
        let edit = |path: &str| {
            vec![
                json!({"jsonrpc": "2.0", "method": "session/update", "params": {"update": {
                    "sessionUpdate": "tool_call_update", "toolCallId": path, "kind": "edit",
                    "locations": [{"path": path}],
                }}}),
            ]
        };
        let fake = Fake {
            sessions: vec![
                session("me", true, false),
                session("other", true, false),
                session("old", false, false),
            ],
            lately: [
                ("other".into(), edit("/src/other/lib.rs")),
                ("old".into(), edit("/src/old/lib.rs")),
            ]
            .into(),
            ..Fake::default()
        };

        let listed = run(&fake, "sessions", json!({})).await.unwrap();

        assert_eq!(listed[1]["edited"], json!(["/src/other/lib.rs"]));
        for untold in [&listed[0], &listed[2]] {
            assert!(untold.get("edited").is_none(), "{untold}");
        }
    }

    #[tokio::test]
    async fn terminal_reads_and_input_keep_the_native_target_and_explicit_keys() {
        let fake = Fake::default();
        assert_eq!(run(&fake, "terminals", json!({})).await.unwrap(), json!([]));
        assert_eq!(
            run(
                &fake,
                "terminal_screen",
                json!({"id":"terminal-one","last":80,"history":true})
            )
            .await
            .unwrap(),
            json!({"rows":[]})
        );
        run(
            &fake,
            "terminal_input",
            json!({"id":"terminal-one","text":"printf 日本語","keys":["enter"],"wait_ms":1000}),
        )
        .await
        .unwrap();
        assert_eq!(
            *fake.asked.borrow(),
            [
                "terminals",
                "terminal_screen terminal-one 80 true",
                "terminal_input terminal-one printf 日本語 [\"enter\"] Some(1000)"
            ]
        );
    }

    #[tokio::test]
    async fn a_started_session_returns_its_identity_folder_and_whether_its_work_is_taken_up() {
        let fake = Fake::default();
        let started = run(
            &fake,
            "start_session",
            json!({"cwd":"/src/target","agent":"claude","name":"Inspect retry","prompt":"Work"}),
        )
        .await
        .unwrap();
        assert_eq!(
            started,
            json!({"id":"new","code":"abcd","name":"Inspect retry","cwd":"/src/target","child":true,"taken_up":false,"note":"information only"})
        );
    }

    #[tokio::test]
    async fn a_started_session_is_a_child_unless_the_user_follows_it_apart() {
        let fake = Fake::default();
        let started = run(
            &fake,
            "start_session",
            json!({"cwd":"/src/target","prompt":"Work","independent":true}),
        )
        .await
        .unwrap();
        assert_eq!(started["child"], false);
        assert_eq!(
            fake.asked.borrow()[0],
            "start /src/target default None independent"
        );
    }

    #[tokio::test]
    async fn a_session_in_scratch_says_whether_it_stays_there_when_it_starts_a_child() {
        let fake = Fake::default();
        run(
            &fake,
            "start_session",
            json!({"cwd":"/src/target","prompt":"Work","stays_in_scratch":true}),
        )
        .await
        .unwrap();
        run(
            &fake,
            "start_session",
            json!({"cwd":"/src/target","prompt":"Work","stays_in_scratch":false}),
        )
        .await
        .unwrap();
        run(
            &fake,
            "start_session",
            json!({"cwd":"/src/target","prompt":"Work","stays_in_scratch":null}),
        )
        .await
        .unwrap();
        assert_eq!(
            fake.asked
                .borrow()
                .iter()
                .filter(|asked| asked.starts_with("start "))
                .collect::<Vec<_>>(),
            [
                "start /src/target default None stays_in_scratch",
                "start /src/target default None",
                "start /src/target default None",
            ]
        );
        let refused = run(
            &fake,
            "start_session",
            json!({"cwd":"/src/target","prompt":"Work","stays_in_scratch":"yes"}),
        )
        .await
        .unwrap_err();
        assert_eq!(refused, "`stays_in_scratch` is true or false");
    }

    #[tokio::test]
    async fn a_true_or_false_sent_as_text_is_taken_as_the_boolean_it_names() {
        let fake = Fake::default();
        for stays in ["true", "false"] {
            run(
                &fake,
                "start_session",
                json!({"cwd":"/src/target","prompt":"Work","stays_in_scratch":stays}),
            )
            .await
            .unwrap();
            run(&fake, "wait_for_user", json!({"waiting":stays}))
                .await
                .unwrap();
        }
        assert_eq!(
            fake.asked
                .borrow()
                .iter()
                .filter(|asked| !asked.starts_with("request "))
                .collect::<Vec<_>>(),
            [
                "start /src/target default None stays_in_scratch",
                "await user me true",
                "start /src/target default None",
                "await user me false",
            ]
        );
        for wrong in [json!("yes"), json!(""), json!(1)] {
            let refused = run(&fake, "wait_for_user", json!({"waiting":wrong}))
                .await
                .unwrap_err();
            assert_eq!(refused, "`waiting` is true or false");
        }
    }

    #[tokio::test]
    async fn a_listed_session_names_the_one_that_manages_it() {
        let fake = Fake {
            sessions: vec![Session {
                parent: Some(adroit_protocol::sessions::Parent {
                    code: "abcd".into(),
                    present: true,
                }),
                ..session("child", true, false)
            }],
            ..Fake::default()
        };
        let listed = run(&fake, "sessions", json!({})).await.unwrap();
        assert_eq!(listed[0]["parent"], "abcd");
    }

    #[tokio::test]
    async fn an_explicit_startup_model_reaches_the_launch_unchanged() {
        let fake = Fake::default();
        run(&fake,"start_session",json!({"prompt":"Work","cwd":"/src/target","profile":"work","model":"provider/native-large"})).await.unwrap();
        assert_eq!(
            *fake.asked.borrow(),
            [
                "start /src/target default None profile=Some(\"work\") model=Some(\"provider/native-large\")",
                "request new Work"
            ]
        );
    }

    #[tokio::test]
    async fn native_launch_permissions_reach_the_backend_without_provider_types() {
        let fake = Fake::default();
        let profile = json!({"custom":{"agent":"future-provider","policy":{"kept":17}}});
        run(
            &fake,
            "start_session",
            json!({"cwd":"/src/target","prompt":"Work","permissions":profile}),
        )
        .await
        .unwrap();
        assert!(fake.asked.borrow()[0].contains(&format!(" permissions={profile}")));
    }

    #[tokio::test]
    async fn a_peer_start_passes_its_profile_without_inheriting_the_callers_agent() {
        let fake = Fake {
            sessions: vec![Session {
                agent: "private-account".into(),
                ..session("me", true, false)
            }],
            ..Fake::default()
        };
        run(&fake, "start_session", json!({"prompt":"Use the default"}))
            .await
            .unwrap();
        run(
            &fake,
            "start_session",
            json!({"prompt":"Use work","profile":"work"}),
        )
        .await
        .unwrap();
        assert_eq!(
            *fake.asked.borrow(),
            [
                "start /src/me default None",
                "request new Use the default",
                "start /src/me default None profile=Some(\"work\")",
                "request new Use work"
            ]
        );
    }

    #[tokio::test]
    async fn a_session_start_keeps_its_requested_name_and_worktree_base() {
        let fake = Fake::default();
        run(&fake, "start_session", json!({"cwd":"/src/project", "agent":"claude", "prompt":"Fix the retry", "worktree":"retry-fix", "base":"main~2", "name":"Fix retry 日本語"})).await.unwrap();
        assert_eq!(
            *fake.asked.borrow(),
            [
                "start /src/project claude Some(\"retry-fix\") name=Some(\"Fix retry 日本語\") base=Some(\"main~2\")",
                "request new Fix the retry"
            ]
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

        assert_eq!(
            started,
            json!({"id":"new","code":"abcd","name":null,"cwd":"/src/me","child":true,"taken_up":false,"note":"information only"})
        );
        assert_eq!(
            *fake.asked.borrow(),
            [
                "start /src/me default Some(\"fix\")",
                "request new Fix it",
                "start /elsewhere codex None",
                "request new Go",
            ]
        );
    }

    #[tokio::test]
    async fn a_relay_tool_only_proposes_reviewable_words_and_never_approves_them() {
        let fake = Fake::default();
        let proposal = run(
            &fake,
            "propose_relay",
            json!({"to":["other","third"],"body":"Exact user words"}),
        )
        .await
        .unwrap();
        assert_eq!(proposal["proposed"], "proposal");
        assert_eq!(
            *fake.asked.borrow(),
            ["propose_relay other,third Exact user words"]
        );
        assert!(
            run(&fake, "propose_relay", json!({"to":["me"],"body":"Words"}))
                .await
                .is_err()
        );
        assert!(
            run(&fake, "approve_relay", json!({"id":"proposal"}))
                .await
                .is_err()
        );
    }

    #[tokio::test]
    async fn a_work_request_returns_a_receipt_and_cannot_target_the_caller() {
        let fake = Fake::default();
        let reply = run(
            &fake,
            "request",
            json!({"to":"other","body":"Check the patch"}),
        )
        .await
        .unwrap();
        assert_eq!(
            reply,
            json!({"sent":"receipt","taken_up":false,"note":"information only"})
        );
        assert!(
            run(&fake, "request", json!({"to":"me","body":"Work"}))
                .await
                .is_err()
        );
        assert_eq!(*fake.asked.borrow(), ["request other Check the patch"]);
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

    #[test]
    fn a_session_whose_last_turn_left_the_user_something_waits_on_them() {
        use adroit_protocol::sessions::{SessionState, TurnEnding};
        let mut idle = session("me", true, false);
        idle.state = Some(SessionState::Idle);
        for (ending, told) in [
            (None, "idle"),
            (Some(TurnEnding::Finished), "idle"),
            (Some(TurnEnding::Asked), "waiting on the user"),
        ] {
            idle.ending = ending;
            assert_eq!(state(&idle), told);
        }
    }

    #[tokio::test]
    async fn a_session_moves_itself_and_is_told_whether_the_user_is_asked() {
        let fake = Fake::default();
        let moving = run(
            &fake,
            "move_session",
            json!({"cwd":"/src/app", "worktree":"fix", "base":"main", "id":"someone-else"}),
        )
        .await
        .unwrap();
        assert_eq!(moving["to"], "/src/app");
        assert_eq!(moving["user_is_asked"], false);
        let asked = run(&fake, "move_session", json!({"cwd":"/asks"}))
            .await
            .unwrap();
        assert_eq!(asked["user_is_asked"], true);
        assert!(asked.get("left_behind").is_none());
        let again = run(&fake, "move_session", json!({"cwd":"/again"}))
            .await
            .unwrap();
        assert!(again["left_behind"].as_str().unwrap().contains("/fix: why"));
        assert!(run(&fake, "move_session", json!({})).await.is_err());
        assert_eq!(
            *fake.asked.borrow(),
            [
                "move me /src/app Some(\"fix\") Some(\"main\")",
                "move me /asks None None",
                "move me /again None None"
            ]
        );
    }

    #[tokio::test]
    async fn naming_sleeping_and_closing_apply_only_to_the_calling_session() {
        let fake = Fake::default();
        let renamed = run(
            &fake,
            "rename_session",
            json!({"name":"Fix login", "id":"someone-else"}),
        )
        .await
        .unwrap();
        let slept = run(&fake, "sleep_session", json!({"id":"someone-else"}))
            .await
            .unwrap();
        let waits = run(&fake, "wait_for_user", json!({"id":"someone-else"}))
            .await
            .unwrap();
        assert_eq!(waits, json!({"waiting_after_this_turn":true}));
        let closed = run(&fake, "close_session", json!({"id":"someone-else"}))
            .await
            .unwrap();
        assert_eq!(renamed, json!({"name":"Fix login"}));
        assert_eq!(slept, json!({"sleeping_after_this_turn":true}));
        assert_eq!(closed, json!({"closing":true}));
        assert_eq!(
            *fake.asked.borrow(),
            [
                "rename me Fix login",
                "sleep me",
                "await user me true",
                "close me"
            ]
        );
    }

    #[tokio::test]
    async fn a_session_takes_back_that_it_waits_on_the_user() {
        let fake = Fake::default();
        let taken_back = run(&fake, "wait_for_user", json!({"waiting":false}))
            .await
            .unwrap();
        assert_eq!(taken_back, json!({"waiting_after_this_turn":false}));
        assert!(
            run(&fake, "wait_for_user", json!({"waiting":"no"}))
                .await
                .is_err()
        );
        assert_eq!(*fake.asked.borrow(), ["await user me false"]);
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
    #[tokio::test]
    async fn timeline_tools_use_the_callers_context_and_refuse_invalid_operations_before_writing() {
        let fake = Fake::default();
        let recorded = run(
            &fake,
            "timeline_tasks",
            json!({"ops":[{"op":"add","id":"goal","title":"Plan"}]}),
        )
        .await
        .unwrap();
        assert_eq!(recorded, json!({"trees":[],"refused":[]}));
        assert_eq!(
            run(&fake, "timeline", json!({})).await.unwrap(),
            json!({"trees":[]})
        );
        assert_eq!(
            *fake.asked.borrow(),
            ["timeline_tasks [\"goal\"]", "timeline"]
        );
        fake.asked.borrow_mut().clear();
        for arguments in [
            json!({}),
            json!({"ops":[]}),
            json!({"ops":[{"op":"update","id":"goal","parent":"other"}]}),
        ] {
            assert!(run(&fake, "timeline_tasks", arguments).await.is_err());
        }
        assert!(fake.asked.borrow().is_empty());
    }

    #[tokio::test]
    async fn a_script_s_progress_is_shown_at_once_with_the_lines_that_move_it() {
        let fake = Fake::default();
        let answer = run(
            &fake,
            "progress",
            json!({"title":"Convert","file":"/tmp/p","total":840}),
        )
        .await
        .unwrap();
        assert_eq!(answer["id"], "adroit-progress-1");
        assert_eq!(answer["updated"], false);
        for line in [
            "`+ <item>`",
            "`! <item>`",
            "`> <item>`",
            "`= <n>`",
            "`total <n>`",
            "`done`",
            "printf '+ %s\\n'",
        ] {
            assert!(answer["how"].as_str().unwrap().contains(line), "{line}");
        }
        run(
            &fake,
            "progress",
            json!({"title":"Convert","file":"/tmp/q"}),
        )
        .await
        .unwrap();
        assert_eq!(
            *fake.asked.borrow(),
            [
                "progress Convert /tmp/p Some(840)",
                "progress Convert /tmp/q None"
            ]
        );
        for arguments in [
            json!({"file":"/tmp/p"}),
            json!({"title":" ","file":"/tmp/p"}),
            json!({"title":"Convert"}),
            json!({"title":"Convert","file":"$TMPDIR/p"}),
            json!({"title":"Convert","file":"/tmp/p","total":0}),
            json!({"title":"Convert","file":"/tmp/p","total":"many"}),
        ] {
            let fake = Fake::default();
            assert!(
                run(&fake, "progress", arguments.clone()).await.is_err(),
                "{arguments}"
            );
            assert!(fake.asked.borrow().is_empty());
        }
    }
}
