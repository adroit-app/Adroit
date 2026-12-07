//! The MCP server a session's agent is given, carried out through the
//! machine's server as a client of this user.

use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::time::Duration;

use adroit_link::Stream;
use adroit_mcp::Adroit;
use adroit_protocol::session::{Lines, SessionReply, SessionRequest, line};
use adroit_protocol::sessions::{Session, SessionsReply, SessionsRequest};
use serde_json::{Value, json};

use crate::operator::link;

/// How long a session asked to stop itself goes on, so the answer saying so
/// reaches its agent before the agent is stopped.
/// Where the server of a session finds the session it serves.
pub const SESSION_VARIABLE: &str = "ADROIT_SESSION";

const STOPPING_ONESELF: Duration = Duration::from_secs(2);

/// Serves the tools to the agent of the session `own` on standard input and
/// output, until the agent closes them.
pub async fn serve(state: PathBuf, own: String) -> Result<(), String> {
    let machine = Machine {
        state,
        own: own.clone(),
    };
    adroit_mcp::serve(tokio::io::stdin(), tokio::io::stdout(), &machine, &own)
        .await
        .map_err(|e| e.to_string())
}

/// The MCP server for the session `id`, as ACP's `McpServer` names a program
/// to run: this program, reaching the server whose state folder is `state`.
// The session goes in the environment, never empty: acp-adapter hands a
// server on to its agent in ACP v1's shape, which needs one, and drops one
// without.
pub fn server_for(program: &Path, state: &Path, id: &str) -> Value {
    json!({
        "type": "stdio",
        "name": "adroit",
        "command": program,
        "args": ["mcp", "--state", state],
        "env": [{"name": SESSION_VARIABLE, "value": id}],
    })
}

struct Machine {
    state: PathBuf,
    own: String,
}

impl Machine {
    /// The session `id`'s stream, subscribed from `from`, once its host has
    /// named the agent's session; and that name.
    async fn subscribe(&self, id: &str, back: u64) -> Result<(Replies, String), String> {
        let connection = link(&self.state).await?;
        let stream = connection
            .open(format!("session/{id}"))
            .map_err(|e| e.to_string())?;
        let mut replies = Replies {
            stream,
            lines: Lines::default(),
            ready: VecDeque::new(),
            _connection: connection,
        };
        replies.send(&SessionRequest::Status).await?;
        let last = loop {
            if let SessionReply::Status { last, .. } = replies.next().await? {
                break last;
            }
        };
        let from = last.saturating_sub(back) + 1;
        replies.send(&SessionRequest::Subscribe { from }).await?;
        loop {
            if let SessionReply::Hello { session, .. } = replies.next().await? {
                return Ok((replies, session));
            }
        }
    }
}

impl Adroit for Machine {
    async fn sessions(&self) -> Result<Vec<Session>, String> {
        match ask_sessions(&self.state, SessionsRequest::List).await? {
            SessionsReply::Sessions { sessions } => Ok(sessions),
            _ => Err("the server answered something other than the sessions".into()),
        }
    }

    async fn start(
        &self,
        cwd: &str,
        agent: &str,
        worktree: Option<&str>,
    ) -> Result<String, String> {
        let request = SessionsRequest::Start {
            cwd: cwd.into(),
            agent: agent.into(),
            resume: None,
            worktree: worktree.map(str::to_string),
            from: None,
        };
        match ask_sessions(&self.state, request).await? {
            SessionsReply::Started { session } => Ok(session.id),
            _ => Err("the server answered something other than the session started".into()),
        }
    }

    async fn prompt(&self, id: &str, text: &str) -> Result<(), String> {
        let (mut replies, session) = self.subscribe(id, 0).await?;
        let sent = json!(format!("adroit-mcp-{}", unique()));
        let prompt = json!({
            "jsonrpc": "2.0",
            "id": sent,
            "method": "session/prompt",
            "params": {"sessionId": session, "prompt": [{"type": "text", "text": text}]},
        });
        replies
            .send(&SessionRequest::Acp {
                acp: prompt.clone(),
            })
            .await?;
        // Logged is taken: the turn goes on without this client, and its
        // answer is read from the log, so it is not waited for. The host
        // logs it under an id of its own, so it is known by what it asks.
        loop {
            match replies.next().await? {
                SessionReply::Entry(entry)
                    if entry.acp["method"] == "session/prompt"
                        && entry.acp["params"] == prompt["params"] =>
                {
                    return Ok(());
                }
                SessionReply::Acp { acp } if acp["id"] == sent => {
                    return match acp.get("error") {
                        Some(error) => Err(format!("the agent refused the prompt: {error}")),
                        None => Ok(()),
                    };
                }
                _ => {}
            }
        }
    }

    async fn logged(&self, id: &str, count: u64) -> Result<Vec<Value>, String> {
        let (mut replies, _) = self.subscribe(id, count).await?;
        let mut logged = Vec::new();
        loop {
            match replies.next().await? {
                SessionReply::Entry(entry) => logged.push(entry.acp),
                SessionReply::CaughtUp { .. } => return Ok(logged),
                _ => {}
            }
        }
    }

    async fn release(&self, id: &str) -> Result<(), String> {
        if id == self.own {
            // Releasing stops this session's agent, and this server with it:
            // the answer has to be sent first.
            let state = self.state.clone();
            let id = id.to_string();
            tokio::spawn(async move {
                tokio::time::sleep(STOPPING_ONESELF).await;
                let _ = release(&state, &id).await;
            });
            return Ok(());
        }
        release(&self.state, id).await
    }
}

async fn release(state: &Path, id: &str) -> Result<(), String> {
    match ask_sessions(state, SessionsRequest::Release { id: id.into() }).await? {
        SessionsReply::Released { .. } => Ok(()),
        _ => Err("the server answered something other than the session released".into()),
    }
}

async fn ask_sessions(state: &Path, request: SessionsRequest) -> Result<SessionsReply, String> {
    let connection = link(state).await?;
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

/// What a session's host says, a reply at a time.
struct Replies {
    stream: Stream,
    lines: Lines,
    ready: VecDeque<Vec<u8>>,
    /// The link the stream runs over, which ends with it.
    _connection: adroit_link::Connection,
}

impl Replies {
    async fn send(&self, request: &SessionRequest) -> Result<(), String> {
        let request = line(request).map_err(|e| e.to_string())?;
        self.stream.send(request).await.map_err(|e| e.to_string())
    }

    async fn next(&mut self) -> Result<SessionReply, String> {
        loop {
            if let Some(reply) = self.ready.pop_front() {
                return serde_json::from_slice(&reply).map_err(|e| e.to_string());
            }
            let message = self
                .stream
                .recv()
                .await
                .map_err(|e| format!("the session is not running: {e}"))?
                .ok_or("the session's host ended the stream")?;
            self.ready.extend(self.lines.push(&message));
        }
    }
}

/// An id no other client of the session uses.
fn unique() -> String {
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    format!("{}-{}", at.as_nanos(), std::process::id())
}

#[cfg(test)]
mod tests {
    use acp_adapter::acp::{v1, v2};

    use super::*;

    #[test]
    fn a_session_s_server_reaches_an_agent_behind_acp_adapter_whole() {
        let server = server_for(Path::new("/bin/adroit-next"), Path::new("/state"), "s1");

        // acp-adapter reads it as v2, then hands it on as v1.
        let read: v2::schema::McpServer = serde_json::from_value(server).unwrap();
        let handed: v1::schema::McpServer =
            serde_json::from_value(serde_json::to_value(&read).unwrap()).unwrap();

        let handed = serde_json::to_value(handed).unwrap();
        assert_eq!(handed["name"], "adroit");
        assert_eq!(handed["command"], "/bin/adroit-next");
        assert_eq!(handed["args"], json!(["mcp", "--state", "/state"]));
        assert_eq!(
            handed["env"],
            json!([{"name": "ADROIT_SESSION", "value": "s1"}])
        );
    }
}
