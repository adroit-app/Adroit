//! Session-authenticated MCP: only its tools cross this entrance.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use adroit_link::{Accepted, Fingerprint, Origin, Peers, Server, Stream, byte_stream};
use adroit_mcp::{Adroit, SessionsFilter, StartSession};
use adroit_protocol::session::{SessionReply, SessionRequest, line};
use adroit_protocol::sessions::{Session, SessionsReply, SessionsRequest};
use adroit_sessions::relay::socket_for;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};

use super::serve::Shared;

const STOPPING_ONESELF: Duration = Duration::from_secs(2);
mod terminals;

struct SessionPeers(Arc<Shared>);

impl Peers for SessionPeers {
    fn knows(&self, client: &Fingerprint) -> bool {
        self.0.sessions.caller(client).is_some()
    }

    fn enroll(&self, _: Fingerprint, _: &str) -> std::io::Result<()> {
        Err(std::io::Error::other("sessions cannot pair devices"))
    }
}

pub(super) async fn serve(listener: UnixListener, shared: Arc<Shared>) -> std::io::Result<()> {
    let server = Arc::new(Server::new(
        shared.server.identity().clone(),
        Arc::new(SessionPeers(shared.clone())),
    ));
    loop {
        let (socket, _) = listener.accept().await?;
        let shared = shared.clone();
        let server = server.clone();
        tokio::spawn(async move {
            let (read, write) = byte_stream(socket);
            let Ok(Accepted::Link(mut connection)) =
                server.accept(read, write, Origin::Elsewhere).await
            else {
                return;
            };
            let client = connection.remote();
            while let Some(stream) = connection.accept().await {
                let shared = shared.clone();
                tokio::spawn(async move { answer(stream, shared, client).await });
            }
        });
    }
}

async fn answer(mut stream: Stream, shared: Arc<Shared>, client: Fingerprint) {
    if stream.name() != "mcp" {
        stream.reset("a session may only use its MCP tools");
        return;
    }
    while let Ok(Some(message)) = stream.recv().await {
        let Some(own) = shared.sessions.caller(&client) else {
            stream.reset("the session's credential is no longer valid");
            return;
        };
        let Ok(message) = std::str::from_utf8(&message) else {
            stream.reset("the MCP message is not UTF-8");
            return;
        };
        let machine = Machine {
            shared: shared.clone(),
            own: own.clone(),
        };
        if let Some(answer) = adroit_mcp::answer(message, &machine, &own).await {
            let Ok(bytes) = line(&answer) else { return };
            for piece in bytes.chunks(adroit_link::MAX_MESSAGE) {
                if stream.send(piece.to_vec()).await.is_err() {
                    return;
                }
            }
        }
    }
    stream.finish();
}

struct Machine {
    shared: Arc<Shared>,
    own: String,
}

impl Machine {
    fn preferences(&self) -> Result<adroit_protocol::delegation::Settings, String> {
        self.shared.requests.as_ref().map_or_else(|| Ok(Default::default()), |source| source.read())
            .map_err(|_| "the delegation settings cannot be read; starting sessions and work requests are disabled".into())
    }

    async fn post(
        &self,
        id: &str,
        text: &str,
        kind: adroit_protocol::delegation::Kind,
    ) -> Result<adroit_protocol::delegation::Asked, String> {
        let id = self.shared.sessions.resolve(id)?;
        if id == self.own {
            return Err("a session cannot prompt itself".into());
        }
        let id = id.as_str();
        if self.shared.sessions.is_sleeping(id) {
            self.shared.sessions.wake(id).await?;
        }
        let (mut replies, _) = self.subscribe(id, 0, true).await?;
        if !replies.correspondence {
            return Err("this host must be restarted with correspondence support before receiving peer messages".into());
        }
        if kind == adroit_protocol::delegation::Kind::Request && !replies.requests {
            return Err("this host must be restarted with work-request policy support before receiving requests".into());
        }
        let draft = adroit_protocol::delegation::Draft {
            relay: None,
            kind,
            id: unique(),
            sender: self.shared.sessions.party(&self.own)?,
            recipient: self.shared.sessions.party(id)?,
            body: text.into(),
            at: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
                .try_into()
                .unwrap_or(u64::MAX),
        };
        let requests_enabled = kind == adroit_protocol::delegation::Kind::Request
            && self.preferences().is_ok_and(|settings| settings.requests);
        let store = self.shared.correspondence.clone();
        let (message, taken_up) = tokio::task::spawn_blocking(move || {
            let taken_up = requests_enabled
                && store.takes_requests(&draft.sender.code, &draft.recipient.code)?;
            store.append(draft).map(|message| (message, taken_up))
        })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
        let receipt = adroit_protocol::delegation::Asked {
            sent: message.draft.id.clone(), taken_up,
            note: (!taken_up).then(|| "Information only under the current work-request settings. Handling is checked again at handover; this grants no native permissions.".into()),
        };
        // The commit is the receipt. Notification is only a wake hint: the
        // host also discovers pending rows when this connection disappears.
        let _ = replies
            .send(&SessionRequest::Deliver {
                id: message.draft.id,
            })
            .await;
        Ok(receipt)
    }

    /// The session `id`'s stream, subscribed from `from`, once its host has
    /// named the agent's session; and that name.
    async fn subscribe(
        &self,
        id: &str,
        back: u64,
        wake: bool,
    ) -> Result<(Replies, String), String> {
        loop {
            match Self::subscribe_once(&self.shared, id, back).await {
                Ok(subscribed) => return Ok(subscribed),
                Err(_) if wake && self.shared.sessions.is_sleeping(id) => {
                    self.shared.sessions.wake(id).await?;
                }
                Err(error) => return Err(error),
            }
        }
    }

    async fn subscribe_once(
        shared: &Shared,
        id: &str,
        back: u64,
    ) -> Result<(Replies, String), String> {
        let socket = socket_for(&shared.sessions.dir, &format!("session/{id}"))
            .ok_or("invalid session id")?;
        let stream = UnixStream::connect(socket)
            .await
            .map_err(|e| e.to_string())?;
        let (read, write) = stream.into_split();
        let mut replies = Replies {
            write,
            read: BufReader::new(read).lines(),
            correspondence: false,
            requests: false,
            relays: false,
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
            if let SessionReply::Hello {
                session,
                correspondence,
                requests,
                relays,
                ..
            } = replies.next().await?
            {
                replies.correspondence = correspondence;
                replies.requests = requests;
                replies.relays = relays;
                return Ok((replies, session));
            }
        }
    }
}

impl Adroit for Machine {
    async fn models(&self, profile: Option<&str>, cwd: Option<&str>) -> Result<Value, String> {
        let configured = self.shared.sessions.configured()?;
        let sessions = &configured;
        if profile.is_some_and(|id| !sessions.agents.contains_key(id)) {
            return Err("the requested profile is not configured".into());
        }
        let own = sessions.party(&self.own)?;
        let cwd = filter_directory(cwd.unwrap_or(&own.cwd)).await?;
        let cwd = cwd.to_str().ok_or("the folder is not UTF-8")?.to_string();
        let mut pending = sessions
            .agents
            .iter()
            .filter(|(id, _)| profile.is_none_or(|wanted| wanted == id.as_str()));
        let mut probes = tokio::task::JoinSet::new();
        let mut entries = Vec::new();
        loop {
            while probes.len() < 4 {
                let Some((id, agent)) = pending.next() else {
                    break;
                };
                let id = id.clone();
                let provider = match agent {
                    adroit_sessions::sessions::Agent::Adapter(config) => {
                        config.adapter.name().to_string()
                    }
                    adroit_sessions::sessions::Agent::Command { .. } => id.clone(),
                };
                let sessions = sessions.clone();
                let cwd = cwd.clone();
                probes.spawn(async move {
                    let mut entry = serde_json::json!({"id":id,"agent":provider,"options":null});
                    match sessions.options(&id, &cwd, None).await {
                        Ok(Some(options)) => entry["options"] = options,
                        Ok(None) => {}
                        Err(_) => {
                            entry["error"] =
                                Value::String("native startup options are unavailable".into())
                        }
                    }
                    entry
                });
            }
            let Some(entry) = probes.join_next().await else {
                break;
            };
            entries.push(entry.map_err(|_| "native startup discovery failed")?);
        }
        entries.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        Ok(serde_json::json!({"profiles":entries}))
    }

    async fn authorize_thread(&self, thread: &str) -> Result<(), String> {
        let (_, own) =
            tokio::time::timeout(Duration::from_secs(5), self.subscribe(&self.own, 0, false))
                .await
                .map_err(|_| {
                    "the session host did not identify its conversation in time".to_string()
                })??;
        if thread == own {
            Ok(())
        } else {
            Err("only the session's own conversation can act for it; subagents return their results to it".into())
        }
    }

    async fn sessions(&self, filter: SessionsFilter<'_>) -> Result<Vec<Session>, String> {
        let wanted_dir = match filter.dir {
            Some(path) => Some(filter_directory(path).await?),
            None => None,
        };
        let wanted_repo = match filter.repo {
            Some(path) => {
                let path = filter_directory(path).await?;
                Some(
                    self.shared
                        .repository_id(&path.display().to_string())
                        .await?
                        .ok_or_else(|| {
                            format!(
                                "{} is in no repository a version-control provider keeps",
                                path.display()
                            )
                        })?,
                )
            }
            None => None,
        };
        let listed = match ask_sessions(&self.shared, SessionsRequest::List).await? {
            SessionsReply::Sessions { sessions } => sessions,
            _ => return Err("the server answered something other than the sessions".into()),
        };
        if wanted_dir.is_none() && wanted_repo.is_none() {
            return Ok(listed);
        }
        let mut identities = HashMap::<PathBuf, Option<String>>::new();
        let mut kept = Vec::new();
        for session in listed {
            let path = PathBuf::from(&session.cwd);
            let cwd = tokio::task::spawn_blocking(move || adroit_files::resolve_path(&path))
                .await
                .map_err(|error| error.to_string())?;
            if wanted_dir.as_ref().is_some_and(|dir| !cwd.starts_with(dir)) {
                continue;
            }
            if let Some(wanted) = &wanted_repo {
                let identity = match identities.get(&cwd) {
                    Some(identity) => identity.clone(),
                    None => {
                        let identity = self
                            .shared
                            .repository_id(&cwd.display().to_string())
                            .await
                            .ok()
                            .flatten();
                        identities.insert(cwd.clone(), identity.clone());
                        identity
                    }
                };
                if identity.as_ref() != Some(wanted) {
                    continue;
                }
            }
            kept.push(session);
        }
        Ok(kept)
    }

    async fn opened_by(
        &self,
        code: &str,
    ) -> Result<Option<adroit_protocol::delegation::Party>, String> {
        let store = self.shared.correspondence.clone();
        let code = code.to_string();
        tokio::task::spawn_blocking(move || store.opened_by(&code))
            .await
            .map_err(|_| "the recorded opener is unavailable".to_string())?
            .map_err(|error| error.to_string())
    }

    async fn start(
        &self,
        choices: StartSession<'_>,
    ) -> Result<adroit_protocol::delegation::Party, String> {
        let StartSession {
            cwd,
            agent,
            profile,
            model,
            permissions,
            worktree,
            name,
            base,
            background,
        } = choices;
        if !self.preferences()?.enabled {
            return Err("starting sessions through MCP is disabled in delegation settings".into());
        }
        let configured = self.shared.sessions.configured()?;
        let agent = crate::profiles::select(
            &configured.agents,
            configured.default_profile.as_deref(),
            profile,
            agent,
        )?;
        let name = name
            .map(adroit_sessions::sessions::agent_name)
            .transpose()?;
        if base.is_some() && worktree.is_none() {
            return Err("a base revision needs a new worktree".into());
        }
        let from = base.map(|revision| adroit_protocol::sessions::Fetched::Revision {
            revision: revision.into(),
        });
        if model.is_some() || permissions.is_some() {
            filter_directory(cwd).await?;
        }
        let opener = self.shared.sessions.party(&self.own)?;
        let reveal_from = (!background).then(|| opener.code.clone());
        let request = SessionsRequest::Start {
            options_cwd: None,
            profile_revision: None,
            config_options: Vec::new(),
            cwd: cwd.into(),
            agent: agent.into(),
            resume: None,
            worktree: worktree.map(str::to_string),
            from: from.clone(),
        };
        let meta = permissions
            .map(|permissions| serde_json::json!({"acpAdapter":{"permissions":permissions}}));
        let reply = match (model, meta.as_ref()) {
            (model, meta) if model.is_some() || meta.is_some() => SessionsReply::Started {
                session: configured
                    .start_selected(
                        cwd,
                        agent,
                        worktree,
                        from.as_ref(),
                        adroit_sessions::sessions::Startup { model, meta },
                    )
                    .await?,
            },
            _ => configured_sessions(&configured, request).await?,
        };
        match reply {
            SessionsReply::Started { session } => {
                let code = self.shared.sessions.conversation_code(&session.id)?;
                let store = self.shared.correspondence.clone();
                tokio::task::spawn_blocking(move || store.remember_opener(&code, &opener))
                    .await
                    .map_err(|_| {
                        format!(
                            "the session {} started but its opener could not be recorded",
                            session.id
                        )
                    })?
                    .map_err(|error| {
                        format!(
                            "the session {} started but its opener could not be recorded: {error}",
                            session.id
                        )
                    })?;
                if let Some(name) = name {
                    self.shared
                        .sessions
                        .name_from_agent(&session.id, name)
                        .await
                        .map_err(|error| {
                            format!(
                                "the session {} started, but could not be named: {error}",
                                session.id
                            )
                        })?;
                }
                if let Some(model) = model {
                    let logged = self.cached_logged(&session.id,u64::MAX).await.map_err(|_|format!("the session {} started, but its actual model could not be confirmed; no first prompt was sent",session.id))?;
                    if !adroit_sessions::startup::applied(&logged, model) {
                        return Err(format!(
                            "the session {} started, but the native setup did not accept the requested model; no first prompt was sent",
                            session.id
                        ));
                    }
                }
                let started = self.shared.sessions.party(&session.id).map_err(|_|format!("the session {} started, but its public identity could not be read; no first prompt was sent",session.id))?;
                if let Some(parent) = reveal_from {
                    self.shared.peer_starts.record(&session.id, &parent);
                }
                Ok(started)
            }
            _ => Err("the server answered something other than the session started".into()),
        }
    }

    async fn prompt(&self, id: &str, text: &str) -> Result<(), String> {
        self.post(id, text, adroit_protocol::delegation::Kind::Message)
            .await
            .map(|_| ())
    }

    async fn request(
        &self,
        id: &str,
        text: &str,
    ) -> Result<adroit_protocol::delegation::Asked, String> {
        self.post(id, text, adroit_protocol::delegation::Kind::Request)
            .await
    }

    async fn propose_relay(
        &self,
        to: &[String],
        body: &str,
    ) -> Result<adroit_protocol::relay::Proposed, String> {
        use adroit_protocol::sessions::SessionState;
        let listed = self
            .shared
            .sessions
            .list()
            .await
            .map_err(|error| error.to_string())?;
        let proposer = self.shared.sessions.party(&self.own)?;
        let mut recipients = Vec::new();
        for to in to {
            let id = self.shared.sessions.resolve(to)?;
            let target = listed
                .iter()
                .find(|session| session.id == id)
                .ok_or("no conversation has that id or code")?;
            if matches!(
                target.state,
                Some(SessionState::Stopped | SessionState::Released | SessionState::Failed)
            ) {
                return Err(format!(
                    "{} has ended and cannot receive relayed words",
                    target.code.as_deref().unwrap_or(to)
                ));
            }
            recipients.push(self.shared.sessions.party(&id)?);
        }
        let store = self.shared.correspondence.clone();
        let id = unique();
        let body = body.to_string();
        let at = now_ms();
        let proposal = tokio::task::spawn_blocking(move || {
            store.propose_relay(&id, &proposer, &recipients, &body, at)
        })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
        Ok(adroit_protocol::relay::Proposed { proposed:proposal.id,to:proposal.recipients,note:"Waiting for the user's window review; nothing has been sent. The user may exclude recipients, approve these exact words once, decline, or leave them for later.".into() })
    }

    async fn logged(&self, id: &str, count: u64) -> Result<Vec<Value>, String> {
        let id = self.shared.sessions.resolve(id)?;
        if self.shared.sessions.is_sleeping(&id) {
            return self.cached_logged(&id, count).await;
        }
        match self.live_logged(&id, count).await {
            Ok(logged) => Ok(logged),
            Err(live) => self.cached_logged(&id, count).await.map_err(|cached| {
                format!("the conversation could not be read from its host ({live}) or its cache ({cached})")
            }),
        }
    }

    async fn timeline(&self) -> Result<Vec<adroit_protocol::timeline::Tree>, String> {
        let code = self.shared.sessions.conversation_code(&self.own)?;
        let store = self.shared.correspondence.clone();
        tokio::task::spawn_blocking(move || store.timeline(&code).map(|timeline| timeline.trees()))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())
    }

    async fn record_timeline(
        &self,
        ops: Vec<adroit_protocol::timeline::Op>,
    ) -> Result<adroit_protocol::timeline::Report, String> {
        let code = self.shared.sessions.conversation_code(&self.own)?;
        let store = self.shared.correspondence.clone();
        let entry = adroit_protocol::timeline::Entry {
            at_ms: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_millis()
                .try_into()
                .unwrap_or(u64::MAX),
            ops,
        };
        tokio::task::spawn_blocking(move || store.record_timeline(&code, &entry))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())
    }

    async fn rename(&self, id: &str, name: &str) -> Result<String, String> {
        if id != self.own {
            return Err("a session can only name itself".into());
        }
        let session = self.shared.sessions.name_from_agent(id, name).await?;
        session
            .title
            .ok_or_else(|| "the session has no name".into())
    }

    async fn close(&self, id: &str) -> Result<(), String> {
        if id != self.own {
            return Err("a session can only close itself".into());
        }
        self.end(id, false).await
    }

    async fn release(&self, id: &str) -> Result<(), String> {
        self.end(id, true).await
    }
}

impl Machine {
    async fn cached_logged(&self, id: &str, count: u64) -> Result<Vec<Value>, String> {
        let socket = socket_for(&self.shared.sessions.dir, &format!("session/{id}"))
            .ok_or("invalid session id")?;
        adroit_sessions::archive::logged(&socket, count)
            .await
            .map_err(|error| error.to_string())
    }

    async fn live_logged(&self, id: &str, count: u64) -> Result<Vec<Value>, String> {
        let (mut replies, _) = self.subscribe(id, count, false).await?;
        let mut logged = Vec::new();
        loop {
            match replies.next().await? {
                SessionReply::Entry(entry) => logged.push(entry.acp),
                SessionReply::CaughtUp { .. } => return Ok(logged),
                _ => {}
            }
        }
    }

    async fn end(&self, id: &str, released: bool) -> Result<(), String> {
        let id = self.shared.sessions.resolve(id)?;
        let id = id.as_str();
        if id == self.own {
            // Ending the agent also stops its MCP process; send its answer first.
            let shared = self.shared.clone();
            let id = id.to_string();
            tokio::spawn(async move {
                tokio::time::sleep(STOPPING_ONESELF).await;
                let _ = end(&shared, &id, released).await;
            });
            return Ok(());
        }
        end(&self.shared, id, released).await
    }
}

async fn end(shared: &Shared, id: &str, released: bool) -> Result<(), String> {
    let request = if released {
        SessionsRequest::Release { id: id.into() }
    } else {
        SessionsRequest::Stop { id: id.into() }
    };
    match ask_sessions(shared, request).await? {
        SessionsReply::Released { .. } | SessionsReply::Stopped { .. } => Ok(()),
        _ => Err("the server answered something other than the session ended".into()),
    }
}

async fn filter_directory(path: &str) -> Result<PathBuf, String> {
    if !Path::new(path).is_absolute() {
        return Err("session filters require absolute directories".into());
    }
    let real = tokio::fs::canonicalize(path)
        .await
        .map_err(|error| format!("cannot read directory {path}: {error}"))?;
    if !tokio::fs::metadata(&real)
        .await
        .map_err(|error| error.to_string())?
        .is_dir()
    {
        return Err(format!("{path} is not a directory"));
    }
    Ok(real)
}

async fn ask_sessions(shared: &Shared, request: SessionsRequest) -> Result<SessionsReply, String> {
    configured_sessions(&shared.sessions, request).await
}

async fn configured_sessions(
    sessions: &adroit_sessions::sessions::Sessions,
    request: SessionsRequest,
) -> Result<SessionsReply, String> {
    match sessions.answer(request).await {
        SessionsReply::Refused { reason } => Err(reason),
        reply => Ok(reply),
    }
}

/// What a session's host says, a reply at a time.
struct Replies {
    write: tokio::net::unix::OwnedWriteHalf,
    read: tokio::io::Lines<BufReader<tokio::net::unix::OwnedReadHalf>>,
    correspondence: bool,
    requests: bool,
    relays: bool,
}

impl Replies {
    async fn send(&mut self, request: &SessionRequest) -> Result<(), String> {
        self.write
            .write_all(&line(request).map_err(|e| e.to_string())?)
            .await
            .map_err(|e| e.to_string())
    }

    async fn next(&mut self) -> Result<SessionReply, String> {
        let line = self
            .read
            .next_line()
            .await
            .map_err(|e| e.to_string())?
            .ok_or("the session's host ended the stream")?;
        serde_json::from_str(&line).map_err(|e| e.to_string())
    }
}
/// An id no other client of the session uses.
pub(super) fn unique() -> String {
    let at = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default();
    static NEXT: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    format!(
        "{}-{}-{}",
        at.as_nanos(),
        std::process::id(),
        NEXT.fetch_add(1, std::sync::atomic::Ordering::Relaxed)
    )
}

pub(super) fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}

/// A user-approved target must support relay headers and input provenance.
pub(super) async fn relay_receiver(
    shared: &Shared,
    id: &str,
) -> Result<adroit_protocol::delegation::Party, String> {
    let id = shared.sessions.resolve(id)?;
    if shared.sessions.is_sleeping(&id) {
        shared.sessions.wake(&id).await?;
    }
    let (replies, _) = tokio::time::timeout(
        Duration::from_secs(5),
        Machine::subscribe_once(shared, &id, 0),
    )
    .await
    .map_err(|_| "the receiving host did not become ready in time".to_string())??;
    if !replies.relays {
        return Err("this host must be restarted with window-approved relay support".into());
    }
    shared.sessions.party(&id)
}
