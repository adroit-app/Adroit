//! What a program of this machine's user does with the sessions from the
//! command line: list them, read one, prompt one, wait on one, and end,
//! rename or resume one.

use std::collections::VecDeque;
use std::path::Path;
use std::time::Duration;

use crate::questions::Given;
use adroit_link::{Connection, Stream};
use adroit_mcp::{Speaker, messages};
use adroit_protocol::session::{Lines, SessionReply, SessionRequest, line};
use adroit_protocol::sessions::{
    Launch, Session, SessionChange, SessionState, SessionsReply, SessionsRequest,
};
use serde_json::{Value, json};

use crate::operator::{link, state_name};

/// A command that did not do what it was asked, and the status it exits with.
#[derive(Debug, PartialEq, Eq)]
pub struct Failure {
    pub code: u8,
    pub message: String,
}

impl From<String> for Failure {
    fn from(message: String) -> Self {
        Self { code: 1, message }
    }
}

impl From<&str> for Failure {
    fn from(message: &str) -> Self {
        message.to_string().into()
    }
}

/// `wait` ran out of time.
const TIMED_OUT: u8 = 3;
/// The connection was lost once a change was sent: it may have been made.
/// What was to be answered is no longer asked.
const NOT_ASKED: u8 = 4;
const MAYBE_DONE: u8 = 6;

/// Whether a session has ended, as opposed to stopping between turns.
fn ended(session: &Session) -> bool {
    match session.state {
        Some(SessionState::Stopped | SessionState::Released) => true,
        // A sleeping session wakes when it is asked.
        Some(SessionState::Sleeping) => false,
        // A failed turn leaves a running agent to ask again, and an
        // interrupted session one to resume.
        _ => !session.running,
    }
}

/// The session `name` names: by its id, its code, or while it runs by its
/// name, which no other running session may share.
fn resolve<'a>(sessions: &'a [Session], name: &str) -> Result<&'a Session, String> {
    if let Some(session) = sessions.iter().find(|one| one.id == name) {
        return Ok(session);
    }
    // A resumed conversation keeps its code: the code names its latest
    // session, as the machine reads it.
    if let Some(session) = sessions
        .iter()
        .filter(|one| one.code.as_deref() == Some(name))
        .max_by_key(|one| (!ended(one), one.started))
    {
        return Ok(session);
    }
    let mut named = sessions
        .iter()
        .filter(|one| !ended(one) && one.title.as_deref() == Some(name));
    match (named.next(), named.next()) {
        (Some(session), None) => Ok(session),
        (Some(_), Some(_)) => Err(format!("more than one running session is named {name}")),
        _ => Err(format!("no session is named {name}")),
    }
}

/// A session as the commands print it.
fn described(session: &Session) -> Value {
    json!({
        "id": session.id,
        "code": session.code,
        "name": session.title,
        "agent": session.agent,
        "dir": session.cwd,
        "state": if ended(session) && !session.released { "ended" } else { state_name(session) },
        "started_ms": session.started,
    })
}

/// Whether `dir` is `under` or a folder below it.
fn within(dir: &str, under: &Path) -> bool {
    Path::new(dir).starts_with(under)
}

/// The turns `acp` holds, the last `count` of them: each begins with a
/// prompt, and holds what the agent answered until the next. What the agent
/// said before any prompt is a turn of its own, with no prompt.
fn turns<'a>(acp: impl IntoIterator<Item = &'a Value>, count: usize) -> Vec<Value> {
    let mut turns: Vec<(Option<String>, Option<String>)> = Vec::new();
    for message in messages(acp) {
        match message.from {
            Speaker::User => turns.push((Some(message.text), None)),
            Speaker::Agent => {
                if turns.is_empty() {
                    turns.push((None, None));
                }
                let reply = &mut turns.last_mut().expect("a turn").1;
                match reply {
                    Some(reply) => {
                        reply.push_str("\n\n");
                        reply.push_str(&message.text);
                    }
                    None => *reply = Some(message.text),
                }
            }
        }
    }
    let skip = turns.len().saturating_sub(count);
    turns
        .into_iter()
        .enumerate()
        .skip(skip)
        .map(|(at, (prompt, reply))| json!({"turn": at + 1, "prompt": prompt, "reply": reply}))
        .collect()
}

/// Whether a session's turn has ended, followed through its log from the
/// last turn it completed.
#[derive(Debug)]
struct Turn {
    /// The agent tells when its turns run and end; one that does not ends a
    /// turn with an answer the log does not hold.
    tells: bool,
    /// The agent's id of the session; its subagents tell of turns of their own.
    session: String,
    asked: bool,
    working: bool,
    waiting: bool,
}

impl Turn {
    fn new(tells: bool, session: &str, state: Option<SessionState>, waiting: bool) -> Self {
        Self {
            tells,
            session: session.to_string(),
            asked: false,
            working: matches!(state, Some(SessionState::Starting | SessionState::Working)),
            waiting: waiting || state == Some(SessionState::Waiting),
        }
    }

    fn observe(&mut self, acp: &Value) {
        match acp["method"].as_str() {
            Some("session/prompt") if self.tells => self.asked = true,
            Some("session/request_permission" | "elicitation/create")
                if acp.get("id").is_some() =>
            {
                self.waiting = true
            }
            Some("session/update")
                if acp["params"]["sessionId"] == self.session
                    && acp["params"]["update"]["sessionUpdate"] == "state_update" =>
            {
                match acp["params"]["update"]["state"].as_str() {
                    Some("running") => {
                        self.asked = false;
                        self.working = true;
                    }
                    Some("requires_action") => self.waiting = true,
                    Some("idle") => {
                        self.asked = false;
                        self.working = false;
                        self.waiting = false;
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    /// Takes what the host says stands now over what the log told before
    /// it: an answer to the user's question is not logged.
    fn settle(&mut self, state: Option<SessionState>, waiting: bool) {
        self.working = matches!(state, Some(SessionState::Starting | SessionState::Working));
        self.waiting = waiting || state == Some(SessionState::Waiting);
    }

    fn ended(&self) -> bool {
        self.waiting || !(self.asked || self.working)
    }
}

async fn ask(connection: &Connection, request: SessionsRequest) -> Result<SessionsReply, String> {
    let mut stream = connection.open("sessions").map_err(|e| e.to_string())?;
    let request = serde_json::to_vec(&request).map_err(|e| e.to_string())?;
    stream.send(request).await.map_err(|e| e.to_string())?;
    let reply = stream
        .recv()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("the server ended the stream with no answer")?;
    match serde_json::from_slice(&reply).map_err(|e| e.to_string())? {
        SessionsReply::Refused { reason } => Err(reason),
        reply => Ok(reply),
    }
}

async fn listed(connection: &Connection) -> Result<Vec<Session>, String> {
    match ask(connection, SessionsRequest::List).await? {
        SessionsReply::Sessions { sessions } => Ok(sessions),
        _ => Err("the server answered something other than the sessions".into()),
    }
}

/// A `session/<id>` stream, read line by line.
struct Conversation {
    stream: Stream,
    lines: Lines,
    read: VecDeque<Vec<u8>>,
    /// What came while a status was awaited, to be read in its turn.
    held: VecDeque<SessionReply>,
}

impl Conversation {
    fn open(connection: &Connection, id: &str) -> Result<Self, String> {
        Ok(Self {
            stream: connection
                .open(format!("session/{id}"))
                .map_err(|e| e.to_string())?,
            lines: Lines::default(),
            read: VecDeque::new(),
            held: VecDeque::new(),
        })
    }

    async fn send(&self, request: &SessionRequest) -> Result<(), String> {
        let request = line(request).map_err(|e| e.to_string())?;
        self.stream.send(request).await.map_err(|e| e.to_string())
    }

    /// The next reply, or none once the session's stream has ended.
    async fn next(&mut self) -> Result<Option<SessionReply>, String> {
        if let Some(held) = self.held.pop_front() {
            return Ok(Some(held));
        }
        while self.read.is_empty() {
            let Some(message) = self.stream.recv().await.map_err(|e| e.to_string())? else {
                return Ok(None);
            };
            self.read.extend(self.lines.push(&message));
        }
        let read = self.read.pop_front().expect("a line");
        serde_json::from_slice(&read)
            .map(Some)
            .map_err(|e| e.to_string())
    }

    /// Subscribes from `from` and reads what the log holds: the hello, and
    /// the entries up to where it caught up.
    async fn catch_up(&mut self, from: u64) -> Result<(AcpHello, Vec<Value>), String> {
        self.send(&SessionRequest::Subscribe { from }).await?;
        let mut hello = None;
        let mut entries = Vec::new();
        loop {
            match self.next().await? {
                Some(SessionReply::Hello { acp, session, .. }) => {
                    hello = Some(AcpHello {
                        protocol: acp.protocol,
                        session,
                    })
                }
                Some(SessionReply::Entry(entry)) => entries.push(entry.acp),
                Some(SessionReply::Truncated { .. }) => entries.clear(),
                Some(SessionReply::CaughtUp { .. }) => break,
                Some(_) => {}
                None => break,
            }
        }
        let hello = hello.ok_or("the session's host said nothing of its conversation")?;
        Ok((hello, entries))
    }

    async fn status(&mut self) -> Result<(bool, u64, Option<SessionState>, u64), String> {
        self.send(&SessionRequest::Status).await?;
        loop {
            match self.unheld().await? {
                Some(SessionReply::Status {
                    waiting,
                    last,
                    activity,
                }) => {
                    let (state, completed) = activity
                        .map(|one| (Some(one.state), one.completed))
                        .unwrap_or((None, 0));
                    return Ok((waiting, last, state, completed));
                }
                Some(other) => self.held.push_back(other),
                None => return Err("the session's host ended the stream with no answer".into()),
            }
        }
    }

    /// The next reply from the host, past what is held.
    async fn unheld(&mut self) -> Result<Option<SessionReply>, String> {
        let held = std::mem::take(&mut self.held);
        let next = self.next().await;
        self.held = held;
        next
    }
}

struct AcpHello {
    protocol: u32,
    session: String,
}

fn print(value: &Value) {
    println!("{value}");
}

pub async fn list(
    state: &Path,
    dir: Option<&Path>,
    with_ended: bool,
    as_json: bool,
) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions: Vec<Session> = listed(&connection)
        .await?
        .into_iter()
        .filter(|one| with_ended || !ended(one))
        .filter(|one| dir.is_none_or(|dir| within(&one.cwd, dir)))
        .collect();
    if as_json {
        print(&Value::Array(sessions.iter().map(described).collect()));
    } else {
        for session in &sessions {
            println!("{}", crate::operator::line(session));
        }
    }
    Ok(())
}

pub async fn show(state: &Path, name: &str, count: usize, as_json: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    let mut conversation = Conversation::open(&connection, &session.id)?;
    let (_, entries) = conversation.catch_up(1).await?;
    let mut shown = described(session);
    shown["turns"] = Value::Array(turns(&entries, count));
    // A question left in the log of a host that has gone is asked no more.
    shown["question"] = if session.waiting {
        crate::questions::open(&entries)
            .last()
            .map_or(Value::Null, |asked| crate::questions::described(asked))
    } else {
        Value::Null
    };
    if as_json {
        print(&shown);
    } else {
        println!("{}", crate::operator::line(session));
        for turn in shown["turns"].as_array().into_iter().flatten() {
            if let Some(prompt) = turn["prompt"].as_str() {
                println!("\n> {}", prompt.replace('\n', "\n> "));
            }
            if let Some(reply) = turn["reply"].as_str() {
                println!("\n{reply}");
            }
        }
    }
    Ok(())
}

pub async fn send(
    state: &Path,
    name: &str,
    from: Option<&str>,
    prompt: &str,
    as_json: bool,
) -> Result<(), Failure> {
    if prompt.trim().is_empty() {
        return Err("there is nothing to send".into());
    }
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    if ended(session) {
        return Err(format!("{name} has ended; resume it to ask it again").into());
    }
    let text = match from {
        Some(from) => format!("From {from}, a program outside Adroit:\n\n{prompt}"),
        None => prompt.to_string(),
    };
    let sent = prompted(&connection, &session.id, &text).await?;
    if as_json {
        print(&json!({
            "sent": sent,
            "session": {"id": session.id, "code": session.code, "name": session.title},
        }));
    }
    Ok(())
}

/// Prompts the session `id` with `text`, returning once the session holds
/// it, with what tells this prompt from another.
async fn prompted(connection: &Connection, id: &str, text: &str) -> Result<String, Failure> {
    let mut conversation = Conversation::open(connection, id)?;
    let (_, last, _, _) = conversation.status().await?;
    let (hello, _) = conversation.catch_up(last + 1).await?;
    let sent = format!(
        "cli-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let request = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "session/prompt",
        "params": {
            "sessionId": hello.session,
            "prompt": [{"type": "text", "text": text}],
            "idempotencyKey": sent,
        },
    });
    acted(&mut conversation, request, "prompt", |entry| {
        entry["method"] == "session/prompt" && entry["params"]["idempotencyKey"] == sent
    })
    .await?;
    Ok(sent)
}

/// Sends `acp` to the session, returning once its log holds what `ours`
/// picks out: the log every window reads.
async fn acted(
    conversation: &mut Conversation,
    acp: Value,
    what: &str,
    ours: impl Fn(&Value) -> bool,
) -> Result<(), Failure> {
    conversation.send(&SessionRequest::Acp { acp }).await?;
    let lost = || Failure {
        code: MAYBE_DONE,
        message: format!(
            "the connection was lost after the {what} was sent; it may have reached the session"
        ),
    };
    loop {
        match conversation.next().await.map_err(|_| lost())? {
            Some(SessionReply::Entry(entry)) if ours(&entry.acp) => return Ok(()),
            Some(SessionReply::AlreadyAnswered { .. }) => {
                return Err(Failure {
                    code: NOT_ASKED,
                    message: "it was answered already".into(),
                });
            }
            Some(SessionReply::Acp { acp }) if acp.get("error").is_some() => {
                let reason = acp["error"]["message"]
                    .as_str()
                    .unwrap_or("the agent refused it");
                return Err(format!("the {what} was refused: {reason}").into());
            }
            Some(_) => {}
            None => return Err(lost()),
        }
    }
}

/// A name for a new worktree out of the words that start `text`.
fn slug(text: &str) -> String {
    let words: Vec<String> = text
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .take(4)
        .map(str::to_ascii_lowercase)
        .collect();
    if words.is_empty() {
        "session".into()
    } else {
        words.join("-")
    }
}

pub async fn start(
    state: &Path,
    mut launch: Launch,
    prompt: Option<&str>,
    as_json: bool,
) -> Result<(), Failure> {
    if launch.worktree.as_deref() == Some("") {
        launch.worktree = Some(slug(launch.name.as_deref().or(prompt).unwrap_or_default()));
    }
    let connection = link(state).await?;
    let reply = changed(ask(&connection, SessionsRequest::Launch(launch)).await)?;
    let SessionsReply::Started { session } = reply else {
        return Err("the server answered something other than the session started".into());
    };
    if let Some(prompt) = prompt.filter(|prompt| !prompt.trim().is_empty()) {
        prompted(&connection, &session.id, prompt)
            .await
            .map_err(|failure| Failure {
                code: failure.code,
                message: format!(
                    "the session {} started, but {}",
                    session.id, failure.message
                ),
            })?;
    }
    // The name the agent gave it, if it has; the start stands without it.
    let sessions = listed(&connection).await.unwrap_or_default();
    let session = sessions
        .iter()
        .find(|one| one.id == session.id)
        .unwrap_or(&session);
    if as_json {
        print(&json!({
            "id": session.id, "code": session.code, "name": session.title, "dir": session.cwd,
        }));
    } else {
        println!(
            "{}",
            session
                .title
                .as_deref()
                .or(session.code.as_deref())
                .unwrap_or(&session.id)
        );
    }
    Ok(())
}

pub async fn wait(
    state: &Path,
    name: &str,
    timeout: Duration,
    as_json: bool,
) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let id = resolve(&sessions, name)?.id.clone();
    let followed = tokio::time::timeout(timeout, follow(&connection, &id)).await;
    let timed_out = match followed {
        Ok(followed) => {
            followed?;
            false
        }
        Err(_) => true,
    };
    let sessions = listed(&connection).await?;
    let session = sessions
        .iter()
        .find(|one| one.id == id)
        .ok_or("the session is gone")?;
    let mut shown = described(session);
    shown["timed_out"] = json!(timed_out);
    if as_json {
        print(&shown);
    } else {
        println!("{}", crate::operator::line(session));
    }
    if timed_out {
        return Err(Failure {
            code: TIMED_OUT,
            message: "the session's turn had not ended in time".into(),
        });
    }
    Ok(())
}

/// Returns once the session `id`'s turn ends, it waits on the user or it ends.
async fn follow(connection: &Connection, id: &str) -> Result<(), String> {
    let session = listed(connection)
        .await?
        .into_iter()
        .find(|one| one.id == id)
        .ok_or("the session is gone")?;
    if ended(&session) {
        return Ok(());
    }
    let mut conversation = Conversation::open(connection, id)?;
    let (_, _, _, completed) = conversation.status().await?;
    let (hello, entries) = conversation.catch_up(completed + 1).await?;
    let mut turn = Turn::new(hello.protocol >= 2, &hello.session, None, false);
    for entry in &entries {
        turn.observe(entry);
    }
    // Asked once subscribed, so nothing logged since goes unseen.
    let (waiting, _, state, _) = conversation.status().await?;
    turn.settle(state, waiting);
    while !turn.ended() {
        match conversation.next().await? {
            Some(SessionReply::Entry(entry)) => turn.observe(&entry.acp),
            Some(_) => {}
            None => return Ok(()),
        }
    }
    Ok(())
}

/// A change as `watch` prints it: the session as it then stood, numbered.
fn change(change: &SessionChange) -> Value {
    let mut shown = described(&change.session);
    shown["seq"] = json!(change.seq);
    shown["at_ms"] = json!(change.at_ms);
    shown
}

async fn stand_changes(
    connection: &Connection,
    since: Option<u64>,
) -> Result<(Vec<SessionChange>, u64, bool), String> {
    match ask(connection, SessionsRequest::Changes { since }).await? {
        SessionsReply::Changes {
            events,
            next,
            missed,
        } => Ok((events, next, missed)),
        _ => Err("the server answered something other than the changes".into()),
    }
}

/// How often a watch asks for what changed.
const WATCH_EVERY: Duration = Duration::from_millis(500);
/// How long `watch --once` waits for a change.
const ONCE_WITHIN: Duration = Duration::from_secs(10);

pub async fn watch(state: &Path, since: Option<u64>, once: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let mut since = match since {
        Some(since) => since,
        None => stand_changes(&connection, None).await?.1,
    };
    let until = tokio::time::Instant::now() + ONCE_WITHIN;
    loop {
        let (events, next, missed) = stand_changes(&connection, Some(since)).await?;
        if once {
            if events.is_empty() && !missed && tokio::time::Instant::now() < until {
                tokio::time::sleep(WATCH_EVERY).await;
                continue;
            }
            print(&json!({
                "events": events.iter().map(change).collect::<Vec<_>>(),
                "next": next,
                "missed": missed,
            }));
            return Ok(());
        }
        if missed {
            print(&json!({"missed": true, "next": next}));
        }
        for one in &events {
            print(&change(one));
        }
        since = next;
        tokio::time::sleep(WATCH_EVERY).await;
    }
}

pub async fn answer(
    state: &Path,
    name: &str,
    question: Option<&str>,
    given: &Given,
    as_json: bool,
) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    let not_asked = |message: String| Failure {
        code: NOT_ASKED,
        message,
    };
    if ended(session) {
        return Err(not_asked(format!("{name} has ended")));
    }
    if !session.waiting {
        return Err(not_asked(format!("{name} asks nothing now")));
    }
    let mut conversation = Conversation::open(&connection, &session.id)?;
    let (_, entries) = conversation.catch_up(1).await?;
    let open = crate::questions::open(&entries);
    let asked = match (question, open.as_slice()) {
        (Some(id), _) => open
            .iter()
            .find(|one| one["id"].as_str() == Some(id))
            .ok_or_else(|| not_asked(format!("{name} asks no question {id} now")))?,
        (None, [one]) => one,
        (None, []) => return Err(not_asked(format!("{name} asks nothing now"))),
        (None, _) => {
            return Err("it asks several things; say which with --question".into());
        }
    };
    let id = asked["id"].clone();
    let result = crate::questions::answer(asked, given)?;
    let reply = json!({"jsonrpc": "2.0", "id": id, "result": result});
    // Another window's answer to the same question is logged too; only
    // this one means it was taken.
    acted(&mut conversation, reply, "answer", |entry| {
        entry.get("method").is_none() && entry["id"] == id && entry["result"] == result
    })
    .await?;
    if as_json {
        print(&json!({
            "answered": id,
            "session": {"id": session.id, "code": session.code, "name": session.title},
        }));
    }
    Ok(())
}

pub async fn interrupt(state: &Path, name: &str, as_json: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    if ended(session) {
        return Err(format!("{name} has ended").into());
    }
    let mut conversation = Conversation::open(&connection, &session.id)?;
    let (_, last, _, _) = conversation.status().await?;
    let (hello, _) = conversation.catch_up(last + 1).await?;
    let cancel = json!({
        "jsonrpc": "2.0",
        "method": "session/cancel",
        "params": {"sessionId": hello.session},
    });
    acted(&mut conversation, cancel, "interrupt", |entry| {
        entry["method"] == "session/cancel"
    })
    .await?;
    report(&connection, &session.id, as_json).await
}

pub async fn end(state: &Path, name: &str, as_json: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    let id = session.id.clone();
    changed(ask(&connection, SessionsRequest::Stop { id: id.clone() }).await)?;
    report(&connection, &id, as_json).await
}

pub async fn events(state: &Path, name: &str, from: u64, follow: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    let mut conversation = Conversation::open(&connection, &session.id)?;
    conversation
        .send(&SessionRequest::Subscribe { from })
        .await?;
    loop {
        match conversation.next().await? {
            // What is logged live comes whatever `from` said.
            Some(SessionReply::Entry(entry)) if entry.seq >= from => {
                print(&json!({"seq": entry.seq, "at_ms": entry.at, "acp": entry.acp}));
            }
            Some(SessionReply::Truncated { first }) => {
                print(&json!({"truncated": true, "first": first}))
            }
            Some(SessionReply::CaughtUp { .. }) if !follow => return Ok(()),
            Some(_) => {}
            None => return Ok(()),
        }
    }
}

pub async fn tui(
    state: &Path,
    name: &str,
    cols: u16,
    rows: u16,
    as_json: bool,
) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    let request = SessionsRequest::Native {
        id: session.id.clone(),
        cols,
        rows,
    };
    let SessionsReply::Native { id, terminal } = changed(ask(&connection, request).await)? else {
        return Err("the server answered something other than the native terminal".into());
    };
    let terminal = terminal.ok_or("its agent offers no interface of its own")?;
    if as_json {
        print(&json!({"id": id, "terminal": terminal}));
    } else {
        println!("{terminal}");
    }
    Ok(())
}

/// How many commits `changes` lists, the newest first.
const CHANGED_COMMITS: usize = 50;

/// What `dir` changed, as `changes --json` prints it.
fn worktree_changes(dir: &str, changed: Option<&adroit_vcs::Changed>) -> Value {
    let Some(changed) = changed else {
        return json!({"dir": dir, "vcs": null, "base": null, "commits": [], "files": [],
            "added": 0, "removed": 0, "truncated": false});
    };
    let files: Vec<Value> = changed
        .files
        .iter()
        .map(|(change, counts)| {
            json!({
                "status": change.status.trim(),
                "path": change.path,
                "from": change.from,
                "added": counts.map(|(added, _)| added),
                "removed": counts.map(|(_, removed)| removed),
            })
        })
        .collect();
    let sum = |pick: fn(&(u64, u64)) -> u64| -> u64 {
        changed
            .files
            .iter()
            .filter_map(|(_, counts)| counts.as_ref().map(pick))
            .sum()
    };
    json!({
        "dir": dir,
        "vcs": match changed.backend {
            adroit_vcs::Backend::Git => "git",
            adroit_vcs::Backend::Jj => "jj",
        },
        "base": changed.base,
        "commits": changed.commits.iter().map(|commit| json!({
            "id": commit.id,
            "subject": commit.subject,
            "current": commit.current,
            "empty": commit.empty,
            "bookmarks": commit.bookmarks,
        })).collect::<Vec<_>>(),
        "files": files,
        "added": sum(|(added, _)| *added),
        "removed": sum(|(_, removed)| *removed),
        "truncated": changed.cut,
    })
}

pub async fn changes(state: &Path, name: &str, as_json: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    let read = adroit_vcs::changed(&session.cwd, CHANGED_COMMITS)
        .await
        .map_err(|error| format!("cannot read what {} changed: {error}", session.cwd))?;
    let shown = worktree_changes(&session.cwd, read.as_ref());
    if as_json {
        print(&shown);
        return Ok(());
    }
    for file in shown["files"].as_array().into_iter().flatten() {
        let counts = match (file["added"].as_u64(), file["removed"].as_u64()) {
            (Some(added), Some(removed)) => format!("+{added} -{removed}"),
            _ => "-".into(),
        };
        println!(
            "{:<2} {}  {counts}",
            file["status"].as_str().unwrap_or_default(),
            file["path"].as_str().unwrap_or_default()
        );
    }
    Ok(())
}

pub async fn forget(state: &Path, name: &str, as_json: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    if !ended(session) {
        return Err(format!("{name} still runs; end it first").into());
    }
    let id = session.id.clone();
    changed(ask(&connection, SessionsRequest::Forget { id: id.clone() }).await)?;
    if as_json {
        print(&json!({"forgotten": id}));
    }
    Ok(())
}

pub async fn rename(state: &Path, name: &str, title: &str, as_json: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let id = resolve(&sessions, name)?.id.clone();
    changed(
        ask(
            &connection,
            SessionsRequest::Rename {
                id: id.clone(),
                title: title.to_string(),
            },
        )
        .await,
    )?;
    report(&connection, &id, as_json).await
}

pub async fn resume(state: &Path, name: &str, as_json: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    if !ended(session) {
        return Err(format!("{name} runs; it needs no resuming").into());
    }
    let reply = changed(
        ask(
            &connection,
            SessionsRequest::Resume {
                id: session.id.clone(),
            },
        )
        .await,
    )?;
    let SessionsReply::Started { session } = reply else {
        return Err("the server answered something other than the session resumed".into());
    };
    report(&connection, &session.id, as_json).await
}

/// A change's answer: a refusal changed nothing, while an answer lost on
/// the way leaves the change uncertain.
fn changed(reply: Result<SessionsReply, String>) -> Result<SessionsReply, Failure> {
    reply.map_err(|message| {
        let lost = message.contains("no answer") || message.contains("closed");
        Failure {
            code: if lost { MAYBE_DONE } else { 1 },
            message,
        }
    })
}

async fn report(connection: &Connection, id: &str, as_json: bool) -> Result<(), Failure> {
    let sessions = listed(connection).await?;
    let session = sessions
        .iter()
        .find(|one| one.id == id)
        .ok_or("the session is gone")?;
    if as_json {
        print(&described(session));
    } else {
        println!("{}", crate::operator::line(session));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(id: &str, code: &str, title: Option<&str>, running: bool) -> Session {
        serde_json::from_value(json!({
            "id": id, "code": code, "title": title, "cwd": "/w", "workspace": "/w",
            "worktree": "/w", "agent": "claude", "started": 1, "running": running, "waiting": false,
        }))
        .unwrap()
    }

    #[test]
    fn a_session_is_named_by_its_id_its_code_or_the_name_it_runs_under() {
        let sessions = [
            session("4118", "r4pj", Some("fix-login"), true),
            session("7c5d", "95nd", Some("old"), false),
        ];
        assert_eq!(resolve(&sessions, "4118").unwrap().id, "4118");
        assert_eq!(resolve(&sessions, "95nd").unwrap().id, "7c5d");
        assert_eq!(resolve(&sessions, "fix-login").unwrap().id, "4118");
        assert!(resolve(&sessions, "old").is_err());
        assert!(resolve(&sessions, "nothing").is_err());
    }

    #[test]
    fn what_changed_is_told_by_file_and_summed() {
        let commit: adroit_vcs::Commit = adroit_vcs::Commit {
            id: "c1".into(),
            short: "c".into(),
            subject: "fix the login".into(),
            when: String::new(),
            node: String::new(),
            parents: Vec::new(),
            current: true,
            empty: false,
            conflict: false,
            bookmarks: vec!["fix-login".into()],
        };
        let file = |status: &str, path: &str| adroit_vcs::Change {
            status: status.into(),
            path: path.into(),
            from: None,
        };
        let read = adroit_vcs::Changed {
            backend: adroit_vcs::Backend::Git,
            base: "d1c6".into(),
            commits: vec![commit],
            files: vec![
                (file(" M", "src/login.rs"), Some((12, 3))),
                (file("A", "logo.png"), None),
            ],
            cut: false,
        };
        let shown = worktree_changes("/w", Some(&read));
        assert_eq!(shown["vcs"], "git");
        assert_eq!(
            shown["files"][0],
            json!({"status": "M", "path": "src/login.rs", "from": null, "added": 12, "removed": 3})
        );
        assert_eq!(shown["files"][1]["added"], Value::Null);
        assert_eq!(
            (shown["added"].clone(), shown["removed"].clone()),
            (json!(12), json!(3))
        );
        assert_eq!(shown["commits"][0]["bookmarks"], json!(["fix-login"]));
        assert_eq!(worktree_changes("/w", None)["vcs"], Value::Null);
    }

    #[test]
    fn a_code_names_the_session_its_conversation_runs_on_in() {
        let mut resumed = session("b", "r4pj", None, true);
        resumed.started = 2;
        let sessions = [session("a", "r4pj", None, false), resumed];
        assert_eq!(resolve(&sessions, "r4pj").unwrap().id, "b");
        assert_eq!(resolve(&sessions, "a").unwrap().id, "a");
    }

    #[test]
    fn a_name_two_running_sessions_share_names_neither() {
        let sessions = [
            session("a", "aaaa", Some("same"), true),
            session("b", "bbbb", Some("same"), true),
        ];
        assert!(resolve(&sessions, "same").is_err());
    }

    #[test]
    fn a_worktree_is_named_from_the_first_words_of_the_prompt() {
        assert_eq!(
            slug("Find why the login test is flaky"),
            "find-why-the-login"
        );
        assert_eq!(slug("日本語だけ"), "session");
    }

    #[test]
    fn a_folder_holds_itself_and_the_folders_below_it_only() {
        assert!(within("/src/api", Path::new("/src/api")));
        assert!(within("/src/api/web", Path::new("/src")));
        assert!(!within("/src/api-old", Path::new("/src/api")));
    }

    fn prompt(text: &str) -> Value {
        json!({"method": "session/prompt", "params": {"prompt": [{"type": "text", "text": text}]}})
    }

    fn said(text: &str) -> Value {
        json!({"method": "session/update", "params": {"update": {
            "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}}})
    }

    #[test]
    fn turns_pair_each_prompt_with_what_was_answered_and_keep_the_last() {
        let log = [said("hello"), prompt("one"), said("first"), prompt("two")];
        assert_eq!(
            turns(&log, 10),
            vec![
                json!({"turn": 1, "prompt": null, "reply": "hello"}),
                json!({"turn": 2, "prompt": "one", "reply": "first"}),
                json!({"turn": 3, "prompt": "two", "reply": null}),
            ]
        );
        assert_eq!(
            turns(&log, 1),
            vec![json!({"turn": 3, "prompt": "two", "reply": null})]
        );
    }

    fn state(state: &str) -> Value {
        told("s", state)
    }

    fn told(session: &str, state: &str) -> Value {
        json!({"method": "session/update", "params": {"sessionId": session, "update": {
            "sessionUpdate": "state_update", "state": state}}})
    }

    #[test]
    fn a_turn_asked_for_lasts_until_the_agent_tells_it_ended() {
        let mut turn = Turn::new(true, "s", Some(SessionState::Idle), false);
        assert!(turn.ended());
        turn.observe(&prompt("go"));
        assert!(!turn.ended());
        turn.observe(&state("running"));
        assert!(!turn.ended());
        turn.observe(&state("idle"));
        assert!(turn.ended());
    }

    #[test]
    fn a_turn_ends_for_now_when_the_agent_waits_on_the_user() {
        let mut turn = Turn::new(true, "s", Some(SessionState::Working), false);
        assert!(!turn.ended());
        turn.observe(&json!({"id": "p1", "method": "session/request_permission", "params": {}}));
        assert!(turn.ended());
        let mut turn = Turn::new(true, "s", Some(SessionState::Working), false);
        turn.observe(&state("requires_action"));
        assert!(turn.ended());
        assert!(Turn::new(true, "s", Some(SessionState::Working), true).ended());
    }

    #[test]
    fn a_subagent_ending_its_turn_does_not_end_the_session_turn() {
        let mut turn = Turn::new(true, "s", Some(SessionState::Working), false);
        turn.observe(&told("sub", "idle"));
        assert!(!turn.ended());
    }

    #[test]
    fn a_question_the_agent_asks_the_user_ends_the_turn_for_now() {
        let mut turn = Turn::new(true, "s", Some(SessionState::Working), false);
        turn.observe(&json!({"id": 3, "method": "elicitation/create", "params": {}}));
        assert!(turn.ended());
    }

    #[test]
    fn what_the_host_says_stands_now_outweighs_a_question_the_log_told_of() {
        let mut turn = Turn::new(true, "s", None, false);
        turn.observe(&state("running"));
        turn.observe(&json!({"id": "p1", "method": "session/request_permission", "params": {}}));
        turn.settle(Some(SessionState::Working), false);
        assert!(!turn.ended());
    }

    #[test]
    fn a_sleeping_session_or_one_whose_turn_failed_has_not_ended() {
        let mut sleeping = session("a", "aaaa", None, false);
        sleeping.state = Some(SessionState::Sleeping);
        assert!(!ended(&sleeping));
        let mut failed = session("b", "bbbb", None, true);
        failed.state = Some(SessionState::Failed);
        assert!(!ended(&failed));
        failed.running = false;
        assert!(ended(&failed));
        let mut interrupted = session("d", "dddd", None, false);
        interrupted.state = Some(SessionState::Suspended);
        assert!(ended(&interrupted));
        let mut stopped = session("c", "cccc", None, false);
        stopped.state = Some(SessionState::Stopped);
        assert!(ended(&stopped));
    }

    #[test]
    fn an_agent_that_tells_no_turns_is_not_waited_for_after_a_prompt() {
        let mut turn = Turn::new(false, "s", Some(SessionState::Idle), false);
        turn.observe(&prompt("go"));
        assert!(turn.ended());
    }
}
