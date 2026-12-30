//! What the session host says to the agent before any client is let in: it
//! initializes the agent and opens the one session it hosts. Clients then
//! share that session rather than each opening their own.

use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use serde_json::{Value, json};
use tokio::io::{AsyncBufRead, AsyncWrite, AsyncWriteExt};

use crate::line::{Line, Lines};

/// Ids of the host's own requests. Strings, so they never meet the numbers
/// the router gives clients' requests.
const INITIALIZE: &str = "adroit-host-initialize";
const NEW_SESSION: &str = "adroit-host-session-new";
const RESUME_SESSION: &str = "adroit-host-session-resume";

#[cfg(test)]
#[path = "handshake/metadata_tests.rs"]
mod metadata_tests;

#[cfg(test)]
#[path = "handshake/instructions_tests.rs"]
mod instructions_tests;

/// Opaque ACP startup choices retained across a host's lifetime.
#[derive(Default)]
pub struct Startup<'a> {
    pub checkpoint: Option<&'a str>,
    /// The folder the checkpoint was taken in, when not the session's.
    pub checkpoint_cwd: Option<&'a Path>,
    pub options: &'a [Value],
    pub meta: Option<&'a Value>,
    /// The values the agent is set up to give the session's options, by
    /// option id, as adroit-chat describes them.
    pub defaults: Option<&'a BTreeMap<String, String>>,
}

/// Open using the same opaque metadata for a new or resumed conversation.
pub async fn open_with_startup(
    to: &mut (impl AsyncWrite + Unpin),
    from: &mut Lines<impl AsyncBufRead + Unpin>,
    cwd: &Path,
    resume: Option<&str>,
    mcp: &[Value],
    startup: Startup<'_>,
) -> io::Result<Opened> {
    open_inner(to, from, cwd, resume, mcp, startup).await
}

/// ACP's code for a request refused until the user signs in.
const AUTH_REQUIRED: i64 = -32000;

/// Why the agent opened no session: the user must sign in first.
#[derive(Debug)]
pub struct SignInRequired(String);

impl std::fmt::Display for SignInRequired {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for SignInRequired {}

/// Whether `error` is the agent asking for a sign-in.
pub fn needs_sign_in(error: &io::Error) -> bool {
    error
        .get_ref()
        .is_some_and(|error| error.is::<SignInRequired>())
}

/// The session the host opened.
#[derive(Debug, PartialEq)]
pub struct Opened {
    /// What the agent answered `initialize` with.
    pub initialized: Value,
    /// The agent's id for the session.
    pub session: String,
    /// What else the agent sent meanwhile, in order: it is the session's too.
    pub early: Vec<Value>,
}

/// Initializes the agent over ACP v2 and opens a session working in `cwd`,
/// with `mcp`'s servers for its tools when the agent takes them: the one the
/// agent kept as `resume`, whose conversation it replays, or else a new one.
pub async fn open(
    to: &mut (impl AsyncWrite + Unpin),
    from: &mut Lines<impl AsyncBufRead + Unpin>,
    cwd: &Path,
    resume: Option<&str>,
    mcp: &[Value],
) -> io::Result<Opened> {
    open_with_options(to, from, cwd, resume, mcp, &[]).await
}

/// Apply opaque initial ACP choices before setup is acknowledged.
pub async fn open_with_options(
    to: &mut (impl AsyncWrite + Unpin),
    from: &mut Lines<impl AsyncBufRead + Unpin>,
    cwd: &Path,
    resume: Option<&str>,
    mcp: &[Value],
    options: &[Value],
) -> io::Result<Opened> {
    open_inner(
        to,
        from,
        cwd,
        resume,
        mcp,
        Startup {
            checkpoint: None,
            options,
            ..Startup::default()
        },
    )
    .await
}

/// Reopens the same native session without replay and reapplies opaque adapter
/// state before the caller admits clients. An unsupported or refused restore fails.
pub async fn restore(
    to: &mut (impl AsyncWrite + Unpin),
    from: &mut Lines<impl AsyncBufRead + Unpin>,
    cwd: &Path,
    session: &str,
    mcp: &[Value],
    checkpoint: &str,
) -> io::Result<Opened> {
    open_inner(
        to,
        from,
        cwd,
        Some(session),
        mcp,
        Startup {
            checkpoint: Some(checkpoint),
            ..Startup::default()
        },
    )
    .await
}

async fn open_inner(
    to: &mut (impl AsyncWrite + Unpin),
    from: &mut Lines<impl AsyncBufRead + Unpin>,
    cwd: &Path,
    resume: Option<&str>,
    mcp: &[Value],
    setup: Startup<'_>,
) -> io::Result<Opened> {
    let Startup {
        checkpoint,
        checkpoint_cwd,
        options,
        meta,
        defaults,
    } = setup;
    let mut early = Vec::new();
    let initialized = initialize(to, from, &mut early).await?;
    check_meta(&initialized, meta)?;
    if checkpoint.is_some()
        && (initialized["protocolVersion"] != 2
            || initialized["_meta"]["acpAdapter"]["checkpoint"] != 1)
    {
        return Err(io::Error::other("the agent cannot restore this checkpoint"));
    }
    if checkpoint_cwd.is_some() && initialized["_meta"]["acpAdapter"]["checkpointMove"] != 1 {
        return Err(io::Error::other(
            "the agent cannot take the conversation to another folder",
        ));
    }
    if !options.is_empty() && !initialized["capabilities"]["session"]["options"].is_object() {
        return Err(io::Error::other(
            "the agent does not support initial options",
        ));
    }
    let mut params = json!({"cwd": cwd});
    if let Some(meta) = meta {
        params["_meta"] = meta.clone();
    }
    if !options.is_empty() {
        params["configOptions"] = json!(options);
    }
    // An agent refuses a session with servers of a kind it does not run.
    let runs_stdio = initialized["capabilities"]["session"]["mcp"]["stdio"].is_object();
    let mcp_servers = if runs_stdio { mcp } else { &[] };
    params["mcpServers"] = json!(mcp_servers);
    if matches!(
        initialized["_meta"]["acpAdapter"]["instructions"].as_str(),
        Some("system_prompt" | "developer_message")
    ) && mcp_servers.iter().any(|server| server["name"] == "adroit")
    {
        params["_meta"] = crate::instructions::metadata(meta)?;
    }
    let (session, configured) = match resume {
        Some(resume) => {
            params["sessionId"] = json!(resume);
            if checkpoint.is_none() {
                params["replayFrom"] = json!({"type":"start"});
            }
            let configured = ask(
                to,
                from,
                &mut early,
                RESUME_SESSION,
                "session/resume",
                params,
            )
            .await?;
            (resume.to_string(), configured)
        }
        None => {
            let opened = ask(to, from, &mut early, NEW_SESSION, "session/new", params).await?;
            let session = opened["sessionId"]
                .as_str()
                .ok_or_else(|| {
                    io::Error::other(format!("session/new answered no sessionId: {opened}"))
                })?
                .to_string();
            (session, opened)
        }
    };
    if let Some(requested) = permissions(meta)
        && configured["_meta"]["acpAdapter"]["permissions"] != *requested
    {
        return Err(io::Error::other(format!(
            "native session {session} did not accept its launch permission profile"
        )));
    }
    if !options.is_empty() {
        let final_options = configured
            .get("configOptions")
            .cloned()
            .unwrap_or_else(|| json!([]));
        if !final_options.is_array() {
            return Err(io::Error::other(
                "the session setup has an invalid configuration snapshot",
            ));
        }
        early.push(json!({"jsonrpc":"2.0", "method":"session/update", "params":{
            "sessionId":session, "update":{"sessionUpdate":"config_option_update", "configOptions":final_options}
        }}));
    }
    if let (Some(defaults), None) = (defaults, checkpoint) {
        let given: Vec<&str> = options
            .iter()
            .filter_map(|option| option["configId"].as_str().or(option["id"].as_str()))
            .collect();
        let mut current = configured["configOptions"].clone();
        let mut changed = false;
        let v2 = initialized["protocolVersion"] == 2;
        for (config_id, value) in adroit_chat::bridge::default_changes(&current, defaults) {
            if given.contains(&config_id.as_str()) {
                continue;
            }
            let change = adroit_chat::bridge::config_change(&session, &config_id, value, v2);
            let id = format!("adroit-host-default-{config_id}");
            match ask(
                to,
                from,
                &mut early,
                &id,
                "session/set_config_option",
                change,
            )
            .await
            {
                Ok(answer) if answer["configOptions"].is_array() => {
                    current = answer["configOptions"].clone();
                    changed = true;
                }
                // A default is the agent's to refuse, as adroit-chat leaves it;
                // the session opens with the value the agent kept.
                _ => {}
            }
        }
        if changed {
            early.push(json!({"jsonrpc":"2.0","method":"session/update","params":{
                "sessionId":session,
                "update":{"sessionUpdate":"config_option_update","configOptions":current}
            }}));
        }
    }
    if let Some(checkpoint) = checkpoint {
        let mut params = json!({"sessionId":session,"checkpoint":checkpoint});
        if let Some(cwd) = checkpoint_cwd {
            params["cwd"] = json!(cwd);
        }
        let restored = ask(
            to,
            from,
            &mut early,
            "adroit-host-restore",
            "_acp-adapter/session/restore",
            params,
        )
        .await
        .map_err(|error| {
            let failed = "the agent could not restore the saved session state";
            let reason = error.to_string();
            io::Error::other(if may_tell(&reason, checkpoint) {
                failed.to_string()
            } else {
                format!("{failed}: {reason}")
            })
        })?;
        let options = restored
            .get("configOptions")
            .filter(|options| options.is_array())
            .ok_or_else(|| {
                io::Error::other("the restored session has no configuration snapshot")
            })?;
        early.push(json!({"jsonrpc":"2.0","method":"session/update","params":{
            "sessionId":session,
            "update":{"sessionUpdate":"config_option_update","configOptions":options}
        }}));
    }

    Ok(Opened {
        initialized,
        session,
        early,
    })
}

fn permissions(meta: Option<&Value>) -> Option<&Value> {
    meta.and_then(|meta| meta.get("acpAdapter"))
        .and_then(|meta| meta.get("permissions"))
        .filter(|value| !value.is_null())
}

fn check_meta(initialized: &Value, meta: Option<&Value>) -> io::Result<()> {
    if meta.is_some_and(|meta| !meta.is_object()) {
        return Err(io::Error::other("initial ACP metadata must be an object"));
    }
    if permissions(meta).is_some()
        && (initialized["protocolVersion"] != 2
            || initialized["_meta"]["acpAdapter"]["permissions"] != 1)
    {
        return Err(io::Error::other(
            "the agent does not support launch permission profiles",
        ));
    }
    Ok(())
}

const LIST_SESSIONS: &str = "adroit-host-session-list";

/// The most pages of sessions one listing reads, so an agent that keeps
/// naming a next page cannot hold the listing for good.
const MOST_PAGES: usize = 20;

/// Initializes the agent over ACP v2 and lists the sessions it kept that
/// worked in `cwd`, as `session/list` gives them, every page read.
pub async fn kept(
    to: &mut (impl AsyncWrite + Unpin),
    from: &mut Lines<impl AsyncBufRead + Unpin>,
    cwd: &Path,
) -> io::Result<Vec<Value>> {
    let mut early = Vec::new();
    initialize(to, from, &mut early).await?;
    let mut sessions = Vec::new();
    let mut cursor: Option<String> = None;
    for _ in 0..MOST_PAGES {
        let mut params = json!({"cwd": cwd});
        if let Some(cursor) = &cursor {
            params["cursor"] = json!(cursor);
        }
        let page = ask(to, from, &mut early, LIST_SESSIONS, "session/list", params).await?;
        sessions.extend(page["sessions"].as_array().into_iter().flatten().cloned());
        cursor = page["nextCursor"].as_str().map(str::to_string);
        if cursor.is_none() {
            break;
        }
    }
    Ok(sessions)
}

/// Resolve opaque ACP options without opening a conversation. Unsupported agents
/// return no snapshot and are never sent the unstable request.
pub async fn options_with_meta(
    to: &mut (impl AsyncWrite + Unpin),
    from: &mut Lines<impl AsyncBufRead + Unpin>,
    cwd: &Path,
    resume: Option<&str>,
    meta: Option<&Value>,
) -> io::Result<Option<Value>> {
    let mut early = Vec::new();
    let initialized = initialize(to, from, &mut early).await?;
    check_meta(&initialized, meta)?;
    if !initialized["capabilities"]["session"]["options"].is_object() {
        return Ok(None);
    }
    let mut params = json!({"cwd":cwd});
    if let Some(meta) = meta {
        params["_meta"] = meta.clone();
    }
    if let Some(resume) = resume {
        params["sessionId"] = json!(resume);
    }
    ask(
        to,
        from,
        &mut early,
        "adroit-host-session-options",
        "session/options",
        params,
    )
    .await
    .map(Some)
}

/// Resolve opaque ACP options without opening a conversation. Unsupported agents
/// return no snapshot and are never sent the unstable request.
pub async fn options(
    to: &mut (impl AsyncWrite + Unpin),
    from: &mut Lines<impl AsyncBufRead + Unpin>,
    cwd: &Path,
    resume: Option<&str>,
) -> io::Result<Option<Value>> {
    options_with_meta(to, from, cwd, resume, None).await
}

/// Initializes the agent over ACP v2; what it answered.
async fn initialize(
    to: &mut (impl AsyncWrite + Unpin),
    from: &mut Lines<impl AsyncBufRead + Unpin>,
    early: &mut Vec<Value>,
) -> io::Result<Value> {
    ask(
        to,
        from,
        early,
        INITIALIZE,
        "initialize",
        json!({
            "protocolVersion": 2,
            "info": {"name": "adroit", "version": env!("CARGO_PKG_VERSION")},
            "capabilities": {"elicitation": {"form": {}}},
        }),
    )
    .await
}

/// Sends a request and waits for its result, keeping whatever else arrives.
async fn ask(
    to: &mut (impl AsyncWrite + Unpin),
    from: &mut Lines<impl AsyncBufRead + Unpin>,
    early: &mut Vec<Value>,
    id: &str,
    method: &str,
    params: Value,
) -> io::Result<Value> {
    let mut line = serde_json::to_vec(&json!({
        "jsonrpc": "2.0", "id": id, "method": method, "params": params,
    }))?;
    line.push(b'\n');
    to.write_all(&line).await?;
    to.flush().await?;
    while let Some(line) = from.next().await? {
        let Line::Whole(line) = line else {
            return Err(too_large());
        };
        // As anywhere else, a line that is not JSON is not ACP.
        let Ok(message) = serde_json::from_slice::<Value>(&line) else {
            continue;
        };
        if message.get("method").is_none() && message["id"] == id {
            if let Some(error) = message.get("error") {
                // An internal error's message says nothing; its data says why.
                let reason = [&error["data"], &error["message"]]
                    .into_iter()
                    .find_map(Value::as_str)
                    .map_or_else(|| error.to_string(), String::from);
                let said = format!("the agent refused {method}: {reason}");
                return Err(if error["code"] == AUTH_REQUIRED {
                    io::Error::other(SignInRequired(said))
                } else {
                    io::Error::other(said)
                });
            }
            return Ok(message.get("result").cloned().unwrap_or(Value::Null));
        }
        early.push(message);
    }
    Err(io::Error::other(format!(
        "the agent ended before it answered {method}"
    )))
}

/// Why the session ends when the agent sends a message longer than the most
/// one may be: what it held cannot be read, so whatever waits on it would
/// wait for good.
pub fn too_large() -> io::Error {
    io::Error::other("the agent sent a message larger than a session's message may be")
}

/// Whether `text` may hold `secret`: as it is, or quoted, which leaves a
/// backslash wherever the two then differ.
fn may_tell(text: &str, secret: &str) -> bool {
    text.contains(secret) || text.contains('\\')
}

#[cfg(test)]
mod tests {
    use tokio::io::{AsyncBufReadExt, BufReader, duplex};

    use super::*;

    #[test]
    fn a_secret_is_known_however_it_was_quoted() {
        for secret in [r#"{"session":"kept"}"#, "first\nsecond", "plain"] {
            let once = json!(secret).to_string();
            let twice = json!(once).to_string();
            for text in [secret, &once, &twice] {
                assert!(may_tell(&format!("refused {text}"), secret), "{text}");
            }
        }
        assert!(may_tell(r"refused \u9752", "青"));
        assert!(!may_tell(
            "the model \"fast\" is not offered",
            "first\nsecond"
        ));
    }

    /// Runs `open` against an agent that reads each request and answers with
    /// the lines `answer` gives for it.
    pub(super) async fn open_with(
        answer: impl Fn(&Value) -> Vec<Value> + Send + 'static,
    ) -> io::Result<Opened> {
        let (host, agent) = duplex(1 << 16);
        let (host_read, mut host_write) = tokio::io::split(host);
        let (agent_read, mut agent_write) = tokio::io::split(agent);
        tokio::spawn(async move {
            let mut requests = BufReader::new(agent_read).lines();
            while let Ok(Some(line)) = requests.next_line().await {
                let request: Value = serde_json::from_str(&line).unwrap();
                for reply in answer(&request) {
                    let mut out = serde_json::to_vec(&reply).unwrap();
                    out.push(b'\n');
                    agent_write.write_all(&out).await.unwrap();
                }
            }
        });
        let mut lines = Lines::new(BufReader::new(host_read), 4096);
        open(
            &mut host_write,
            &mut lines,
            Path::new("/work"),
            None,
            std::slice::from_ref(&*SERVER),
        )
        .await
    }

    /// What an agent that runs MCP servers over standard I/O says it can do.
    static STDIO: std::sync::LazyLock<Value> =
        std::sync::LazyLock::new(|| json!({"session": {"mcp": {"stdio": {}}}}));

    /// An MCP server the session gives its agent.
    static SERVER: std::sync::LazyLock<Value> = std::sync::LazyLock::new(
        || json!({"type": "stdio", "name": "adroit", "command": "/bin/adroit", "args": ["mcp"]}),
    );

    pub(super) fn result(request: &Value, result: Value) -> Value {
        json!({"jsonrpc": "2.0", "id": request["id"], "result": result})
    }

    #[tokio::test]
    async fn the_agent_is_initialized_over_v2_then_asked_for_a_session_in_the_folder() {
        let opened = open_with(|request| match request["method"].as_str() {
            Some("initialize") => {
                assert_eq!(request["params"]["protocolVersion"], 2);
                assert_eq!(
                    request["params"]["capabilities"]["elicitation"],
                    json!({"form": {}})
                );
                vec![result(
                    request,
                    json!({"protocolVersion": 2, "capabilities": STDIO.clone()}),
                )]
            }
            Some("session/new") => {
                assert_eq!(request["params"]["cwd"], "/work");
                assert_eq!(request["params"]["mcpServers"], json!([*SERVER]));
                vec![result(request, json!({"sessionId": "s1"}))]
            }
            _ => vec![],
        })
        .await
        .unwrap();

        assert_eq!(
            opened,
            Opened {
                initialized: json!({"protocolVersion": 2, "capabilities": *STDIO}),
                session: "s1".into(),
                early: vec![],
            }
        );
    }

    #[tokio::test]
    async fn an_agent_that_does_not_say_it_runs_mcp_servers_is_given_none() {
        let opened = open_with(|request| match request["method"].as_str() {
            Some("initialize") => vec![result(request, json!({"protocolVersion": 2}))],
            Some("session/new") => {
                assert_eq!(request["params"]["mcpServers"], json!([]));
                vec![result(request, json!({"sessionId": "s1"}))]
            }
            _ => vec![],
        })
        .await
        .unwrap();

        assert_eq!(opened.session, "s1");
    }

    #[tokio::test]
    async fn a_session_to_continue_is_resumed_from_its_start_and_its_replay_kept_in_order() {
        let (host, agent) = duplex(1 << 16);
        let (host_read, mut host_write) = tokio::io::split(host);
        let (agent_read, mut agent_write) = tokio::io::split(agent);
        tokio::spawn(async move {
            let mut requests = BufReader::new(agent_read).lines();
            while let Ok(Some(line)) = requests.next_line().await {
                let request: Value = serde_json::from_str(&line).unwrap();
                let replies = match request["method"].as_str() {
                    Some("initialize") => {
                        vec![result(&request, json!({"capabilities": *STDIO}))]
                    }
                    Some("session/resume") => {
                        assert_eq!(request["params"]["sessionId"], "kept");
                        assert_eq!(request["params"]["replayFrom"], json!({"type": "start"}));
                        assert_eq!(request["params"]["cwd"], "/work");
                        assert_eq!(request["params"]["mcpServers"], json!([*SERVER]));
                        vec![
                            json!({"jsonrpc": "2.0", "method": "session/update", "params": {"said": "before"}}),
                            result(&request, json!({})),
                        ]
                    }
                    _ => vec![],
                };
                for reply in replies {
                    let mut out = serde_json::to_vec(&reply).unwrap();
                    out.push(b'\n');
                    agent_write.write_all(&out).await.unwrap();
                }
            }
        });
        let mut lines = Lines::new(BufReader::new(host_read), 4096);

        let opened = open(
            &mut host_write,
            &mut lines,
            Path::new("/work"),
            Some("kept"),
            std::slice::from_ref(&*SERVER),
        )
        .await
        .unwrap();

        assert_eq!(opened.session, "kept");
        assert_eq!(
            opened.early,
            vec![
                json!({"jsonrpc": "2.0", "method": "session/update", "params": {"said": "before"}})
            ]
        );
    }

    #[tokio::test]
    async fn the_sessions_kept_in_a_folder_are_listed_page_by_page() {
        let (host, agent) = duplex(1 << 16);
        let (host_read, mut host_write) = tokio::io::split(host);
        let (agent_read, mut agent_write) = tokio::io::split(agent);
        tokio::spawn(async move {
            let mut requests = BufReader::new(agent_read).lines();
            while let Ok(Some(line)) = requests.next_line().await {
                let request: Value = serde_json::from_str(&line).unwrap();
                let reply = match request["method"].as_str() {
                    Some("initialize") => result(&request, json!({})),
                    Some("session/list") => {
                        assert_eq!(request["params"]["cwd"], "/work");
                        match request["params"]["cursor"].as_str() {
                            None => result(
                                &request,
                                json!({"sessions": [{"sessionId": "a", "cwd": "/work"}], "nextCursor": "2"}),
                            ),
                            Some("2") => result(
                                &request,
                                json!({"sessions": [{"sessionId": "b", "cwd": "/work"}]}),
                            ),
                            Some(other) => panic!("cursor {other}"),
                        }
                    }
                    _ => continue,
                };
                let mut out = serde_json::to_vec(&reply).unwrap();
                out.push(b'\n');
                agent_write.write_all(&out).await.unwrap();
            }
        });
        let mut lines = Lines::new(BufReader::new(host_read), 4096);

        let kept = kept(&mut host_write, &mut lines, Path::new("/work"))
            .await
            .unwrap();

        assert_eq!(
            kept,
            vec![
                json!({"sessionId": "a", "cwd": "/work"}),
                json!({"sessionId": "b", "cwd": "/work"})
            ]
        );
    }

    #[tokio::test]
    async fn what_the_agent_sends_before_it_answers_is_kept_in_order() {
        let update =
            |n: u32| json!({"jsonrpc": "2.0", "method": "session/update", "params": {"n": n}});
        let opened = open_with(move |request| match request["method"].as_str() {
            Some("initialize") => vec![update(1), result(request, json!({}))],
            Some("session/new") => vec![update(2), result(request, json!({"sessionId": "s1"}))],
            _ => vec![],
        })
        .await
        .unwrap();

        assert_eq!(opened.early, vec![update(1), update(2)]);
    }

    #[tokio::test]
    async fn a_message_longer_than_the_most_while_opening_is_an_error() {
        let error = open_with(|request| {
            vec![
                json!({"jsonrpc": "2.0", "method": "session/update", "params": {"pad": "x".repeat(8192)}}),
                result(request, json!({"sessionId": "s1"})),
            ]
        })
        .await
        .unwrap_err();

        assert_eq!(error.to_string(), too_large().to_string());
    }

    #[tokio::test]
    async fn a_refused_session_is_an_error_that_says_why() {
        let error = open_with(|request| match request["method"].as_str() {
            Some("initialize") => vec![result(request, json!({}))],
            _ => vec![json!({"jsonrpc": "2.0", "id": request["id"], "error": {"code": -32000, "message": "signed out"}})],
        })
        .await
        .unwrap_err();

        assert!(error.to_string().contains("signed out"), "{error}");
        assert!(needs_sign_in(&error));
    }

    #[tokio::test]
    async fn a_session_refused_for_another_reason_asks_for_no_sign_in() {
        let error = open_with(|request| match request["method"].as_str() {
            Some("initialize") => vec![result(request, json!({}))],
            _ => vec![json!({"jsonrpc": "2.0", "id": request["id"], "error": {"code": -32603, "message": "signed out"}})],
        })
        .await
        .unwrap_err();

        assert!(!needs_sign_in(&error));
    }

    #[tokio::test]
    async fn a_refusal_says_the_agent_s_reason_in_words_rather_than_as_json() {
        let error = open_with(|request| match request["method"].as_str() {
            Some("initialize") => vec![result(request, json!({}))],
            _ => vec![json!({"jsonrpc": "2.0", "id": request["id"], "error": {
                "code": -32603, "message": "Internal error",
                "data": "could not read Claude Code options"
            }})],
        })
        .await
        .unwrap_err();

        assert_eq!(
            error.to_string(),
            "the agent refused session/new: could not read Claude Code options"
        );
    }

    #[tokio::test]
    async fn a_session_with_no_id_is_an_error() {
        let error = open_with(|request| vec![result(request, json!({}))])
            .await
            .unwrap_err();

        assert!(error.to_string().contains("sessionId"), "{error}");
    }
    #[tokio::test]
    async fn a_checkpoint_taken_elsewhere_is_restored_only_by_an_agent_that_moves_it() {
        for moves in [false, true] {
            let (host, agent) = duplex(1 << 16);
            let (host_read, mut host_write) = tokio::io::split(host);
            let (agent_read, mut agent_write) = tokio::io::split(agent);
            let task = tokio::spawn(async move {
                let mut requests = BufReader::new(agent_read).lines();
                let mut restored = None;
                while let Ok(Some(line)) = requests.next_line().await {
                    let request: Value = serde_json::from_str(&line).unwrap();
                    let answer = match request["method"].as_str().unwrap() {
                        "initialize" => {
                            let mut adapter = json!({"checkpoint":1});
                            if moves {
                                adapter["checkpointMove"] = json!(1);
                            }
                            json!({"protocolVersion":2,"_meta":{"acpAdapter":adapter}})
                        }
                        "session/resume" => {
                            assert_eq!(request["params"]["cwd"], "/there");
                            json!({})
                        }
                        _ => {
                            restored = Some(request["params"].clone());
                            json!({"configOptions":[]})
                        }
                    };
                    let line = adroit_protocol::session::line(&result(&request, answer)).unwrap();
                    agent_write.write_all(&line).await.unwrap();
                }
                restored
            });
            let mut lines = Lines::new(BufReader::new(host_read), 4096);
            let opened = open_with_startup(
                &mut host_write,
                &mut lines,
                Path::new("/there"),
                Some("kept"),
                &[],
                Startup {
                    checkpoint: Some("opaque"),
                    checkpoint_cwd: Some(Path::new("/here")),
                    ..Startup::default()
                },
            )
            .await;
            assert_eq!(opened.is_ok(), moves);
            drop((host_write, lines));
            assert_eq!(
                task.await.unwrap(),
                moves.then(|| json!({"sessionId":"kept","checkpoint":"opaque","cwd":"/here"}))
            );
        }
    }

    #[tokio::test]
    async fn restoring_a_checkpoint_resumes_without_replay_and_applies_it_before_opening() {
        let told = "the agent no longer offers the saved value of model";
        for refuses in [None, Some("cannot restore opaque"), Some(told)] {
            let (host, agent) = duplex(1 << 16);
            let (host_read, mut host_write) = tokio::io::split(host);
            let (agent_read, mut agent_write) = tokio::io::split(agent);
            let task = tokio::spawn(async move {
                let mut requests = BufReader::new(agent_read).lines();
                let mut methods = Vec::new();
                while let Ok(Some(line)) = requests.next_line().await {
                    let request: Value = serde_json::from_str(&line).unwrap();
                    let method = request["method"].as_str().unwrap();
                    methods.push(method.to_string());
                    let reply = match method {
                        "initialize" => result(
                            &request,
                            json!({"protocolVersion":2,"_meta":{"acpAdapter":{"checkpoint":1}}}),
                        ),
                        "session/resume" => {
                            assert!(request["params"].get("replayFrom").is_none());
                            assert_eq!(request["params"]["sessionId"], "kept");
                            agent_write.write_all(&adroit_protocol::session::line(&json!({"method":"session/update","params":{"sessionId":"kept","update":{"sessionUpdate":"config_option_update","configOptions":[{"id":"model","currentValue":"old"}]}}})).unwrap()).await.unwrap();
                            result(&request, json!({}))
                        }
                        "_acp-adapter/session/restore" => {
                            assert_eq!(
                                request["params"],
                                json!({"sessionId":"kept","checkpoint":"opaque"})
                            );
                            if let Some(reason) = refuses {
                                json!({"id":request["id"],"error":{"code":-32602,"message":reason,"data":{"checkpoint":"opaque"}}})
                            } else {
                                result(
                                    &request,
                                    json!({"configOptions":[{"id":"model","currentValue":"saved"}]}),
                                )
                            }
                        }
                        _ => panic!("unexpected request: {request}"),
                    };
                    agent_write
                        .write_all(&adroit_protocol::session::line(&reply).unwrap())
                        .await
                        .unwrap();
                    if method == "_acp-adapter/session/restore" {
                        break;
                    }
                }
                methods
            });
            let mut lines = Lines::new(BufReader::new(host_read), 4096);
            let restored = restore(
                &mut host_write,
                &mut lines,
                Path::new("/work"),
                "kept",
                &[],
                "opaque",
            )
            .await;
            assert_eq!(restored.is_err(), refuses.is_some());
            if let Err(error) = &restored {
                assert_eq!(error.to_string().contains(told), refuses == Some(told));
                assert!(
                    !error.to_string().contains("opaque"),
                    "private failure details: {error}"
                );
            }
            if let Ok(opened) = restored {
                assert_eq!(opened.session, "kept");
                assert_eq!(opened.early.len(), 2);
                assert_eq!(
                    opened.early.last().unwrap()["params"]["update"]["configOptions"][0]["currentValue"],
                    "saved"
                );
            }
            assert_eq!(
                task.await.unwrap(),
                [
                    "initialize",
                    "session/resume",
                    "_acp-adapter/session/restore"
                ]
            );
        }
    }
    #[tokio::test]
    async fn startup_options_are_queried_only_when_the_agent_offers_them() {
        for supported in [false, true] {
            let (host, agent) = duplex(1 << 16);
            let (host_read, mut host_write) = tokio::io::split(host);
            let (agent_read, mut agent_write) = tokio::io::split(agent);
            let options = json!({"configOptions":[{"id":"native-setting", "type":"boolean", "currentValue":true, "_meta":{"native":17}}]});
            let expected = options.clone();
            let task = tokio::spawn(async move {
                let mut requests = BufReader::new(agent_read).lines();
                let mut methods = Vec::new();
                while let Ok(Some(line)) = requests.next_line().await {
                    let request: Value = serde_json::from_str(&line).unwrap();
                    let method = request["method"].as_str().unwrap();
                    methods.push(method.to_owned());
                    let reply = match method {
                        "initialize" => result(
                            &request,
                            if supported {
                                json!({"protocolVersion":2,"capabilities":{"session":{"options":{}}}})
                            } else {
                                json!({"protocolVersion":2})
                            },
                        ),
                        "session/options" => {
                            assert!(supported);
                            assert_eq!(
                                request["params"],
                                json!({"cwd":"/future/scratch", "sessionId":"kept"})
                            );
                            result(&request, options.clone())
                        }
                        _ => panic!("query must not open a conversation: {request}"),
                    };
                    agent_write
                        .write_all(&adroit_protocol::session::line(&reply).unwrap())
                        .await
                        .unwrap();
                }
                methods
            });
            let mut lines = Lines::new(BufReader::new(host_read), 4096);
            let read = self::options(
                &mut host_write,
                &mut lines,
                Path::new("/future/scratch"),
                Some("kept"),
            )
            .await
            .unwrap();
            assert_eq!(read, supported.then_some(expected));
            drop(lines);
            drop(host_write);
            assert_eq!(
                tokio::time::timeout(std::time::Duration::from_secs(2), task)
                    .await
                    .unwrap()
                    .unwrap(),
                if supported {
                    vec!["initialize", "session/options"]
                } else {
                    vec!["initialize"]
                }
            );
        }
    }

    #[tokio::test]
    async fn initial_choices_reach_setup_unchanged_and_its_final_snapshot_is_kept() {
        for resume in [None, Some("kept")] {
            let (host, agent) = duplex(1 << 16);
            let (host_read, mut host_write) = tokio::io::split(host);
            let (agent_read, mut agent_write) = tokio::io::split(agent);
            let values = vec![
                json!({"configId":"native-mode", "type":"id", "value":"careful"}),
                json!({"configId":"native-toggle", "type":"boolean", "value":true}),
            ];
            let expected = values.clone();
            let task = tokio::spawn(async move {
                let mut requests = BufReader::new(agent_read).lines();
                while let Ok(Some(line)) = requests.next_line().await {
                    let request: Value = serde_json::from_str(&line).unwrap();
                    let reply = match request["method"].as_str().unwrap() {
                        "initialize" => result(
                            &request,
                            json!({"protocolVersion":2,"capabilities":{"session":{"options":{}}}}),
                        ),
                        method => {
                            assert_eq!(
                                method,
                                if resume.is_some() {
                                    "session/resume"
                                } else {
                                    "session/new"
                                }
                            );
                            assert_eq!(request["params"]["configOptions"], json!(expected));
                            result(
                                &request,
                                json!({"sessionId":"kept", "configOptions":[{"id":"native-mode", "currentValue":"actual"}]}),
                            )
                        }
                    };
                    agent_write
                        .write_all(&adroit_protocol::session::line(&reply).unwrap())
                        .await
                        .unwrap();
                }
            });
            let mut lines = Lines::new(BufReader::new(host_read), 4096);
            let opened = open_with_options(
                &mut host_write,
                &mut lines,
                Path::new("/work"),
                resume,
                &[],
                &values,
            )
            .await
            .unwrap();
            assert_eq!(
                opened.early.last().unwrap()["params"]["update"]["configOptions"][0]["currentValue"],
                "actual"
            );
            drop(lines);
            drop(host_write);
            tokio::time::timeout(std::time::Duration::from_secs(2), task)
                .await
                .unwrap()
                .unwrap();
        }
    }
    #[tokio::test]
    async fn the_values_an_agent_is_set_up_with_are_set_unless_chosen_or_refused() {
        let (host, agent) = duplex(1 << 16);
        let (host_read, mut host_write) = tokio::io::split(host);
        let (agent_read, mut agent_write) = tokio::io::split(agent);
        let select = |id: &str, current: &str| {
            json!({"configId": id, "type": "select", "currentValue": current,
                "options": [{"value": "low"}, {"value": "high"}]})
        };
        let opened_with = json!([
            select("effort", "low"),
            select("mode", "low"),
            select("refused", "low"),
            select("chosen", "low"),
        ]);
        let task = tokio::spawn(async move {
            let mut asked = Vec::new();
            let mut requests = BufReader::new(agent_read).lines();
            while let Ok(Some(line)) = requests.next_line().await {
                let request: Value = serde_json::from_str(&line).unwrap();
                let reply = match request["method"].as_str().unwrap() {
                    "initialize" => result(
                        &request,
                        json!({"protocolVersion":2,"capabilities":{"session":{"options":{}}}}),
                    ),
                    "session/new" => result(
                        &request,
                        json!({"sessionId":"s", "configOptions": opened_with}),
                    ),
                    "session/set_config_option" => {
                        let params = &request["params"];
                        asked.push(params.clone());
                        if params["configId"] == "refused" {
                            json!({"jsonrpc":"2.0","id":request["id"],"error":{"code":-32602,"message":"no"}})
                        } else {
                            result(
                                &request,
                                json!({"configOptions":[select("effort", "high")]}),
                            )
                        }
                    }
                    method => panic!("unexpected {method}"),
                };
                agent_write
                    .write_all(&adroit_protocol::session::line(&reply).unwrap())
                    .await
                    .unwrap();
            }
            asked
        });
        let defaults: BTreeMap<String, String> = [
            ("effort", "high"),
            ("mode", "low"),
            ("refused", "high"),
            ("chosen", "high"),
            ("unknown", "high"),
        ]
        .into_iter()
        .map(|(id, value)| (id.into(), value.into()))
        .collect();
        let chosen = [json!({"configId":"chosen", "type":"id", "value":"low"})];
        let mut lines = Lines::new(BufReader::new(host_read), 4096);

        let opened = open_with_startup(
            &mut host_write,
            &mut lines,
            Path::new("/work"),
            None,
            &[],
            Startup {
                options: &chosen,
                defaults: Some(&defaults),
                ..Default::default()
            },
        )
        .await
        .unwrap();

        drop(lines);
        drop(host_write);
        let asked = tokio::time::timeout(std::time::Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap();
        assert_eq!(
            asked,
            [
                json!({"sessionId":"s","configId":"effort","value":"high","type":"id"}),
                json!({"sessionId":"s","configId":"refused","value":"high","type":"id"}),
            ]
        );
        assert_eq!(
            opened.early.last().unwrap()["params"]["update"]["configOptions"],
            json!([select("effort", "high")])
        );
    }

    #[tokio::test]
    async fn selected_initial_values_cannot_be_silently_sent_to_an_unsupported_agent() {
        let (host, agent) = duplex(1 << 16);
        let (host_read, mut host_write) = tokio::io::split(host);
        let (agent_read, mut agent_write) = tokio::io::split(agent);
        let task = tokio::spawn(async move {
            let mut requests = BufReader::new(agent_read).lines();
            let request: Value =
                serde_json::from_str(&requests.next_line().await.unwrap().unwrap()).unwrap();
            assert_eq!(request["method"], "initialize");
            agent_write
                .write_all(
                    &adroit_protocol::session::line(&result(
                        &request,
                        json!({"protocolVersion":2}),
                    ))
                    .unwrap(),
                )
                .await
                .unwrap();
            assert!(
                requests.next_line().await.unwrap().is_none(),
                "unsupported setup must not open a conversation"
            );
        });
        let mut lines = Lines::new(BufReader::new(host_read), 4096);
        let error = open_with_options(
            &mut host_write,
            &mut lines,
            Path::new("/work"),
            None,
            &[],
            &[json!({"configId":"mode", "type":"id", "value":"careful"})],
        )
        .await
        .unwrap_err();
        assert!(
            error
                .to_string()
                .contains("does not support initial options")
        );
        drop(lines);
        drop(host_write);
        tokio::time::timeout(std::time::Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap();
    }
    #[tokio::test]
    async fn initial_setup_can_report_no_options_when_the_advertised_choices_disappear() {
        let (host, agent) = duplex(1 << 16);
        let (host_read, mut host_write) = tokio::io::split(host);
        let (agent_read, mut agent_write) = tokio::io::split(agent);
        let task = tokio::spawn(async move {
            let mut requests = BufReader::new(agent_read).lines();
            while let Ok(Some(line)) = requests.next_line().await {
                let request: Value = serde_json::from_str(&line).unwrap();
                let reply = match request["method"].as_str().unwrap() {
                    "initialize" => result(
                        &request,
                        json!({"protocolVersion":2,"capabilities":{"session":{"options":{}}}}),
                    ),
                    "session/new" => result(&request, json!({"sessionId":"created"})),
                    _ => panic!("unexpected request: {request}"),
                };
                agent_write
                    .write_all(&adroit_protocol::session::line(&reply).unwrap())
                    .await
                    .unwrap();
            }
        });
        let mut lines = Lines::new(BufReader::new(host_read), 4096);
        let opened = open_with_options(
            &mut host_write,
            &mut lines,
            Path::new("/work"),
            None,
            &[],
            &[json!({"configId":"retired", "type":"id", "value":"old"})],
        )
        .await;
        drop(lines);
        drop(host_write);
        tokio::time::timeout(std::time::Duration::from_secs(2), task)
            .await
            .unwrap()
            .unwrap();
        let opened = opened.expect("omitting the options is a valid empty configuration");
        assert_eq!(
            opened.early.last().unwrap()["params"]["update"]["configOptions"],
            json!([])
        );
    }
}
