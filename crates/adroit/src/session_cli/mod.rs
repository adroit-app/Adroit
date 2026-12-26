//! What a program of this machine's user does with the sessions from the
//! command line, and what every one of those commands shares: reaching the
//! machine, naming a session, and reading its conversation.

mod prompt;
mod turn;
mod watch;
mod worktree;

pub use prompt::*;
pub use turn::*;
pub use watch::*;
pub use worktree::*;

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

fn forgettable(session: &Session) -> bool {
    ended(session) || session.state == Some(SessionState::Sleeping)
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

async fn ask(connection: &Connection, request: SessionsRequest) -> Result<SessionsReply, String> {
    let mut stream =
        crate::environment_cli::open(connection, "sessions").map_err(|e| e.to_string())?;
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
        SessionsReply::Sessions { sessions, .. } => Ok(sessions),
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
            stream: crate::environment_cli::open(connection, &format!("session/{id}"))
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
                    ..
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

pub async fn end(state: &Path, name: &str, as_json: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    let id = session.id.clone();
    changed(ask(&connection, SessionsRequest::Stop { id: id.clone() }).await)?;
    report(&connection, &id, as_json).await
}

pub async fn sleep(state: &Path, name: &str, as_json: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let id = resolve(&sessions, name)?.id.clone();
    changed(ask(&connection, SessionsRequest::Sleep { id: id.clone() }).await)?;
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

pub async fn forget(state: &Path, name: &str, as_json: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    if !forgettable(session) {
        return Err(format!("{name} still runs; end it first").into());
    }
    let id = session.id.clone();
    changed(
        ask(
            &connection,
            SessionsRequest::Forget {
                id: id.clone(),
                more: vec![],
            },
        )
        .await,
    )?;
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
                config_options: Vec::new(),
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
    fn a_folder_holds_itself_and_the_folders_below_it_only() {
        assert!(within("/src/api", Path::new("/src/api")));
        assert!(within("/src/api/web", Path::new("/src")));
        assert!(!within("/src/api-old", Path::new("/src/api")));
    }
    #[test]
    fn a_sleeping_session_is_let_go_as_an_ended_one_is_and_a_running_one_is_not() {
        let mut one = session("a", "aaaa", None, false);
        one.state = Some(SessionState::Sleeping);
        assert!(forgettable(&one));
        one.state = Some(SessionState::Stopped);
        assert!(forgettable(&one));
        one.running = true;
        one.state = Some(SessionState::Idle);
        assert!(!forgettable(&one));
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
}
