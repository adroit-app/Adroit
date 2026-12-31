//! Session-authenticated MCP: only its tools cross this entrance.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

use adroit_link::{Accepted, Fingerprint, Origin, Peers, Server, Stream, byte_stream};
use adroit_mcp::{Adroit, Child, MoveSession, Moving, SessionsFilter, StartSession};
use adroit_protocol::session::{SessionReply, SessionRequest, line};
use adroit_protocol::sessions::{Fetched, Session, SessionsReply, SessionsRequest};
use adroit_sessions::relay::socket_for;
use adroit_sessions::sessions::Destination;
use serde_json::Value;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};

use super::serve::{Served, Shared};

const STOPPING_ONESELF: Duration = Duration::from_secs(2);

/// How long the hosts have to tell what was logged lately, so that one that
/// hangs does not hold up a list of all sessions.
const TELLING_LATELY: Duration = Duration::from_secs(2);

mod terminals;

struct SessionPeers(Arc<Served>);

impl Peers for SessionPeers {
    fn knows(&self, client: &Fingerprint) -> bool {
        self.0.environments.caller(client).is_some()
    }

    fn enroll(&self, _: Fingerprint, _: &str) -> std::io::Result<()> {
        Err(std::io::Error::other("sessions cannot pair devices"))
    }
}

pub(super) async fn serve(listener: UnixListener, served: Arc<Served>) -> std::io::Result<()> {
    let server = Arc::new(Server::new(
        served.server.identity().clone(),
        Arc::new(SessionPeers(served.clone())),
    ));
    loop {
        let (socket, _) = listener.accept().await?;
        let served = served.clone();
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
                let served = served.clone();
                tokio::spawn(async move { answer(stream, served, client).await });
            }
        });
    }
}

async fn answer(mut stream: Stream, served: Arc<Served>, client: Fingerprint) {
    if stream.name() != "mcp" {
        stream.reset("a session may only use its MCP tools");
        return;
    }
    while let Ok(Some(message)) = stream.recv().await {
        let Some((shared, own)) = served.environments.caller(&client) else {
            stream.reset("the session's credential is no longer valid");
            return;
        };
        let Ok(message) = std::str::from_utf8(&message) else {
            stream.reset("the MCP message is not UTF-8");
            return;
        };
        let machine = Machine {
            shared,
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

pub(crate) struct Machine {
    shared: Arc<Shared>,
    own: String,
}

impl Machine {
    /// The machine as the session `own` reaches it.
    pub(crate) fn of(shared: Arc<Shared>, own: String) -> Self {
        Self { shared, own }
    }

    /// Tells the parent `id` what `draft` says of its child, once for each
    /// `told`.
    pub(crate) async fn notify(
        &self,
        id: &str,
        draft: adroit_protocol::delegation::Draft,
        told: String,
    ) -> Result<(), String> {
        if self.shared.sessions.is_sleeping(id) {
            self.shared.sessions.wake(id).await?;
        }
        let (mut replies, _) = self.subscribe(id, 0, true).await?;
        if !replies.notices {
            return Err("this host must be restarted before it is told of its children".into());
        }
        let store = self.shared.correspondence.clone();
        let message = tokio::task::spawn_blocking(move || store.notify(draft, &told))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())?;
        if let Some(message) = message {
            // Only a wake hint, as for any other message.
            let _ = replies
                .send(&SessionRequest::Deliver {
                    id: message.draft.id,
                })
                .await;
        }
        Ok(())
    }

    /// Tells the session itself what became of what it asked for, once for
    /// each `id`.
    pub(crate) async fn tell_own(&self, id: &str, body: String) -> Result<(), String> {
        let own = self.shared.sessions.party(&self.own)?;
        let draft = adroit_protocol::delegation::Draft {
            relay: None,
            kind: adroit_protocol::delegation::Kind::Notice,
            id: id.into(),
            sender: own.clone(),
            recipient: own,
            body,
            at: now_ms(),
        };
        // Retained before the host is reached: a host that cannot be woken or
        // reached now reads it from the inbox once it runs.
        let store = self.shared.correspondence.clone();
        let message = tokio::task::spawn_blocking(move || match store.message(&draft.id)? {
            Some(told) => Ok(told),
            None => store.tell_own(draft),
        })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
        if self.shared.sessions.is_sleeping(&self.own) {
            self.shared.sessions.wake(&self.own).await?;
        }
        // One that is closed hears of it once it is continued.
        if self.shared.sessions.is_closed(&self.own) {
            return Ok(());
        }
        let (mut replies, _) = self.subscribe(&self.own, 0, true).await?;
        if !replies.notices {
            return Err("this host must be restarted before it is told of anything".into());
        }
        // Only a wake hint, as for any other message.
        let _ = replies
            .send(&SessionRequest::Deliver {
                id: message.draft.id,
            })
            .await;
        Ok(())
    }

    /// The requests of the session `id`'s agent that no one has answered.
    pub(crate) async fn questions(&self, id: &str) -> Result<Vec<Value>, String> {
        let (mut replies, _) = self.subscribe(id, 0, false).await?;
        replies.questions().await
    }

    /// The latest session of `id`, a child of this conversation's.
    async fn child(&self, id: &str) -> Result<Session, String> {
        let code = self.shared.sessions.conversation_code(id)?;
        self.children(Some(&code))
            .await?
            .pop()
            .map(|child| child.session)
            .ok_or_else(|| format!("{id} is no child of this session"))
    }

    fn preferences(&self) -> Result<adroit_protocol::delegation::Settings, String> {
        self.shared.requests.as_ref().map_or_else(|| Ok(Default::default()), |source| source.read())
            .map_err(|_| "the delegation settings cannot be read; starting sessions and work requests are disabled".into())
    }

    /// Whether the conversation `code` manages this one.
    async fn answers_to(&self, code: &str) -> Result<bool, String> {
        let own = self.shared.sessions.conversation_code(&self.own)?;
        let store = self.shared.correspondence.clone();
        let parent = tokio::task::spawn_blocking(move || store.parent_of(&own))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())?;
        Ok(parent.is_some_and(|parent| parent.code == code))
    }

    /// Whether what this conversation says to `code` counts as the user's.
    async fn speaks_for_user_to(&self, code: &str) -> Result<bool, String> {
        let own = self.shared.sessions.conversation_code(&self.own)?;
        let store = self.shared.correspondence.clone();
        let code = code.to_string();
        let minds = tokio::task::spawn_blocking(move || store.minds(&own, &code))
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())?;
        Ok(minds && self.preferences()?.requests)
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
        let mut replies = Replies::connect(&socket).await?;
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
                notices,
                progress,
                asks,
                ..
            } = replies.next().await?
            {
                replies.correspondence = correspondence;
                replies.requests = requests;
                replies.relays = relays;
                replies.notices = notices;
                replies.progress = progress;
                replies.asks = asks;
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
                let provider = match agent.kind {
                    adroit_chat::Kind::Acp { .. } => id.clone(),
                    ref kind => kind.name().to_string(),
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
        let listed = match crate::family::answer(&self.shared, SessionsRequest::List).await {
            SessionsReply::Sessions { sessions, .. } => sessions,
            SessionsReply::Refused { reason } => return Err(reason),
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
            independent,
            stays_in_scratch,
        } = choices;
        if !self.preferences()?.enabled {
            return Err("starting sessions through MCP is disabled in delegation settings".into());
        }
        let sessions = &self.shared.sessions;
        if !stays_in_scratch && sessions.in_scratch(&self.own) && !sessions.folder_in_scratch(cwd) {
            return Err(format!(
                "this session works in scratch, and {cwd} is outside it. If this conversation is about the work there, call `move_session` with that folder first, end the turn, and start the child after the move. If the conversation spans several repositories, or the child's work is in a different context than this conversation, call `start_session` again with `stays_in_scratch` true."
            ));
        }
        let launch = adroit_protocol::sessions::Launch {
            cwd: cwd.into(),
            profile: profile.map(str::to_string),
            agent: agent.map(str::to_string),
            model: model.map(str::to_string),
            permissions: permissions.cloned(),
            worktree: worktree.map(str::to_string),
            base: base.map(str::to_string),
            name: name.map(str::to_string),
        };
        let opener = self.shared.sessions.party(&self.own)?;
        let session = crate::launch::start(&self.shared.sessions, &launch, true).await?;
        let code = self.shared.sessions.conversation_code(&session.id)?;
        let store = self.shared.correspondence.clone();
        tokio::task::spawn_blocking(move || {
            store.remember_opener(&code, &opener)?;
            if independent {
                Ok(())
            } else {
                store.adopt(&code, &opener)
            }
        })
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
        crate::launch::settle(&self.shared.sessions, &session, &launch).await?;
        self.shared.sessions.party(&session.id).map_err(|_|format!("the session {} started, but its public identity could not be read; no first prompt was sent",session.id))
    }

    async fn children(&self, id: Option<&str>) -> Result<Vec<Child>, String> {
        let sessions = self.sessions(SessionsFilter::default()).await?;
        let latest = crate::family::latest(&sessions);
        let wanted = id
            .map(|id| self.shared.sessions.conversation_code(id))
            .transpose()?;
        let own = self.shared.sessions.conversation_code(&self.own)?;
        let store = self.shared.correspondence.clone();
        let family = tokio::task::spawn_blocking(move || {
            store
                .children_of(&own)?
                .into_iter()
                .filter(|code| wanted.as_ref().is_none_or(|wanted| wanted == code))
                .map(|code| Ok((store.timeline(&code)?.trees(), code)))
                .collect::<std::io::Result<Vec<_>>>()
        })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
        if family.is_empty()
            && let Some(id) = id
        {
            return Err(format!("{id} is no child of this session"));
        }
        let mut children = Vec::new();
        for (plan, code) in family {
            let Some(session) = latest.get(code.as_str()) else {
                continue;
            };
            children.push(Child {
                quiet_seconds: crate::family::quiet(&self.shared, session)
                    .map(|quiet| quiet.as_secs()),
                // One that just ended, or was just answered, asks nothing.
                asks: if session.waiting {
                    self.questions(&session.id).await.unwrap_or_default()
                } else {
                    Vec::new()
                },
                session: (*session).clone(),
                plan,
            });
        }
        Ok(children)
    }

    async fn answer_child(
        &self,
        id: &str,
        question: &str,
        arguments: &Value,
    ) -> Result<(), String> {
        let child = self.child(id).await?;
        let code = self.shared.sessions.conversation_code(&child.id)?;
        if !self.speaks_for_user_to(&code).await? {
            return Err("the user does not let this session take decisions for that one; ask the user to answer there".into());
        }
        let (mut replies, _) = self.subscribe(&child.id, 0, false).await?;
        let asked = replies
            .questions()
            .await?
            .into_iter()
            .find(|asked| asked["id"] == question)
            .ok_or("the child asks nothing of that id; it may have been answered")?;
        let result = adroit_mcp::chosen(&asked, arguments)?;
        tokio::time::timeout(
            Duration::from_secs(10),
            replies.answer(&asked["id"], result),
        )
        .await
        .map_err(|_| "the child's host did not take the answer in time")?
    }

    async fn continue_child(&self, id: &str) -> Result<adroit_protocol::delegation::Party, String> {
        let child = self.child(id).await?;
        let request = SessionsRequest::Resume {
            id: child.id,
            config_options: Vec::new(),
        };
        match ask_sessions(&self.shared, request).await? {
            SessionsReply::Started { session } => self.shared.sessions.party(&session.id),
            SessionsReply::SignInRequired { reason } => Err(reason),
            _ => Err("the server answered something other than the session continued".into()),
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
        let code = self.shared.sessions.conversation_code(id)?;
        // As a request it would arrive marked as one not to take up.
        if self.answers_to(&code).await? {
            let mut receipt = self
                .post(id, text, adroit_protocol::delegation::Kind::Message)
                .await?;
            receipt.note = Some("Queued for your parent session, which decides what to do with it. The user has nothing to allow.".into());
            return Ok(receipt);
        }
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
        let body = body.to_string();
        let quoting = {
            let (store, code, body) = (store.clone(), proposer.code.clone(), body.clone());
            tokio::task::spawn_blocking(move || store.quotes_direct_prompt(&code, &body))
                .await
                .map_err(|error| error.to_string())?
                .map_err(|error| error.to_string())?
        };
        if !quoting {
            for recipient in &recipients {
                if self.answers_to(&recipient.code).await?
                    || self.speaks_for_user_to(&recipient.code).await?
                {
                    return Err(format!(
                        "nothing was proposed: words between parent and child need no review by the user. Use `send` for {}, and propose only to the others",
                        recipient.code
                    ));
                }
            }
        }
        // Waking recipients is only worth it for words that can go at once.
        let mut available = Vec::new();
        if quoting {
            let mut checking = tokio::task::JoinSet::new();
            for recipient in &recipients {
                let (shared, id) = (self.shared.clone(), recipient.session.clone());
                checking.spawn(async move { relay_receiver(&shared, &id).await });
            }
            while let Some(result) = checking.join_next().await {
                if let Ok(Ok(party)) = result {
                    available.push(party);
                }
            }
        }
        let id = unique();
        let at = now_ms();
        let proposal = tokio::task::spawn_blocking(move || {
            store.propose_or_send_relay(&id, &proposer, &recipients, &body, at, &available)
        })
        .await
        .map_err(|error| error.to_string())?
        .map_err(|error| error.to_string())?;
        let (sent, note) = match proposal.decision {
            adroit_protocol::relay::Decision::Approved { sent, missed, .. } => {
                let note = if missed.is_empty() {
                    "Sent as the user's words: they repeat a prompt the user typed into this conversation.".to_string()
                } else {
                    format!(
                        "Sent as the user's words: they repeat a prompt the user typed into this conversation. These could not receive them now: {}.",
                        missed
                            .iter()
                            .map(|party| party.code.as_str())
                            .collect::<Vec<_>>()
                            .join(", ")
                    )
                };
                (sent, note)
            }
            _ => (Vec::new(), "Waiting for the user's window review; nothing has been sent. Only the whole text of a prompt the user typed into this conversation is sent without review. The user may exclude recipients, approve these exact words once, decline, or leave them for later.".into()),
        };
        Ok(adroit_protocol::relay::Proposed {
            proposed: proposal.id,
            to: proposal.recipients,
            sent,
            note,
        })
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

    async fn logged_lately(&self, ids: &[&str], count: u32) -> HashMap<String, Vec<Value>> {
        let mut asking = tokio::task::JoinSet::new();
        for id in ids {
            let id = id.to_string();
            let Some(socket) = socket_for(&self.shared.sessions.dir, &format!("session/{id}"))
            else {
                continue;
            };
            asking.spawn(async move {
                let logged = Replies::connect(&socket).await?.lately(count).await?;
                Ok::<_, String>((id, logged))
            });
        }
        let mut lately = HashMap::new();
        let _ = tokio::time::timeout(TELLING_LATELY, async {
            while let Some(told) = asking.join_next().await {
                if let Ok(Ok((id, logged))) = told {
                    lately.insert(id, logged);
                }
            }
        })
        .await;
        lately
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

    async fn progress(
        &self,
        title: &str,
        file: &str,
        total: Option<u64>,
    ) -> Result<adroit_protocol::session::host::Shown, String> {
        let (replies, _) =
            tokio::time::timeout(Duration::from_secs(5), self.subscribe(&self.own, 0, false))
                .await
                .map_err(|_| "the session host did not answer in time".to_string())??;
        if !replies.progress {
            return Err("this session's host is older than progress rows and cannot show one until it is restarted; go on without it".into());
        }
        self.shared
            .sessions
            .show_progress(&self.own, title, file, total)
            .await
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

    async fn move_to(&self, id: &str, to: MoveSession<'_>) -> Result<Moving, String> {
        if id != self.own {
            return Err("a session can only move itself".into());
        }
        let sessions = &self.shared.sessions;
        let to = Destination {
            cwd: to.cwd.into(),
            worktree: to.worktree.map(str::to_string),
            from: to.base.map(|revision| Fetched::Revision {
                revision: revision.into(),
            }),
        };
        let folder = sessions.preview_move(id, &to).await?;
        let asks = !sessions.in_scratch(id);
        if asks {
            let (replies, _) =
                tokio::time::timeout(Duration::from_secs(5), self.subscribe(id, 0, false))
                    .await
                    .map_err(|_| "the session host did not answer in time".to_string())??;
            if !replies.asks {
                return Err("the user has to allow this move, and this session's host is too old to ask them; ask them to move it in Adroit".into());
            }
        }
        let left = sessions.plan_move(id, to, asks).await?;
        Ok(Moving { folder, asks, left })
    }

    async fn sleep(&self, id: &str) -> Result<(), String> {
        if id != self.own {
            return Err("a session can only put itself to sleep".into());
        }
        self.shared.sessions.sleep_after_turn(id).await
    }

    async fn await_user(&self, id: &str, needed: bool) -> Result<(), String> {
        if id != self.own {
            return Err("a session can only say that it waits itself".into());
        }
        self.shared.sessions.await_user_after_turn(id, needed).await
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
    crate::launch::directory(path).await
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
    notices: bool,
    progress: bool,
    asks: bool,
}

impl Replies {
    async fn connect(socket: &Path) -> Result<Self, String> {
        let stream = UnixStream::connect(socket)
            .await
            .map_err(|e| e.to_string())?;
        let (read, write) = stream.into_split();
        Ok(Self {
            write,
            read: BufReader::new(read).lines(),
            correspondence: false,
            requests: false,
            relays: false,
            notices: false,
            progress: false,
            asks: false,
        })
    }

    /// The last `count` or so ACP messages logged. Not read by subscribing,
    /// which a host takes for input and stays awake for.
    async fn lately(&mut self, count: u32) -> Result<Vec<Value>, String> {
        self.send(&SessionRequest::Earlier {
            before: u64::MAX,
            most: count,
        })
        .await?;
        loop {
            if let SessionReply::Earlier { entries, .. } = self.next().await? {
                return Ok(entries.into_iter().map(|entry| entry.acp).collect());
            }
        }
    }

    /// The open requests of the agent, which a host tells whoever subscribes
    /// before it says the log is caught up.
    async fn questions(&mut self) -> Result<Vec<Value>, String> {
        let mut open = Vec::new();
        loop {
            match self.next().await? {
                SessionReply::Entry(entry)
                    if entry.acp.get("method").is_some() && entry.acp.get("id").is_some() =>
                {
                    open.push(entry.acp);
                }
                SessionReply::CaughtUp { .. } => return Ok(open),
                _ => {}
            }
        }
    }

    /// Sends `result` as the answer to the agent's request `question`, and
    /// waits until the host took it.
    async fn answer(&mut self, question: &Value, result: Value) -> Result<(), String> {
        self.send(&SessionRequest::Acp {
            acp: serde_json::json!({"jsonrpc":"2.0","id":question,"result":result}),
        })
        .await?;
        loop {
            match self.next().await? {
                SessionReply::Entry(entry)
                    if entry.acp.get("method").is_none() && entry.acp["id"] == *question =>
                {
                    return Ok(());
                }
                SessionReply::AlreadyAnswered { id } if id == *question => {
                    return Err("it was answered already".into());
                }
                _ => {}
            }
        }
    }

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
