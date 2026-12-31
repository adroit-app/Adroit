//! The sessions a machine keeps, and starting one.
//!
//! Each session is a few files in the sessions folder, named by its id:
//! `<id>.json` records it, `<id>.sock` is where its host listens, `<id>.jsonl`
//! is its log and `<id>.err` what its host wrote to standard error. A session
//! runs while its host listens; the host is started in a process group of
//! its own, so it outlives the server that started it.

use std::collections::{BTreeMap, BTreeSet};
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use adroit_protocol::session::{SessionReply, SessionRequest};
use adroit_protocol::sessions::{
    Fetched, KeptSession, Session, SessionActivity, SessionState, SessionsReply, SessionsRequest,
};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::process::Command;

use adroit_chat::Agent;
use adroit_files::normalize;
use adroit_processes::Stop;

use crate::refusal::Refusal;
use crate::worktrees::Worktrees;

mod archive;
mod native;
mod processes;
mod profiles;
pub use profiles::*;
mod moving;
mod relocating;
pub use relocating::*;
mod sleeping;
use native::Held;
pub use native::{NativeHandoff, run_native_tui};

/// How long a starting host has to listen before the start is given up.
const START: Duration = Duration::from_secs(10);

/// How long a released session's host has to name its agent's session and
/// stop.
const RELEASE: Duration = Duration::from_secs(10);

/// How often what a stopping session's agent runs is read again.
const LOOK_AGAIN: Duration = Duration::from_millis(100);

/// Every file of a session, `<id>.<suffix>`, beside its images folder.
const FILES: &[&str] = &[
    "json",
    "sock",
    "jsonl",
    "host.json",
    "opening.json",
    "checkpoint.json",
    "sleeping.json",
    "waking.json",
    "lease",
    "name.json",
    "name.lock",
    "seen.json",
    "native-terminal.json",
    "move.json",
    "err",
];

/// The suffix of a session's images folder, `<id>.blobs`.
const BLOBS: &str = "blobs";

/// How long a host has to tell whether its agent waits.
const STATUS: Duration = Duration::from_secs(1);

/// How long an agent has to list the sessions it kept, which may mean
/// reading through many of them.
const LIST: Duration = Duration::from_secs(30);

#[derive(Clone)]
pub struct Sessions {
    /// Reads the catalog for new operations; retained launches own their settings.
    pub profile_source: Option<Arc<dyn crate::profiles::Source>>,
    pub default_profile: Option<String>,
    /// The machine's correspondence store, when this manager belongs to a server.
    pub correspondence: Option<PathBuf>,
    /// The current presentation groups, independent of repository identities.
    pub grouping: Option<Arc<dyn adroit_files::scratch::Source>>,
    /// The folder each session's files live in.
    pub dir: PathBuf,
    /// The program that runs one session host, and the arguments before its
    /// own: `adroit session-host`.
    pub host: Vec<String>,
    /// The agents sessions can be started with, by name.
    pub agents: BTreeMap<String, Agent>,
    /// The most bytes one message of a session may hold.
    pub max_entry: u64,
    /// Where a session asked to start in a new worktree has it made.
    pub worktrees: Arc<dyn Worktrees>,
    /// The environment these sessions are in, when a server keeps one.
    pub surroundings: Option<Arc<dyn crate::surroundings::Surroundings>>,
    pub asked: processes::Asked,
    pub archive: archive::Archive,
    pub plans: Arc<Plans>,
}

#[derive(Clone, Copy, Default)]
struct Initial<'a> {
    profile_revision: Option<&'a str>,
    values: &'a [serde_json::Value],
    cwd: Option<&'a str>,
    model: Option<&'a str>,
    model_needed: bool,
    meta: Option<&'a serde_json::Value>,
}

/// Native startup choices owned by the ACP provider.
#[derive(Default)]
pub struct Startup<'a> {
    pub model: Option<&'a str>,
    /// Refuse to start without a model where the agent offers several.
    pub model_needed: bool,
    pub meta: Option<&'a serde_json::Value>,
}

/// A session as `<id>.json` records it.
#[derive(Clone, Serialize, Deserialize)]
struct Record {
    id: String,
    cwd: String,
    /// Where its checkpoint was taken, when it was moved here since.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    checkpoint_cwd: Option<String>,
    agent: String,
    /// Unset when what is kept is not an agent as adroit-chat describes one.
    #[serde(
        default,
        deserialize_with = "agent_or_none",
        skip_serializing_if = "Option::is_none"
    )]
    launch: Option<Agent>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    startup_meta: Option<serde_json::Value>,
    started: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    host_started: Option<u64>,
    /// The program its host runs from.
    #[serde(default)]
    host: String,
    /// Whether it was released to be continued elsewhere.
    #[serde(default)]
    released: bool,
    /// Its host's process, which leads the process group its agent runs in.
    #[serde(default)]
    pid: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pid_identity: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    host_instance: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    max_entry: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    start_timeout_ms: Option<u64>,
    #[serde(default)]
    launch_barrier: bool,
    /// The private Link key of this launch, never included in session lists.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mcp_secret: Option<String>,
    // Older hosts cannot retain their own stop reason.
    #[serde(default)]
    stopped: bool,
    /// When it was closed, in milliseconds since the Unix epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    closed: Option<u64>,
}

/// The checkpoint a waking host restores.
struct Restored<'a> {
    file: &'a Path,
    /// What tells the new launch from the one that slept.
    instance: &'a str,
    /// The folder it was taken in, when not the one the host runs in.
    cwd: Option<&'a str>,
}

#[derive(Default)]
struct HostStatus {
    answered: bool,
    waiting: bool,
    activity: Option<SessionActivity>,
}

impl Sessions {
    /// Freeze the profile catalog for a complete discovery-and-launch operation.
    pub fn configured(&self) -> Result<Self, String> {
        let Some(source) = &self.profile_source else {
            return Ok(self.clone());
        };
        let catalog = source.read()?;
        if catalog
            .default_profile
            .as_ref()
            .is_some_and(|id| !catalog.agents.contains_key(id))
        {
            return Err("the default profile is not configured".into());
        }
        let mut frozen = self.clone();
        frozen.agents = catalog.agents;
        frozen.default_profile = catalog.default_profile;
        frozen.profile_source = None;
        Ok(frozen)
    }

    /// The profile a session starts with when neither its profile nor its
    /// agent is chosen: the settings' default, else `claude`, else the first.
    pub fn default_agent(&self) -> Option<&str> {
        self.default_profile.as_deref().or_else(|| {
            self.agents
                .get_key_value("claude")
                .or_else(|| self.agents.first_key_value())
                .map(|(id, _)| id.as_str())
        })
    }

    fn groups(&self) -> Option<adroit_files::scratch::Scratch> {
        // A broken setting must not hide conversations the machine already keeps.
        self.grouping.as_ref()?.read().ok()
    }

    /// Resolves a stable conversation code, or keeps a full session id.
    pub fn resolve(&self, id: &str) -> Result<String, String> {
        crate::codes::resolve(&self.dir, id)
            .map(|found| found.unwrap_or_else(|| id.to_string()))
            .map_err(|error| error.to_string())
    }

    /// The retained conversation identity, even after its launch cache is swept.
    pub fn conversation_code(&self, id: &str) -> Result<String, String> {
        let id = self.resolve(id)?;
        crate::codes::lookup(&self.dir, &id)
            .map_err(|error| error.to_string())?
            .ok_or_else(|| "no retained conversation has this id or code".into())
    }

    /// A public identity snapshot; credentials never leave the manager.
    pub fn party(&self, id: &str) -> Result<adroit_protocol::delegation::Party, String> {
        retained_party(&self.dir, id)
    }

    /// The session that owns this authenticated Link key, while its launch
    /// is alive. Old records without a credential cannot identify callers.
    pub fn caller(&self, client: &adroit_link::Fingerprint) -> Option<String> {
        for entry in std::fs::read_dir(&self.dir).ok()?.flatten() {
            let path = entry.path();
            if path.extension().is_none_or(|extension| extension != "json") {
                continue;
            }
            let Some(record) = std::fs::read(path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<Record>(&bytes).ok())
            else {
                continue;
            };
            if record.released || record.stopped || sleeping::kept(&self.dir, &record).is_some() {
                continue;
            }
            if !listens(&self.socket(&record.id)) {
                continue;
            }
            if record
                .mcp_secret
                .as_deref()
                .and_then(mcp_identity)
                .is_some_and(|identity| identity.fingerprint() == *client)
            {
                return Some(record.id);
            }
        }
        None
    }

    pub async fn answer(&self, request: SessionsRequest) -> SessionsReply {
        match request {
            SessionsRequest::Native { .. }
            | SessionsRequest::NativeStatus { .. }
            | SessionsRequest::ReturnNative { .. } => SessionsReply::Refused {
                reason: "native terminals must be opened through the machine server".into(),
            },
            SessionsRequest::Launch(_) | SessionsRequest::Changes { .. } => {
                SessionsReply::Refused {
                    reason: "the machine server answers this".into(),
                }
            }
            // A watch is answered first with the list; serve sends the rest.
            SessionsRequest::List => self.listing(None).await,
            SessionsRequest::Watch { viewer } => self.listing(viewer.as_deref()).await,
            SessionsRequest::Seen {
                id,
                viewer,
                through,
            } => match self.seen(&id, &viewer, through).await {
                Ok(()) => SessionsReply::Seen { id },
                Err(reason) => SessionsReply::Refused { reason },
            },
            SessionsRequest::Start {
                profile_revision,
                options_cwd,
                config_options,
                cwd,
                agent,
                resume,
                worktree,
                from,
            } => {
                if resume.is_some() && self.profile_source.is_some() && profile_revision.is_none() {
                    return SessionsReply::Refused {
                        reason: "select the kept conversation again to read its profile context"
                            .into(),
                    };
                }
                if from.is_some() && worktree.is_none() {
                    return SessionsReply::Refused {
                        reason: "a base revision needs a new worktree".into(),
                    };
                }
                let initial = Initial {
                    profile_revision: profile_revision.as_deref(),
                    model: None,
                    model_needed: false,
                    values: &config_options,
                    cwd: options_cwd.as_deref(),
                    meta: None,
                };
                let started = match worktree {
                    Some(name) => {
                        let from = from.as_ref();
                        self.start_in_worktree_selected(
                            &cwd,
                            &name,
                            from,
                            &agent,
                            resume.as_deref(),
                            initial,
                        )
                        .await
                    }
                    None => {
                        self.start_named(&cwd, &agent, resume.as_deref(), None, None, initial)
                            .await
                    }
                };
                match started {
                    Ok(session) => SessionsReply::Started { session },
                    Err(refusal) => refusal.into(),
                }
            }
            SessionsRequest::Resume { id, config_options } => {
                match self.resume(&id, &config_options).await {
                    Ok(session) => SessionsReply::Started { session },
                    Err(refusal) => refusal.into(),
                }
            }
            SessionsRequest::Agents => match self.configured() {
                Ok(configured) => SessionsReply::Agents {
                    agents: configured.agents.keys().cloned().collect(),
                    labels: configured
                        .agents
                        .iter()
                        .map(|(id, agent)| (id.clone(), agent.label()))
                        .collect(),
                    default: configured.default_agent().map(str::to_owned),
                },
                Err(reason) => SessionsReply::Refused { reason },
            },
            SessionsRequest::Options {
                profile_revision,
                agent,
                cwd,
                resume,
                worktree,
                from,
            } => {
                if resume.is_some() && self.profile_source.is_some() && profile_revision.is_none() {
                    return SessionsReply::Refused {
                        reason: "select the kept conversation again to read its profile context"
                            .into(),
                    };
                }
                match self
                    .options_in(
                        &agent,
                        &cwd,
                        (resume.as_deref(), profile_revision.as_deref()),
                        worktree.as_deref(),
                        from.as_ref(),
                        None,
                    )
                    .await
                {
                    Ok((cwd, options)) => SessionsReply::Options { cwd, options },
                    Err(reason) => SessionsReply::Refused { reason },
                }
            }
            SessionsRequest::Kept { agent, cwd } => match self.kept(&agent, &cwd).await {
                Ok(sessions) => SessionsReply::Kept { sessions },
                Err(reason) => SessionsReply::Refused { reason },
            },
            SessionsRequest::Rename { id, title } => match self.rename(&id, &title, false).await {
                Ok(session) => SessionsReply::Renamed { session },
                Err(reason) => SessionsReply::Refused { reason },
            },
            SessionsRequest::Forget { id, more } => match self.forget_ended(&id, &more).await {
                Ok((id, earlier)) => SessionsReply::Forgotten { id, earlier },
                Err(reason) => SessionsReply::Refused { reason },
            },
            SessionsRequest::HideFolder { path } => {
                match crate::folders::hide(&self.dir, &path, now()) {
                    Ok(()) => SessionsReply::FolderHidden { path },
                    Err(error) => SessionsReply::Refused {
                        reason: format!("the folder could not be taken out of the tree: {error}"),
                    },
                }
            }
            SessionsRequest::AddFolder { path } => match self.add_folder(&path) {
                Ok(path) => SessionsReply::FolderAdded { path },
                Err(reason) => SessionsReply::Refused { reason },
            },
            SessionsRequest::DeleteWorktree { path } => match self.delete_worktree(&path).await {
                Ok(()) => SessionsReply::WorktreeDeleted { path },
                Err(reason) => SessionsReply::Refused { reason },
            },
            SessionsRequest::Sleep { id } => match self.sleep(&id).await {
                Ok(()) => SessionsReply::Slept { id },
                Err(reason) => SessionsReply::Refused { reason },
            },
            SessionsRequest::Move {
                id,
                cwd,
                worktree,
                from,
            } => {
                let to = Destination {
                    cwd,
                    worktree,
                    from,
                };
                match self.move_session(&id, &to).await {
                    Ok(session) => SessionsReply::Moved { session },
                    Err(reason) => SessionsReply::Refused { reason },
                }
            }
            SessionsRequest::Stop { id } => match self.close(&id).await {
                Ok(()) => SessionsReply::Stopped { id },
                Err(reason) => SessionsReply::Refused { reason },
            },
            SessionsRequest::Processes { id } => self
                .processes(&id)
                .await
                .unwrap_or_else(|reason| SessionsReply::Refused { reason }),
            SessionsRequest::ProcessDetails { id, pid, started } => self
                .process_details(&id, pid, started)
                .await
                .unwrap_or_else(|reason| SessionsReply::Refused { reason }),
            SessionsRequest::StopProcess {
                id,
                pid,
                started,
                force,
                with_children,
            } => self
                .stop_process(
                    &id,
                    pid,
                    started,
                    Stop {
                        force,
                        with_children,
                    },
                )
                .await
                .unwrap_or_else(|reason| SessionsReply::Refused { reason }),
            SessionsRequest::Release { id } => match self.release(&id).await {
                Ok(reply) => reply,
                Err(reason) => SessionsReply::Refused { reason },
            },
        }
    }

    async fn listing(&self, viewer: Option<&str>) -> SessionsReply {
        match self.list_for(viewer).await {
            Ok(sessions) => SessionsReply::Sessions {
                sessions,
                // Folders that do not read must not hide the sessions.
                folders: crate::folders::list(&self.dir).unwrap_or_default(),
            },
            Err(error) => SessionsReply::Refused {
                reason: format!("the sessions could not be read: {error}"),
            },
        }
    }

    async fn seen(&self, id: &str, viewer: &str, through: u64) -> Result<(), String> {
        crate::views::validate(viewer).map_err(|error| error.to_string())?;
        let id = self.resolve(id)?;
        let listed = self.list().await.map_err(|error| error.to_string())?;
        let session = listed
            .iter()
            .find(|session| session.id == id)
            .ok_or_else(|| format!("there is no session {id}"))?;
        crate::views::mark(&self.dir, &id, viewer, through.min(session.completed))
            .map_err(|error| error.to_string())
    }

    /// Names a session as its agent, preserving a name the user gave it.
    pub async fn name_from_agent(&self, id: &str, title: &str) -> Result<Session, String> {
        self.rename(id, title, true).await
    }

    async fn rename(&self, id: &str, title: &str, by_agent: bool) -> Result<Session, String> {
        let resolved = self.resolve(id)?;
        let id = resolved.as_str();
        if crate::relay::socket_for(&self.dir, &format!("session/{id}")).is_none() {
            return Err("invalid session id".into());
        }
        let record: Record = std::fs::read(self.dir.join(format!("{id}.json")))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .filter(|record: &Record| record.id == id)
            .ok_or_else(|| format!("there is no session {id}"))?;
        if by_agent {
            crate::labels::rename_by_agent(&self.dir, id, title)?;
        } else {
            crate::labels::rename(&self.dir, id, title)?;
        }
        let code = crate::codes::lookup(&self.dir, id).map_err(|error| error.to_string())?;
        Ok(session(
            record,
            status(&self.socket(id)).await,
            &self.dir,
            code,
            self.groups().as_ref(),
        ))
    }

    /// Every session recorded, in the order they started.
    pub async fn list(&self) -> io::Result<Vec<Session>> {
        self.list_for(None).await
    }

    async fn list_for(&self, viewer: Option<&str>) -> io::Result<Vec<Session>> {
        if let Some(viewer) = viewer {
            crate::views::validate(viewer)?;
        }
        let grouping = self.groups();
        let mut known = self.archive.known(&self.dir, grouping.as_ref())?;
        let statuses = statuses_but(&self.dir, &known.sessions).await?;
        let mut codes = crate::codes::by_session(&self.dir)?;
        let mut sessions: Vec<Session> = statuses
            .into_iter()
            .map(|(record, status)| {
                let code = codes.remove(&record.id);
                let mut session = session(record, status, &self.dir, code, grouping.as_ref());
                // What windows read is remembered for a while only, and a closed
                // session is kept past that.
                if let Some(viewer) = viewer.filter(|_| session.closed.is_none()) {
                    session.unread =
                        session.completed > crate::views::read(&self.dir, &session.id, viewer)?;
                }
                Ok(session)
            })
            .collect::<io::Result<Vec<_>>>()?;
        self.archive.keep(&known, &sessions);
        sessions.extend(
            std::mem::take(&mut known.sessions)
                .into_values()
                .map(|mut session| {
                    session.code = codes.remove(&session.id);
                    session
                }),
        );
        sessions.sort_by(|a, b| (a.started, &a.id).cmp(&(b.started, &b.id)));
        Ok(sessions)
    }

    /// The programs the running sessions' hosts run from.
    pub async fn running_hosts(&self) -> io::Result<BTreeSet<PathBuf>> {
        Ok(self
            .statuses()
            .await?
            .into_iter()
            .filter(|(_, status)| status.is_some())
            .map(|(record, _)| PathBuf::from(record.host))
            .collect())
    }

    /// Every session recorded, with what its host tells of itself.
    async fn statuses(&self) -> io::Result<Vec<(Record, Option<HostStatus>)>> {
        statuses(&self.dir).await
    }

    /// Starts a session of `agent` in `cwd`, and answers once its host
    /// listens; with why, in words for the user, when it does not.
    pub async fn start(
        &self,
        cwd: &str,
        agent: &str,
        resume: Option<&str>,
    ) -> Result<Session, String> {
        self.start_with_options(cwd, agent, resume, &[]).await
    }

    /// Discover an explicit model in the actual folder after creating its worktree.
    pub async fn start_with_model(
        &self,
        cwd: &str,
        agent: &str,
        worktree: Option<&str>,
        from: Option<&Fetched>,
        model: &str,
    ) -> Result<Session, String> {
        self.start_selected(
            cwd,
            agent,
            worktree,
            from,
            Startup {
                model: Some(model),
                model_needed: false,
                meta: None,
            },
        )
        .await
    }

    /// Keep model discovery and native setup in the same opaque launch context.
    pub async fn start_selected(
        &self,
        cwd: &str,
        agent: &str,
        worktree: Option<&str>,
        from: Option<&Fetched>,
        startup: Startup<'_>,
    ) -> Result<Session, String> {
        let initial = Initial {
            profile_revision: None,
            values: &[],
            cwd: None,
            model: startup.model,
            model_needed: startup.model_needed,
            meta: startup.meta,
        };
        match worktree {
            Some(name) => self
                .start_in_worktree_selected(cwd, name, from, agent, None, initial)
                .await
                .map_err(String::from),
            None if from.is_some() => Err("a base revision needs a new worktree".into()),
            None => self
                .start_named(cwd, agent, None, None, None, initial)
                .await
                .map_err(String::from),
        }
    }

    /// Apply the selected opaque ACP values before the session accepts a prompt.
    pub async fn start_with_options(
        &self,
        cwd: &str,
        agent: &str,
        resume: Option<&str>,
        options: &[serde_json::Value],
    ) -> Result<Session, String> {
        self.start_named(
            cwd,
            agent,
            resume,
            None,
            None,
            Initial {
                model: None,
                model_needed: false,
                profile_revision: None,
                values: options,
                cwd: None,
                meta: None,
            },
        )
        .await
        .map_err(String::from)
    }

    async fn resume(&self, id: &str, values: &[serde_json::Value]) -> Result<Session, Refusal> {
        let resolved = self.resolve(id)?;
        let id = resolved.as_str();
        if crate::relay::socket_for(&self.dir, &format!("session/{id}")).is_none() {
            return Err("invalid session id".into());
        }
        let record: Record = std::fs::read(self.dir.join(format!("{id}.json")))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .filter(|record: &Record| record.id == id)
            .ok_or_else(|| format!("there is no session {id}"))?;
        if sleeping::retained(&self.dir, &record).is_some() {
            // A sleeping agent wakes as it was; it takes no starting values.
            if !values.is_empty() {
                return Err("a sleeping session wakes with the settings it had".into());
            }
            return self.wake_or_refuse(id).await;
        }
        let metadata = std::fs::read(self.dir.join(format!("{id}.host.json")))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
        let resume = match metadata
            .as_ref()
            .and_then(|metadata| metadata["hello"]["session"].as_str())
        {
            Some(resume) => resume.to_string(),
            None => agent_session(&self.socket(id))
                .await
                .map_err(|error| format!("the session cannot be continued: {error}"))?,
        };
        self.start_named(
            &record.cwd,
            &record.agent,
            Some(&resume),
            Some(id),
            record.launch.as_ref(),
            Initial {
                meta: record.startup_meta.as_ref(),
                values,
                ..Default::default()
            },
        )
        .await
    }

    async fn start_named(
        &self,
        cwd: &str,
        agent: &str,
        resume: Option<&str>,
        name_source: Option<&str>,
        launch: Option<&Agent>,
        options: Initial<'_>,
    ) -> Result<Session, Refusal> {
        // Held from before what it starts from is read, so a move out of this
        // folder never takes that away from under it.
        let moves = self.moves_lock(false).await?;
        if let Some(meta) = options.meta {
            crate::startup::metadata_bytes(meta)?;
        }
        if !options.values.is_empty() && options.cwd.is_some_and(|expected| expected != cwd) {
            return Err(
                "the startup options were read for another folder; refresh them before starting"
                    .into(),
            );
        }
        let configured;
        let current = if launch.is_some() {
            self
        } else {
            configured = self.configured()?;
            &configured
        };
        let found = match launch {
            Some(saved) => {
                directory(cwd)?;
                saved
            }
            None => current.agent_in(agent, cwd)?,
        };
        crate::profiles::check(agent, found, options.profile_revision)?;
        let bound_profile = launch.is_some() || options.profile_revision.is_some();
        let selected;
        let values = if let Some(model) = options.model {
            let snapshot = current
                .options_with_meta(agent, cwd, resume, options.meta)
                .await
                .map_err(|_| "native startup options are unavailable")?
                .ok_or("the profile does not list native models")?;
            selected = vec![crate::startup::model(&snapshot, model)?];
            selected.as_slice()
        } else {
            // Choices that cannot be read refuse nothing: naming a model would
            // fail on them too, and the start itself says what is wrong.
            if options.model_needed
                && let Ok(Some(snapshot)) = current
                    .options_with_meta(agent, cwd, resume, options.meta)
                    .await
                && let Some(refused) = crate::startup::unchosen(agent, &snapshot)
            {
                return Err(refused.into());
            }
            options.values
        };
        let _claimed = match resume {
            Some(resume) => self.claim(found, resume).await?,
            None => None,
        };
        let _resuming = match resume {
            Some(resume) => {
                let guard = self
                    .resume_lock(agent, resume)
                    .map_err(|error| error.to_string())?;
                native::before_resume(&self.dir, agent, resume)
                    .map_err(|error| error.to_string())?;
                if let Some(session) = self
                    .running_resume(agent, resume)
                    .await
                    .map_err(|error| error.to_string())?
                {
                    let kept: Record = serde_json::from_slice(
                        &std::fs::read(self.dir.join(format!("{}.json", session.id)))
                            .map_err(|_| "the live launch context cannot be read")?,
                    )
                    .map_err(|_| "the live launch context cannot be read")?;
                    crate::profiles::check_saved(found, kept.launch.as_ref(), bound_profile)?;
                    if !values.is_empty() {
                        return Err("the conversation is already running; change its options in the open session".into());
                    }
                    if options
                        .meta
                        .is_some_and(|meta| kept.startup_meta.as_ref() != Some(meta))
                    {
                        return Err(
                            "the running conversation has a different launch context".into()
                        );
                    }
                    return Ok(session);
                }
                for entry in std::fs::read_dir(&self.dir).map_err(|e| e.to_string())? {
                    let path = entry.map_err(|e| e.to_string())?.path();
                    if path.extension().is_none_or(|ext| ext != "json") {
                        continue;
                    }
                    let Some(record) = std::fs::read(path)
                        .ok()
                        .and_then(|bytes| serde_json::from_slice::<Record>(&bytes).ok())
                    else {
                        continue;
                    };
                    if record.agent == agent
                        && sleeping::retained(&self.dir, &record)
                            .is_some_and(|marker| marker.session == resume)
                    {
                        crate::profiles::check_saved(found, record.launch.as_ref(), bound_profile)?;
                        if options
                            .meta
                            .is_some_and(|meta| record.startup_meta.as_ref() != Some(meta))
                        {
                            return Err(
                                "the sleeping conversation has a different launch context".into()
                            );
                        }
                        if !values.is_empty() {
                            return Err(
                                "the conversation is sleeping; open it before changing its options"
                                    .into(),
                            );
                        }
                        drop(guard);
                        // Waking takes the session's own lock, which a move takes before
                        // this one; held on, the two would wait for each other.
                        drop(moves);
                        return self.wake_or_refuse(&record.id).await;
                    }
                }
                native::before_launch(&self.dir, agent, resume)
                    .map_err(|error| error.to_string())?;
                Some(guard)
            }
            None => None,
        };
        let mut record = Record {
            // Time-ordered, so ids sort as sessions started.
            id: uuid::Uuid::now_v7().simple().to_string(),
            cwd: cwd.to_string(),
            agent: agent.to_string(),
            launch: Some(found.clone()),
            startup_meta: options.meta.cloned(),
            started: now(),
            host_started: None,
            host: self.host.first().cloned().unwrap_or_default(),
            released: false,
            pid: None,
            pid_identity: None,
            host_instance: None,
            max_entry: None,
            checkpoint_cwd: None,
            start_timeout_ms: None,
            launch_barrier: false,
            mcp_secret: None,
            stopped: false,
            closed: None,
        };
        let mut continued_from = name_source.map(str::to_string);
        if let Some(source) = name_source {
            crate::labels::inherit(&self.dir, source, &record.id)
                .map_err(|error| error.to_string())?;
        } else if let Some(resume) = resume {
            let mut previous = None;
            for (source, _) in self.statuses().await.map_err(|error| error.to_string())? {
                if source.agent != agent {
                    continue;
                }
                let metadata = std::fs::read(self.dir.join(format!("{}.host.json", source.id)))
                    .ok()
                    .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
                if metadata
                    .as_ref()
                    .is_some_and(|metadata| metadata["hello"]["session"] == resume)
                    && previous
                        .as_ref()
                        .is_none_or(|(started, _, _)| source.started > *started)
                {
                    crate::profiles::check_saved(found, source.launch.as_ref(), bound_profile)?;
                    previous = Some((source.started, source.id, source.startup_meta));
                }
            }
            if let Some((_, source, meta)) = previous {
                if record.startup_meta.is_none() {
                    record.startup_meta = meta;
                }
                continued_from = Some(source.clone());
                crate::labels::inherit(&self.dir, &source, &record.id)
                    .map_err(|error| error.to_string())?;
            }
        }
        if let Some(source) = &continued_from {
            crate::codes::assign(&self.dir, source, None).map_err(|error| error.to_string())?;
        }
        let profile_identity = crate::profiles::namespace(agent, Some(found));
        crate::codes::assign_record(
            &self.dir,
            &record.id,
            continued_from.as_deref(),
            resume.map(|resume| (profile_identity.as_str(), resume)),
        )
        .map_err(|error| error.to_string())?;
        let result = self.launch(&mut record, found, resume, None, values).await;
        if let Err(reason) = result {
            let _ = crate::codes::failed(&self.dir, &record.id);
            self.forget(&record.id);
            return Err(reason);
        }
        let hosted = std::fs::read(self.dir.join(format!("{}.host.json", record.id)))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
            .and_then(|metadata| metadata["hello"]["session"].as_str().map(str::to_string));
        let Some(hosted) = hosted else {
            let _ = self.end(&record.id, false).await;
            return Err("the session did not save its agent identity".into());
        };
        if let Err(error) = crate::codes::assign_record(
            &self.dir,
            &record.id,
            None,
            Some((profile_identity.as_str(), &hosted)),
        ) {
            let _ = self.end(&record.id, false).await;
            return Err(format!("the session code could not be kept: {error}").into());
        }
        self.remember(&record, true);
        let status = status(&self.socket(&record.id)).await;
        let code =
            crate::codes::lookup(&self.dir, &record.id).map_err(|error| error.to_string())?;
        Ok(session(
            record,
            status,
            &self.dir,
            code,
            self.groups().as_ref(),
        ))
    }

    /// Starts a session in a new worktree of the repository holding `cwd`,
    /// named `name` and made on what `from` fetched when it is given; the
    /// worktree is taken back when the session does not start, unless anything
    /// was done in it meanwhile: the refusal then says where it is.
    pub async fn start_in_worktree(
        &self,
        cwd: &str,
        name: &str,
        from: Option<&Fetched>,
        agent: &str,
        resume: Option<&str>,
    ) -> Result<Session, String> {
        self.start_in_worktree_with_options(cwd, name, from, agent, resume, &[])
            .await
    }

    pub async fn start_in_worktree_with_options(
        &self,
        cwd: &str,
        name: &str,
        from: Option<&Fetched>,
        agent: &str,
        resume: Option<&str>,
        options: &[serde_json::Value],
    ) -> Result<Session, String> {
        self.start_in_worktree_selected(
            cwd,
            name,
            from,
            agent,
            resume,
            Initial {
                model: None,
                model_needed: false,
                profile_revision: None,
                values: options,
                cwd: None,
                meta: None,
            },
        )
        .await
        .map_err(String::from)
    }

    async fn start_in_worktree_selected(
        &self,
        cwd: &str,
        name: &str,
        from: Option<&Fetched>,
        agent: &str,
        resume: Option<&str>,
        options: Initial<'_>,
    ) -> Result<Session, Refusal> {
        if !Path::new(cwd).is_absolute() {
            return Err(format!("{cwd} is not an absolute path").into());
        }
        let worktree = self.worktrees.create(cwd, name, from).await?;
        let started = self
            .start_named(&worktree, agent, resume, None, None, options)
            .await;
        match started {
            Ok(session) if session.cwd == worktree => Ok(session),
            Ok(session) => {
                // The answer that it goes on has no place for this.
                match self.unmake(&session.id, &worktree, None).await {
                    Some(left) => Err(format!("it goes on in {}; {left}", session.cwd).into()),
                    None => Ok(session),
                }
            }
            Err(refusal) => {
                let left = self.unmake("", &worktree, None).await;
                Err(Refusal {
                    reason: relocating::with_note(refusal.reason, left),
                    ..refusal
                })
            }
        }
    }

    /// A host's command, with the variables of the environment it runs in.
    fn host_command(&self, program: &str) -> Result<Command, String> {
        let mut command = Command::new(program);
        if let Some(around) = &self.surroundings {
            command.envs(around.variables()?);
        }
        Ok(command)
    }

    /// Claims the record `resume` of `agent` across the machine's
    /// environments, or says which of the others has it open. Two
    /// environments whose profiles share a login see the same records.
    async fn claim(&self, agent: &Agent, resume: &str) -> Result<Option<Held>, String> {
        let Some(around) = &self.surroundings else {
            return Ok(None);
        };
        let kind = agent.kind.name();
        let claim = native::lock_file(&around.claims(), kind, resume)
            .map_err(|error| format!("the conversation could not be claimed: {error}"))?;
        let claim = Held::take(claim)
            .map_err(|error| format!("the conversation is already being continued: {error}"))?;
        for (name, other) in around.others() {
            if other
                .holds(kind, resume)
                .await
                .map_err(|error| error.to_string())?
            {
                return Err(format!(
                    "the conversation is open in the environment {name}; continue it there"
                ));
            }
        }
        Ok(Some(claim))
    }

    /// Whether a session here runs, sleeps on or has handed to a terminal
    /// the record `resume` of an agent of `kind`.
    async fn holds(&self, kind: &str, resume: &str) -> io::Result<bool> {
        if !self.dir.is_dir() {
            return Ok(false);
        }
        if native::owned(&self.dir, resume)? {
            return Ok(true);
        }
        for (record, _) in self.statuses().await? {
            if record
                .launch
                .as_ref()
                .is_some_and(|launch| launch.kind.name() != kind)
            {
                continue;
            }
            if let Some(marker) = sleeping::retained(&self.dir, &record) {
                if marker.session == resume {
                    return Ok(true);
                }
                continue;
            }
            if record.released || !listens(&self.socket(&record.id)) {
                continue;
            }
            let hosted = std::fs::read(self.dir.join(format!("{}.host.json", record.id)))
                .ok()
                .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
                .and_then(|metadata| metadata["hello"]["session"].as_str().map(str::to_string));
            let hosted = match hosted {
                Some(hosted) => hosted,
                None => agent_session(&self.socket(&record.id)).await?,
            };
            if hosted == resume {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Serializes attempts to continue the same agent record, including
    /// attempts from different windows and different working folders.
    fn resume_lock(&self, agent: &str, resume: &str) -> io::Result<Held> {
        let file = self.resume_lock_file(agent, resume)?;
        Held::take(file).map_err(|error| {
            io::Error::other(format!("the session is already being continued: {error}"))
        })
    }

    fn resume_lock_file(&self, agent: &str, resume: &str) -> io::Result<File> {
        native::lock_file(&self.dir, agent, resume)
    }

    /// An already running host is reused rather than opening the same
    /// agent record for writing a second time.
    async fn running_resume(&self, agent: &str, resume: &str) -> io::Result<Option<Session>> {
        for (record, status) in self.statuses().await? {
            if record.agent != agent || record.released || !listens(&self.socket(&record.id)) {
                continue;
            }
            let path = self.dir.join(format!("{}.host.json", record.id));
            let metadata = std::fs::read(path)
                .ok()
                .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
            let hosted = match metadata
                .as_ref()
                .and_then(|metadata| metadata["hello"]["session"].as_str())
            {
                Some(id) => id.to_string(),
                None => agent_session(&self.socket(&record.id)).await?,
            };
            if hosted == resume {
                let code = crate::codes::lookup(&self.dir, &record.id)?;
                return Ok(Some(session(
                    record,
                    status.or(Some(HostStatus::default())),
                    &self.dir,
                    code,
                    self.groups().as_ref(),
                )));
            }
        }
        Ok(None)
    }

    async fn launch(
        &self,
        record: &mut Record,
        agent: &Agent,
        resume: Option<&str>,
        checkpoint: Option<Restored<'_>>,
        options: &[serde_json::Value],
    ) -> Result<(), Refusal> {
        let file = |ext: &str| self.dir.join(format!("{}.{ext}", record.id));
        let failed = |e: io::Error| format!("the session could not be started: {e}");
        record.host_started = Some(now());
        record.launch_barrier = true;
        record.host = self.host.first().cloned().unwrap_or_default();
        record.pid = None;
        record.pid_identity = None;
        record.start_timeout_ms = (checkpoint.is_some() || !options.is_empty()).then_some(45_000);
        record.host_instance = Some(
            checkpoint
                .as_ref()
                .map(|checkpoint| checkpoint.instance.to_string())
                .unwrap_or_else(|| uuid::Uuid::now_v7().simple().to_string()),
        );
        let max_entry = *record.max_entry.get_or_insert(self.max_entry);
        let identity = adroit_link::Identity::generate();
        record.mcp_secret = Some(hex::encode(identity.secret()));
        write_record(&file("json"), record).map_err(failed)?;
        let err = File::create(file("err")).map_err(failed)?;
        let Some((program, args)) = self.host.split_first() else {
            return Err("no program to run a session host with".into());
        };
        let socket = file("sock");
        let mut command = self.host_command(program)?;
        command
            .args(args)
            .env("ADROIT_HOST_RECORD", file("json"))
            .env(
                "ADROIT_SESSION_SECRET",
                record.mcp_secret.as_deref().unwrap_or_default(),
            )
            .env(
                "ADROIT_HOST_INSTANCE",
                record.host_instance.as_deref().unwrap_or_default(),
            )
            .arg("--socket")
            .arg(&socket)
            .arg("--log")
            .arg(file("jsonl"))
            .arg("--cwd")
            .arg(&record.cwd)
            .arg("--max-entry")
            .arg(max_entry.to_string())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(err);
        if let Some(dir) = &self.correspondence {
            let code = crate::codes::lookup(&self.dir, &record.id)
                .map_err(failed)?
                .ok_or("the conversation has no correspondence code")?;
            command
                .env("ADROIT_CORRESPONDENCE_DIR", dir)
                .env("ADROIT_CONVERSATION_CODE", code);
        } else {
            command
                .env_remove("ADROIT_CORRESPONDENCE_DIR")
                .env_remove("ADROIT_CONVERSATION_CODE");
        }
        if let Some(resume) = resume {
            command.arg("--resume").arg(resume);
        }
        if let Some(checkpoint) = checkpoint {
            command.arg("--checkpoint").arg(checkpoint.file);
            if let Some(cwd) = checkpoint.cwd {
                command.arg("--checkpoint-cwd").arg(cwd);
            }
        }
        if !options.is_empty() {
            command
                .arg("--config-options")
                .arg(serde_json::to_string(options).map_err(|error| error.to_string())?);
        }
        let startup = startup_pipe(&mut command, agent, record.startup_meta.as_ref())?;
        #[cfg(unix)]
        command.process_group(0);
        let mut child = command.spawn().map_err(failed)?;
        record.pid = child.id();
        record.pid_identity = record
            .pid
            .and_then(|pid| crate::process::identity(pid).ok());
        let recorded = write_record(&file("json"), record);
        if let Err(e) = recorded {
            // A host its record does not name could be neither listed nor
            // released, so it does not run on.
            if let Some(pid) = record.pid {
                end_group(pid);
            }
            let _ = child.kill().await;
            return Err(failed(e).into());
        }
        // A host that ended before reading its startup says why below.
        if let Err(error) = write_startup(&mut child, startup).await
            && error.kind() != io::ErrorKind::BrokenPipe
        {
            if let Some(pid) = record.pid {
                end_group(pid);
            }
            let _ = child.kill().await;
            return Err(failed(error).into());
        }

        let deadline = tokio::time::Instant::now()
            + Duration::from_millis(record.start_timeout_ms.unwrap_or(START.as_millis() as u64));
        loop {
            if tokio::time::timeout_at(deadline, ready(&socket))
                .await
                .unwrap_or(false)
            {
                // Reaped when it ends, so it leaves no zombie behind while
                // this server runs.
                tokio::spawn(async move {
                    let _ = child.wait().await;
                });
                return Ok(());
            }
            if let Ok(Some(status)) = child.try_wait() {
                if let Some(pid) = record.pid {
                    end_group(pid);
                }
                let said = std::fs::read_to_string(file("err")).unwrap_or_default();
                let said = said.trim();
                return Err(Refusal {
                    sign_in: status.code()
                        == Some(adroit_protocol::session::host::SIGN_IN_REQUIRED.into()),
                    reason: if said.is_empty() {
                        format!("the session host ended at once ({status})")
                    } else {
                        format!("the session host ended at once: {said}")
                    },
                });
            }
            if tokio::time::Instant::now() >= deadline {
                // The whole group, as killing the host alone leaves the agent
                // it started running with no host to stop it.
                #[cfg(unix)]
                if let Some(pid) = child.id() {
                    unsafe { libc::killpg(pid as libc::pid_t, libc::SIGKILL) };
                }
                let _ = child.kill().await;
                return Err("the session host did not start in time".into());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// Stops the running session `id` so another client can continue it,
    /// and marks its record released; answers with the agent's own id of
    /// it, and why not, in words for the user, when it cannot.
    pub async fn release(&self, id: &str) -> Result<SessionsReply, String> {
        self.end(id, true).await
    }

    async fn end(&self, id: &str, released: bool) -> Result<SessionsReply, String> {
        let resolved = self.resolve(id)?;
        let id = resolved.as_str();
        let missing = || format!("there is no session {id}");
        // A session id is a UUID's hex; anything else could step outside the
        // sessions folder.
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            return Err(missing());
        }
        let _wake = self.wake_lock(id).await?;
        self.recover_wake(id).await?;
        let path = self.dir.join(format!("{id}.json"));
        let mut record: Record = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .ok_or_else(missing)?;
        if sleeping::kept(&self.dir, &record).is_some()
            || ((record.stopped || record.released) && gone(&self.socket(id)))
        {
            let native = self.give_up_sleep(&mut record, released).await?;
            return Ok(SessionsReply::Released {
                agent: record.agent,
                cwd: record.cwd,
                session: native,
            });
        }
        // Without its host's process group, nothing tells when every process
        // of the session has ended, and two agents must never write one
        // session at once.
        let Some(pid) = record.pid else {
            return Err("the session was started by an earlier version and cannot be released; stop it and continue it from its agent's record".into());
        };
        let socket = self.socket(id);
        let stopped = async {
            // What the agent started may outlive the host, an adapter's agent
            // among them; it belongs to the session that has just ended. A
            // shell an agent runs in a group of its own is found only under
            // the host, so it is looked for until the host has ended.
            let mut left = processes::left_running(pid, self.asked.of(id)).await;
            let session = {
                let stopping = stop(&socket);
                tokio::pin!(stopping);
                loop {
                    tokio::select! {
                        session = &mut stopping => break session?,
                        () = tokio::time::sleep(LOOK_AGAIN) => {
                            left = processes::left_running(pid, left).await;
                        }
                    }
                }
            };
            // Killed again each round: a process forking as the group is
            // killed can leave a child the kill did not reach.
            loop {
                end_group(pid);
                left = processes::end_left(pid, left).await;
                if !group_runs(pid) && left.is_empty() {
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
            Ok::<_, String>(session)
        };
        let session = tokio::time::timeout(RELEASE, stopped)
            .await
            .map_err(|_| "the session did not stop in time".to_string())??;
        record.released = released;
        record.stopped = true;
        record.closed.get_or_insert_with(now);
        record.mcp_secret = None;
        write_record(&path, &record)
            .map_err(|e| format!("the session stopped but could not be marked released: {e}"))?;
        for suffix in ["sleeping.json", "checkpoint.json", "waking.json"] {
            sleeping::remove(&self.dir, id, suffix).map_err(|e| e.to_string())?;
        }
        Ok(SessionsReply::Released {
            agent: record.agent,
            cwd: record.cwd,
            session,
        })
    }

    /// Puts the running session `id` to sleep, or says why it cannot, in
    /// words for the user.
    async fn sleep(&self, id: &str) -> Result<(), String> {
        let id = self.resolve(id)?;
        let missing = || format!("there is no session {id}");
        if !moving::plain(&id) {
            return Err(missing());
        }
        let _wake = self.wake_lock(&id).await?;
        self.recover_wake(&id).await?;
        let record = self.record(&id).ok_or_else(missing)?;
        if sleeping::kept(&self.dir, &record).is_some() {
            return Ok(());
        }
        if !listens(&self.socket(&id)) {
            return Err("it does not run".into());
        }
        if record.pid.is_none() {
            return Err("it was started by an earlier version and cannot sleep".into());
        }
        self.put_to_sleep(&record).await
    }

    /// Has the running session `id` sleep once the turn it is in is over, or
    /// says why it cannot, in words for its agent.
    pub async fn sleep_after_turn(&self, id: &str) -> Result<(), String> {
        let id = self.resolve(id)?;
        if !moving::plain(&id) {
            return Err(format!("there is no session {id}"));
        }
        tokio::time::timeout(RELEASE, moving::ask_to_sleep(&self.socket(&id), true))
            .await
            .map_err(|_| "the session did not answer in time".to_string())?
    }

    /// Has the running session `id` stand as waiting on the user once the turn
    /// it is in is over, as its agent says it will, or no longer when not `needed`.
    pub async fn await_user_after_turn(&self, id: &str, needed: bool) -> Result<(), String> {
        let id = self.resolve(id)?;
        if !moving::plain(&id) {
            return Err(format!("there is no session {id}"));
        }
        tokio::time::timeout(RELEASE, moving::await_user(&self.socket(&id), needed))
            .await
            .map_err(|_| "the session did not answer in time".to_string())?
    }

    /// Has the running session `id` show the progress a script appends to
    /// `file` as a row of its conversation.
    pub async fn show_progress(
        &self,
        id: &str,
        title: &str,
        file: &str,
        total: Option<u64>,
    ) -> Result<adroit_protocol::session::host::Shown, String> {
        let id = self.resolve(id)?;
        if !moving::plain(&id) {
            return Err(format!("there is no session {id}"));
        }
        let request = adroit_protocol::session::host::Request::Progress {
            title: title.into(),
            file: file.into(),
            total,
        };
        tokio::time::timeout(RELEASE, moving::show_progress(&self.socket(&id), &request))
            .await
            .map_err(|_| "the session did not answer in time".to_string())?
    }

    /// Closes the session `id`, whether its agent runs, sleeps or has ended.
    async fn close(&self, id: &str) -> Result<(), String> {
        let id = self.resolve(id)?;
        if !moving::plain(&id) {
            return Err(format!("there is no session {id}"));
        }
        if !self.close_ended(&id).await? {
            self.end(&id, false).await?;
        }
        Ok(())
    }

    /// Closes the session `id` if its agent ended without being told to, as
    /// one that failed or was interrupted; whether it was such a one.
    async fn close_ended(&self, id: &str) -> Result<bool, String> {
        let _wake = self.wake_lock(id).await?;
        self.recover_wake(id).await?;
        let mut record = self
            .record(id)
            .ok_or_else(|| format!("there is no session {id}"))?;
        if record.stopped
            || record.released
            || sleeping::retained(&self.dir, &record).is_some()
            || !gone(&self.socket(id))
            || host_may_run(&record)
        {
            return Ok(false);
        }
        self.forgettable(&record, None)?;
        self.remember(&record, false);
        record.stopped = true;
        record.closed.get_or_insert_with(now);
        record.mcp_secret = None;
        write_record(&self.dir.join(format!("{id}.json")), &record).map_err(|e| e.to_string())?;
        Ok(true)
    }

    fn record(&self, id: &str) -> Option<Record> {
        std::fs::read(self.dir.join(format!("{id}.json")))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
    }

    /// Stops the session `id` only if it still sleeps, so that one woken
    /// meanwhile runs on.
    async fn end_sleeping(&self, id: &str) -> Result<(), String> {
        let _wake = self.wake_lock(id).await?;
        self.recover_wake(id).await?;
        let mut record: Record = std::fs::read(self.dir.join(format!("{id}.json")))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .ok_or_else(|| format!("there is no session {id}"))?;
        if sleeping::kept(&self.dir, &record).is_none() {
            return Err(STILL_RUNS.into());
        }
        self.give_up_sleep(&mut record, false).await?;
        Ok(())
    }

    /// Marks `record`, whose host has ended, stopped and takes away what
    /// would wake it; answers with the agent's own id of its session. The
    /// caller holds its wake lock.
    async fn give_up_sleep(&self, record: &mut Record, released: bool) -> Result<String, String> {
        sleeping::wait_ended(&self.dir, record).await?;
        let native = sleeping::native(&self.dir, &record.id)
            .ok_or_else(|| "the session has no saved agent identity".to_string())?;
        record.stopped = true;
        record.released = released;
        record.closed.get_or_insert_with(now);
        record.mcp_secret = None;
        write_record(&self.dir.join(format!("{}.json", record.id)), record)
            .map_err(|e| e.to_string())?;
        for suffix in ["sleeping.json", "checkpoint.json"] {
            sleeping::remove(&self.dir, &record.id, suffix).map_err(|e| e.to_string())?;
        }
        Ok(native)
    }

    /// The sessions `agent` kept that worked in `cwd`, as its session host
    /// lists them; with why, in words for the user, when it cannot.
    pub async fn kept(&self, agent: &str, cwd: &str) -> Result<Vec<KeptSession>, String> {
        let configured = self.configured()?;
        let found = configured.agent_in(agent, cwd)?;
        let Some((program, args)) = self.host.split_first() else {
            return Err("no program to run a session host with".into());
        };
        let mut command = self.host_command(program)?;
        command
            .args(args)
            .arg("--list")
            .arg("--cwd")
            .arg(cwd)
            .kill_on_drop(true);
        let startup = startup_pipe(&mut command, found, None)?;
        #[cfg(unix)]
        command.process_group(0);
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        let failed = |e: io::Error| format!("the agent's sessions could not be listed: {e}");
        let mut child = command.spawn().map_err(failed)?;
        write_startup(&mut child, startup).await.map_err(failed)?;
        let listed = tokio::time::timeout(LIST, child.wait_with_output())
            .await
            .map_err(|_| "the agent did not list its sessions in time".to_string())?
            .map_err(failed)?;
        if !listed.status.success() {
            let said = String::from_utf8_lossy(&listed.stderr);
            return Err(format!(
                "the agent's sessions could not be listed: {}",
                said.trim()
            ));
        }
        let kept: Vec<serde_json::Value> = serde_json::from_slice(&listed.stdout)
            .map_err(|e| format!("the agent's sessions did not read: {e}"))?;
        Ok(kept
            .iter()
            .filter_map(|session| {
                Some(KeptSession {
                    profile_revision: Some(crate::profiles::revision(agent, found)),
                    id: session["sessionId"].as_str()?.to_string(),
                    title: session["title"].as_str().map(str::to_string),
                    updated_at: session["updatedAt"].as_str().map(str::to_string),
                })
            })
            .collect())
    }

    /// Read options in the intended folder, including a not-yet-created Scratch.
    pub async fn options(
        &self,
        agent: &str,
        cwd: &str,
        resume: Option<&str>,
    ) -> Result<Option<serde_json::Value>, String> {
        self.options_with_meta(agent, cwd, resume, None).await
    }

    /// Probe options in the same opaque setup context as a later launch.
    pub async fn options_with_meta(
        &self,
        agent: &str,
        cwd: &str,
        resume: Option<&str>,
        meta: Option<&serde_json::Value>,
    ) -> Result<Option<serde_json::Value>, String> {
        self.options_in(agent, cwd, (resume, None), None, None, meta)
            .await
            .map(|(_, options)| options)
    }

    async fn options_in(
        &self,
        agent: &str,
        cwd: &str,
        retained: (Option<&str>, Option<&str>),
        worktree: Option<&str>,
        from: Option<&Fetched>,
        meta: Option<&serde_json::Value>,
    ) -> Result<(String, Option<serde_json::Value>), String> {
        if !Path::new(cwd).is_absolute() {
            return Err(format!("{cwd} is not an absolute path"));
        }
        let target = match worktree.filter(|name| !name.is_empty()) {
            Some(name) => self.worktrees.plan(cwd, name, from).await?,
            None => cwd.to_string(),
        };
        if !Path::new(&target).is_absolute() {
            return Err("the version control returned a relative worktree folder".into());
        }
        let configured = self.configured()?;
        let found = configured
            .agents
            .get(agent)
            .ok_or_else(|| format!("no agent named {agent} is set up on this machine"))?;
        crate::profiles::check(agent, found, retained.1)?;
        let (program, args) = self
            .host
            .split_first()
            .ok_or("no program to run a session host with")?;
        let mut command = self.host_command(program)?;
        command
            .args(args)
            .arg("--options")
            .arg("--cwd")
            .arg(&target);
        if let Some(resume) = retained.0 {
            command.arg("--resume").arg(resume);
        }
        command.kill_on_drop(true);
        let startup = startup_pipe(&mut command, found, meta)?;
        #[cfg(unix)]
        command.process_group(0);
        command.stdout(Stdio::piped()).stderr(Stdio::piped());
        let mut child = command
            .spawn()
            .map_err(|error| format!("the options could not be read: {error}"))?;
        let _group = ProbeGroup(child.id());
        write_startup(&mut child, startup)
            .await
            .map_err(|_| "the native startup context could not be sent".to_string())?;
        let result = tokio::time::timeout(LIST, child.wait_with_output())
            .await
            .map_err(|_| "the agent did not report its options in time".to_string())?
            .map_err(|error| format!("the options could not be read: {error}"))?;
        if !result.status.success() {
            return Err(String::from_utf8_lossy(&result.stderr).trim().to_string());
        }
        serde_json::from_slice(&result.stdout)
            .map(|options| (target, options))
            .map_err(|error| format!("the agent's options did not read: {error}"))
    }

    /// The agent `record` runs again: the one it kept, or, for one kept in a
    /// shape adroit-chat does not describe, the agent of its name as the
    /// machine now sets it up, as continuing it would.
    fn kept_agent(&self, record: &Record) -> Result<Agent, String> {
        match &record.launch {
            Some(saved) => Ok(saved.clone()),
            None => self
                .configured()?
                .agent_in(&record.agent, &record.cwd)
                .cloned(),
        }
    }

    fn agent_in(&self, agent: &str, cwd: &str) -> Result<&Agent, String> {
        let Some(found) = self.agents.get(agent) else {
            return Err(format!("no agent named {agent} is set up on this machine"));
        };
        directory(cwd)?;
        Ok(found)
    }

    /// Closes every session that sleeps, failed or was interrupted, and whose
    /// files were last written longer than `idle` ago, and names those closed.
    pub async fn close_idle(&self, idle: Duration) -> io::Result<Vec<String>> {
        let mut closed = Vec::new();
        for (record, status) in self.statuses().await? {
            // A host that could not be asked may still run: only one known
            // gone lets its session be closed.
            if self.forgettable(&record, status.as_ref()).is_err()
                || !self.idle_for(&record.id, idle)
                || session(record.clone(), None, &self.dir, None, None)
                    .closed
                    .is_some()
            {
                continue;
            }
            let ended = if sleeping::retained(&self.dir, &record).is_some() {
                self.end_sleeping(&record.id).await.map(|()| true)
            } else {
                self.close_ended(&record.id).await
            };
            // One that cannot be closed now is looked at again next time.
            if ended == Ok(true) {
                closed.push(record.id);
            }
        }
        closed.sort();
        Ok(closed)
    }

    fn add_folder(&self, path: &str) -> Result<String, String> {
        let folder = Path::new(path);
        if !folder.is_absolute() {
            return Err(format!("{path} is not an absolute path"));
        }
        if !folder.is_dir() {
            return Err(format!("{path} is not a folder on this machine"));
        }
        crate::folders::add(&self.dir, &normalize(folder), now())
            .map_err(|error| format!("the folder could not be put in the tree: {error}"))
    }

    async fn delete_worktree(&self, path: &str) -> Result<(), String> {
        if !Path::new(path).is_absolute() {
            return Err(format!("{path} is not an absolute path"));
        }
        // Asked before the locks too, which a session starting or waking there
        // holds until it runs.
        let asleep = self.unoccupied(path).await?;
        let mut locks = Vec::new();
        for id in &asleep {
            locks.push(self.wake_lock(id).await?);
        }
        locks.push(self.moves_lock(true).await?);
        if self.unoccupied(path).await? != asleep {
            return Err("a session changed in it meanwhile; try again".into());
        }
        self.worktrees.delete(path).await
    }

    /// The sessions asleep in the folder `path`, in order, or why it is not
    /// free of those that run.
    async fn unoccupied(&self, path: &str) -> Result<Vec<String>, String> {
        let mut asleep = Vec::new();
        for (record, status) in self.statuses().await.map_err(|error| error.to_string())? {
            if !Path::new(&record.cwd).starts_with(path) {
                continue;
            }
            if status.is_some() {
                return Err("a session still runs in it; stop it first".into());
            }
            if sleeping::retained(&self.dir, &record).is_some() {
                asleep.push(record.id);
            } else if !record.stopped && !record.released && host_may_run(&record) {
                return Err("a session is still starting in it; try again once it runs".into());
            }
        }
        asleep.sort();
        Ok(asleep)
    }

    /// Deletes the session `id`, only once it has ended or while it sleeps,
    /// and those of `more` that can be. The ended ones a conversation went on
    /// from go with it, as the list would show the last of them in its place.
    /// The ids of all that went with `id` follow its own.
    async fn forget_ended(
        &self,
        id: &str,
        more: &[String],
    ) -> Result<(String, Vec<String>), String> {
        // It is listed as asleep a moment before its host has ended.
        if let Some(saved) = self.record(&self.resolve(id)?)
            && sleeping::kept(&self.dir, &saved).is_some()
        {
            sleeping::wait_ended(&self.dir, &saved).await?;
        }
        // Every host is asked how it stands once, however many are deleted.
        let mut statuses = self.statuses().await.map_err(|error| error.to_string())?;
        let codes = crate::codes::by_session(&self.dir).map_err(|error| error.to_string())?;
        let (id, mut gone_with_it) = self.forget_among(&mut statuses, &codes, id).await?;
        for other in more {
            if let Ok((other, earlier)) = self.forget_among(&mut statuses, &codes, other).await {
                gone_with_it.push(other);
                gone_with_it.extend(earlier);
            }
        }
        Ok((id, gone_with_it))
    }

    /// Deletes the session `id` as `statuses` told of it, taking those that
    /// went out of them.
    async fn forget_among(
        &self,
        statuses: &mut Vec<(Record, Option<HostStatus>)>,
        codes: &BTreeMap<String, String>,
        id: &str,
    ) -> Result<(String, Vec<String>), String> {
        let resolved = self.resolve(id)?;
        let at = statuses
            .iter()
            .position(|(record, _)| record.id == resolved)
            .ok_or_else(|| format!("there is no session {id}"))?;
        let (record, status) = statuses.swap_remove(at);
        self.forgettable(&record, status.as_ref())?;
        if sleeping::retained(&self.dir, &record).is_some() {
            self.end_sleeping(&record.id).await?;
        }
        let code = codes.get(&record.id);
        let mut gone_with_it = Vec::new();
        for (earlier, status) in statuses.iter() {
            if code.is_some()
                && codes.get(&earlier.id) == code
                && (earlier.started, &earlier.id) < (record.started, &record.id)
                && sleeping::retained(&self.dir, earlier).is_none()
                && self.forgettable(earlier, status.as_ref()).is_ok()
            {
                self.remember(earlier, false);
                self.forget(&earlier.id);
                gone_with_it.push(earlier.id.clone());
            }
        }
        statuses.retain(|(other, _)| !gone_with_it.contains(&other.id));
        self.remember(&record, false);
        self.forget(&record.id);
        Ok((record.id, gone_with_it))
    }

    /// Why the session of `record` cannot be forgotten yet, when it cannot.
    fn forgettable(&self, record: &Record, status: Option<&HostStatus>) -> Result<(), String> {
        if status.is_some() || !gone(&self.socket(&record.id)) {
            return Err(STILL_RUNS.into());
        }
        if host_may_run(record) {
            return Err("it is still starting or its host still runs".into());
        }
        if moving::journaled(&self.dir, &record.id) {
            return Err("it is moving to another environment".into());
        }
        if self.leaves_worktree(&record.id) {
            return Err(
                "the worktree made for its move is still seen to; delete it in a moment".into(),
            );
        }
        if native::keeps_source(&self.dir, &record.id).map_err(|error| error.to_string())? {
            return Err("its conversation goes on in its agent's own interface".into());
        }
        Ok(())
    }

    /// Whether every file the session `id` writes as it runs, and its images
    /// folder, which an upload under way writes in, were last written longer
    /// than `idle` ago.
    fn idle_for(&self, id: &str, idle: Duration) -> bool {
        [
            "json",
            "jsonl",
            "host.json",
            "opening.json",
            "checkpoint.json",
            "sleeping.json",
            "waking.json",
            "lease",
            "name.json",
            "name.lock",
            "seen.json",
            "native-terminal.json",
            "move.json",
            "err",
            "blobs",
        ]
        .iter()
        .all(
            |ext| match std::fs::metadata(self.dir.join(format!("{id}.{ext}"))) {
                Ok(meta) => meta
                    .modified()
                    .ok()
                    .and_then(|at| at.elapsed().ok())
                    .is_some_and(|age| age > idle),
                Err(e) => e.kind() == io::ErrorKind::NotFound,
            },
        )
    }

    /// Keeps the folder `record` worked in to start in again. Kept as it
    /// starts, as a worktree gone later no longer says whose it was, and as
    /// it is forgotten, for one started before folders were kept.
    fn remember(&self, record: &Record, starts: bool) {
        let scratch = self
            .groups()
            .is_some_and(|groups| groups.place(Path::new(&record.cwd)).is_some());
        if !scratch {
            // Only an offer is lost, which must not fail what the user asked.
            let _ = crate::folders::remember(
                &self.dir,
                &record.cwd,
                &record.agent,
                record.started,
                starts,
            );
        }
    }

    /// Removes every file of the session `id`, its images too.
    fn forget(&self, id: &str) {
        for ext in FILES {
            let _ = std::fs::remove_file(self.dir.join(format!("{id}.{ext}")));
        }
        let _ = std::fs::remove_dir_all(self.dir.join(format!("{id}.{BLOBS}")));
    }

    fn socket(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.sock"))
    }
}

const STILL_RUNS: &str = "it still runs; end it first";

/// Whether the host of `record`, which no longer listens, may run all the
/// same: spawned but not yet listening, or about to be.
fn host_may_run(record: &Record) -> bool {
    let starting = now().saturating_sub(record.host_started.unwrap_or(record.started))
        < record.start_timeout_ms.unwrap_or(START.as_millis() as u64);
    // A pid another process took up since is no host of this session.
    match (record.pid, record.pid_identity.as_deref()) {
        (Some(pid), Some(saved)) => crate::process::identity(pid)
            .map_or_else(|_| group_runs(pid), |identity| identity == saved),
        (Some(pid), None) => group_runs(pid),
        (None, _) => starting,
    }
}

/// Whether a session recorded in the folder `dir` runs or is asleep.
pub async fn in_use(dir: impl AsRef<Path>) -> io::Result<bool> {
    let dir = dir.as_ref();
    let statuses = match statuses(dir).await {
        Err(error) if error.kind() == io::ErrorKind::NotFound && !dir.exists() => return Ok(false),
        statuses => statuses?,
    };
    Ok(statuses.into_iter().any(|(record, status)| {
        let session = session(record, status, dir, None, None);
        session.running || session.state == Some(SessionState::Sleeping)
    }))
}

/// Whether a session recorded in the folder `dir` runs in `folder` or below.
pub async fn runs_in(dir: impl AsRef<Path>, folder: impl AsRef<Path>) -> io::Result<bool> {
    let dir = dir.as_ref();
    let statuses = match statuses(dir).await {
        Err(error) if error.kind() == io::ErrorKind::NotFound && !dir.exists() => return Ok(false),
        statuses => statuses?,
    };
    Ok(statuses.into_iter().any(|(record, status)| {
        let session = session(record, status, dir, None, None);
        session.running && Path::new(&session.cwd).starts_with(folder.as_ref())
    }))
}

/// Every session recorded, with what its host tells of itself.
async fn statuses(dir: &Path) -> io::Result<Vec<(Record, Option<HostStatus>)>> {
    statuses_but(dir, &BTreeMap::new()).await
}

/// What `statuses` tells, but for the sessions `known`.
async fn statuses_but(
    dir: &Path,
    known: &BTreeMap<String, Session>,
) -> io::Result<Vec<(Record, Option<HostStatus>)>> {
    let mut records = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        if path.extension().is_none_or(|ext| ext != "json")
            || path
                .file_name()
                .and_then(|name| name.to_str()?.split('.').next())
                .is_some_and(|id| known.contains_key(id))
        {
            continue;
        }
        let bytes = match std::fs::read(&path) {
            Ok(bytes) => bytes,
            // Forgotten since the folder was read.
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        // A record being written, or written by something else, is not a
        // session the list can show.
        let Ok(record) = serde_json::from_slice::<Record>(&bytes) else {
            continue;
        };
        records.push(record);
    }
    records.sort_by(|a, b| (a.started, &a.id).cmp(&(b.started, &b.id)));
    let hosted: Vec<_> = records
        .iter()
        .map(|record| {
            std::fs::read(dir.join(format!("{}.host.json", record.id)))
                .ok()
                .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok())
                .and_then(|metadata| metadata["hello"]["session"].as_str().map(str::to_string))
        })
        .collect();
    let profiles: Vec<_> = records
        .iter()
        .map(|record| crate::profiles::namespace(&record.agent, record.launch.as_ref()))
        .collect();
    crate::codes::register(
        dir,
        records
            .iter()
            .zip(&hosted)
            .zip(&profiles)
            .map(|((record, hosted), profile)| {
                (
                    record.id.as_str(),
                    hosted.as_deref().map(|hosted| (profile.as_str(), hosted)),
                )
            }),
    )?;
    // Asked of every host at once, so one that is slow to answer holds
    // the list up by its own time, not by the sum of all of theirs.
    let mut asking = tokio::task::JoinSet::new();
    for record in records {
        let socket = dir.join(format!("{}.sock", record.id));
        asking.spawn(async move {
            let status = status(&socket).await;
            (record, status)
        });
    }
    Ok(asking.join_all().await)
}

/// What a host told of itself: `None` when none listens, and whether its
/// agent waits when one does.
fn session(
    record: Record,
    status: Option<HostStatus>,
    dir: &Path,
    code: Option<String>,
    grouping: Option<&adroit_files::scratch::Scratch>,
) -> Session {
    let place = crate::workspace::place(Path::new(&record.cwd));
    let metadata = std::fs::read(dir.join(format!("{}.host.json", record.id)))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
    let saved = metadata.as_ref().and_then(|metadata| {
        serde_json::from_value::<SessionActivity>(metadata["activity"].clone()).ok()
    });
    let mut activity = status
        .as_ref()
        .and_then(|status| status.activity.clone())
        .or(saved);
    let opening = std::fs::read(dir.join(format!("{}.opening.json", record.id)))
        .ok()
        .and_then(|bytes| {
            serde_json::from_slice::<adroit_protocol::session::host::Opening>(&bytes).ok()
        })
        .filter(|opening| opening.validate().is_ok() && opening.committed.is_none());
    if let (Some(activity), Some(opening)) = (&mut activity, opening) {
        activity.completed = opening.completed;
    }
    let waiting = status.as_ref().is_some_and(|status| status.waiting);
    let state = if record.released {
        SessionState::Released
    } else if sleeping::retained(dir, &record).is_some()
        && (sleeping::kept(dir, &record).is_some() || sleeping::departed(&record))
    {
        SessionState::Sleeping
    } else if status.as_ref().is_some_and(|status| !status.answered)
        && now().saturating_sub(record.host_started.unwrap_or(record.started))
            < record.start_timeout_ms.unwrap_or(START.as_millis() as u64)
    {
        SessionState::Starting
    } else if status.is_some() {
        if waiting {
            SessionState::Waiting
        } else {
            activity
                .as_ref()
                .map_or(SessionState::Working, |activity| activity.state)
        }
    } else if record.stopped
        || activity
            .as_ref()
            .is_some_and(|activity| activity.state == SessionState::Stopped)
    {
        SessionState::Stopped
    } else if record.pid.is_some_and(group_runs)
        && now().saturating_sub(record.host_started.unwrap_or(record.started))
            < record.start_timeout_ms.unwrap_or(START.as_millis() as u64)
    {
        SessionState::Starting
    } else if activity
        .as_ref()
        .is_some_and(|activity| activity.state == SessionState::Failed)
    {
        SessionState::Failed
    } else if metadata.is_some() || record.mcp_secret.is_some() {
        SessionState::Suspended
    } else {
        SessionState::Stopped
    };
    let closed = matches!(state, SessionState::Stopped | SessionState::Released)
        .then(|| record.closed.or_else(|| last_written(dir, &record.id)))
        .flatten();
    Session {
        // The server knows, and names it in what it lists.
        parent: None,
        closed,
        scratch: grouping.and_then(|grouping| grouping.place(Path::new(&record.cwd))),
        title: crate::labels::title(dir, &record.id),
        named_by_user: crate::labels::named_by_user(dir, &record.id),
        code,
        state: Some(state),
        completed: activity.as_ref().map_or(0, |activity| activity.completed),
        ending: activity
            .as_ref()
            .filter(|_| matches!(state, SessionState::Idle | SessionState::Sleeping))
            .and_then(|activity| activity.ending),
        background: status.is_some() && activity.is_some_and(|activity| activity.background),
        unread: false,
        id: record.id,
        workspace: place.workspace.display().to_string(),
        worktree: place.worktree.display().to_string(),
        cwd: record.cwd,
        profile_revision: record
            .launch
            .as_ref()
            .map(|launch| crate::profiles::revision(&record.agent, launch)),
        agent: record.agent,
        started: record.started,
        running: status.is_some(),
        waiting,
        released: record.released,
    }
}

/// When the record of the session `id` or what its host told was last
/// written, in milliseconds since the Unix epoch: about when it was closed,
/// for one closed before that was recorded.
fn last_written(dir: &Path, id: &str) -> Option<u64> {
    ["json", "host.json"]
        .iter()
        .filter_map(|ext| {
            let at = std::fs::metadata(dir.join(format!("{id}.{ext}")))
                .and_then(|meta| meta.modified())
                .ok()?;
            let since = at.duration_since(UNIX_EPOCH).ok()?;
            u64::try_from(since.as_millis()).ok()
        })
        .max()
}

/// Reads a live host's identity, including hosts that predate the saved
/// handshake. An unknown live identity must not allow a second writer.
async fn agent_session(socket: &Path) -> io::Result<String> {
    let asked = async {
        let stream = UnixStream::connect(socket).await?;
        let (read, mut write) = stream.into_split();
        write
            .write_all(&adroit_protocol::session::line(
                &SessionRequest::Subscribe { from: u64::MAX },
            )?)
            .await?;
        let line = BufReader::new(read)
            .lines()
            .next_line()
            .await?
            .ok_or_else(|| {
                io::Error::other("the running session ended before identifying itself")
            })?;
        match serde_json::from_str::<SessionReply>(&line)? {
            SessionReply::Hello { session, .. } => Ok(session),
            _ => Err(io::Error::other(
                "the running session did not identify itself",
            )),
        }
    };
    tokio::time::timeout(STATUS, asked)
        .await
        .map_err(|_| io::Error::other("the running session did not identify itself in time"))?
}

/// Asks the host listening on `socket` whether its agent waits on the user;
/// `None` when no host listens there. A host that listens but does not
/// answer in time is running, and taken for one that does not wait.
async fn host_status(stream: UnixStream) -> Option<HostStatus> {
    let (read, mut write) = stream.into_split();
    let mut line = serde_json::to_vec(&SessionRequest::Status).ok()?;
    line.push(b'\n');
    write.write_all(&line).await.ok()?;
    let line = BufReader::new(read).lines().next_line().await.ok()??;
    match serde_json::from_str(&line).ok()? {
        SessionReply::Status {
            waiting, activity, ..
        } => Some(HostStatus {
            answered: true,
            waiting,
            activity,
        }),
        _ => None,
    }
}

async fn ready(socket: &Path) -> bool {
    tokio::time::timeout(STATUS, async {
        let stream = UnixStream::connect(socket).await.ok()?;
        host_status(stream).await
    })
    .await
    .ok()
    .flatten()
    .is_some()
}

async fn status(socket: &Path) -> Option<HostStatus> {
    let stream = UnixStream::connect(socket).await.ok()?;
    Some(
        tokio::time::timeout(STATUS, host_status(stream))
            .await
            .ok()
            .flatten()
            .unwrap_or_default(),
    )
}

/// Asks the host listening on `socket` for its agent's id of the session,
/// then stops it, and answers once it no longer listens.
async fn stop(socket: &Path) -> Result<String, String> {
    let stream = UnixStream::connect(socket)
        .await
        .map_err(|_| "the session is not running".to_string())?;
    let failed = |e: io::Error| format!("the session could not be stopped: {e}");
    let (read, mut write) = stream.into_split();
    let send = |request: SessionRequest| {
        let mut line = serde_json::to_vec(&request).expect("a request serializes");
        line.push(b'\n');
        line
    };
    // From past any entry: only the hello that names the session is wanted.
    write
        .write_all(&send(SessionRequest::Subscribe { from: u64::MAX }))
        .await
        .map_err(failed)?;
    let mut lines = BufReader::new(read).lines();
    let line = lines
        .next_line()
        .await
        .map_err(failed)?
        .ok_or("the session ended before it named itself")?;
    let hello = serde_json::from_str::<SessionReply>(&line)
        .map_err(|_| "the session did not name itself")?;
    let SessionReply::Hello { session, .. } = &hello else {
        return Err("the session did not name itself".into());
    };
    let session = session.clone();
    let metadata = socket.with_extension("host.json");
    if !metadata.exists() {
        let id = "adroit-save-initialize";
        write
            .write_all(&send(SessionRequest::Acp {
                acp: serde_json::json!({
                    "jsonrpc":"2.0", "id":id, "method":"initialize", "params":{}
                }),
            }))
            .await
            .map_err(failed)?;
        let initialized = loop {
            let line = lines
                .next_line()
                .await
                .map_err(failed)?
                .ok_or("the session ended before its initialization could be kept")?;
            if let Ok(SessionReply::Acp { acp }) = serde_json::from_str(&line)
                && acp["id"] == id
            {
                break acp
                    .get("result")
                    .cloned()
                    .ok_or("the session could not recall its initialization")?;
            }
        };
        let mut file = tempfile::NamedTempFile::new_in(socket.parent().unwrap_or(Path::new(".")))
            .map_err(failed)?;
        serde_json::to_writer(
            &mut file,
            &serde_json::json!({"hello":hello,"initialized":initialized}),
        )
        .map_err(|error| format!("the session handshake could not be kept: {error}"))?;
        file.as_file().sync_all().map_err(failed)?;
        if let Err(error) = file.persist_noclobber(&metadata)
            && error.error.kind() != io::ErrorKind::AlreadyExists
        {
            return Err(format!(
                "the session handshake could not be kept: {}",
                error.error
            ));
        }
    }
    write
        .write_all(&send(SessionRequest::Stop))
        .await
        .map_err(failed)?;
    while !gone(socket) {
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    Ok(session)
}

/// Names `agent`, and the launch's private metadata, to the host `command`
/// starts on its standard input, kept off its command line and environment.
fn startup_pipe(
    command: &mut Command,
    agent: &Agent,
    meta: Option<&serde_json::Value>,
) -> Result<Vec<u8>, String> {
    let bytes = crate::startup::HostStartup {
        agent: agent.clone(),
        meta: meta.cloned(),
    }
    .bytes()?;
    command.arg("--startup-stdin").stdin(Stdio::piped());
    Ok(bytes)
}

async fn write_startup(child: &mut tokio::process::Child, bytes: Vec<u8>) -> io::Result<()> {
    let mut input = child
        .stdin
        .take()
        .ok_or_else(|| io::Error::other("the host has no private startup pipe"))?;
    tokio::time::timeout(START, input.write_all(&bytes))
        .await
        .map_err(|_| io::Error::other("the host did not read its startup context in time"))??;
    Ok(())
}

/// A kept launch's agent, or none for one kept in a shape adroit-chat does
/// not describe, which then runs as the machine now sets its agent up.
fn agent_or_none<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<Option<Agent>, D::Error> {
    let kept = Option::<serde_json::Value>::deserialize(deserializer)?;
    Ok(kept.and_then(|kept| serde_json::from_value(kept).ok()))
}

/// Resolve a conversation even after its launch cache has been swept.
pub fn retained_conversation_code(dir: &Path, selector: &str) -> Result<String, String> {
    let id = crate::codes::resolve(dir, selector)
        .map_err(|error| error.to_string())?
        .unwrap_or_else(|| selector.to_owned());
    if let Some(code) = crate::codes::lookup(dir, &id).map_err(|error| error.to_string())? {
        return Ok(code);
    }
    retained_party(dir, &id).map(|party| party.code)
}

/// Resolve a retained public identity without opening an agent.
pub fn retained_party(
    dir: &Path,
    selector: &str,
) -> Result<adroit_protocol::delegation::Party, String> {
    let id = crate::codes::resolve(dir, selector)
        .map_err(|error| error.to_string())?
        .unwrap_or_else(|| selector.to_string());
    let path = crate::relay::socket_for(dir, &format!("session/{id}"))
        .ok_or("invalid session id")?
        .with_extension("json");
    let record: Record =
        serde_json::from_slice(&std::fs::read(path).map_err(|error| error.to_string())?)
            .map_err(|error| error.to_string())?;
    if record.id != id {
        return Err("the session record has another identity".into());
    }
    let code = crate::codes::assign(dir, &id, None).map_err(|error| error.to_string())?;
    Ok(adroit_protocol::delegation::Party {
        code,
        session: id.clone(),
        name: crate::labels::title(dir, &id),
        cwd: record.cwd,
    })
}

/// Admits a managed host only after its parent recorded this exact process.
pub async fn await_launch_record(path: &Path, instance: &str) -> io::Result<()> {
    let deadline = tokio::time::Instant::now() + START;
    let pid = std::process::id();
    let identity = crate::process::identity(pid)?;
    loop {
        let record: Record = serde_json::from_slice(&std::fs::read(path)?)?;
        if !record.launch_barrier || record.host_instance.as_deref() != Some(instance) {
            return Err(io::Error::other(
                "the host launch was replaced before admission",
            ));
        }
        match record.pid {
            Some(recorded)
                if recorded == pid && record.pid_identity.as_deref() == Some(&identity) =>
            {
                return Ok(());
            }
            Some(_) => return Err(io::Error::other("the host launch names another process")),
            None => {}
        }
        if tokio::time::Instant::now() >= deadline {
            return Err(io::Error::other("the host launch was not recorded in time"));
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// Whether this process leads the fresh group it will end on hibernation.
pub fn owns_host_group() -> bool {
    unsafe { libc::getpid() == libc::getpgrp() }
}

/// Ends only the fresh process group this host itself leads after parking.
pub fn end_own_host_group() -> io::Result<()> {
    let pid = unsafe { libc::getpid() };
    if unsafe { libc::getpgrp() } != pid {
        return Err(io::Error::other(
            "the sleeping host does not own its process group",
        ));
    }
    if unsafe { libc::killpg(pid, libc::SIGKILL) } == -1 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

fn end_group(pid: u32) {
    if let Ok(group) = libc::pid_t::try_from(pid) {
        unsafe { libc::killpg(group, libc::SIGKILL) };
    }
}

/// A one-off host can leave descendants behind even after its own stdout ends.
struct ProbeGroup(Option<u32>);

impl Drop for ProbeGroup {
    fn drop(&mut self) {
        if let Some(pid) = self.0 {
            end_group(pid);
        }
    }
}

/// Whether a process of the group `pid` leads still runs.
fn group_runs(pid: u32) -> bool {
    let Ok(group) = libc::pid_t::try_from(pid) else {
        return false;
    };
    unsafe { libc::killpg(group, 0) == 0 }
}

/// Whether no session host can listen on `socket`: there is no socket, or
/// no one listens on it. Any other failure to reach it says nothing.
fn gone(socket: &Path) -> bool {
    match std::os::unix::net::UnixStream::connect(socket) {
        Ok(_) => false,
        Err(e) => matches!(
            e.kind(),
            io::ErrorKind::NotFound | io::ErrorKind::ConnectionRefused
        ),
    }
}

/// Whether a session host listens on `socket`.
fn listens(socket: &Path) -> bool {
    std::os::unix::net::UnixStream::connect(socket).is_ok()
}

/// Validates and trims an agent's proposed name before creating its session.
pub fn agent_name(asked: &str) -> Result<&str, String> {
    crate::labels::agent_name(asked)
}

fn directory(cwd: &str) -> Result<(), String> {
    let path = Path::new(cwd);
    if !path.is_absolute() {
        return Err(format!("{cwd} is not an absolute path"));
    }
    if !path.is_dir() {
        return Err(format!("{cwd} is not a directory on this machine"));
    }
    Ok(())
}

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    #[test]
    fn configured_operations_keep_their_account_snapshot_while_future_operations_see_edits() {
        use crate::profiles::{Catalog, Source};
        struct Current(std::sync::Mutex<Catalog>);
        impl Source for Current {
            fn read(&self) -> Result<Catalog, String> {
                Ok(self.0.lock().unwrap().clone())
            }
        }
        fn catalog(id: &str, home: &str) -> Catalog {
            Catalog {
                agents: BTreeMap::from([(
                    id.into(),
                    agent(serde_json::json!({ "id": id, "kind": "codex", "home": home })),
                )]),
                default_profile: Some(id.into()),
            }
        }
        let (mut manager, _dir) = sessions(Vec::new());
        let current = Arc::new(Current(std::sync::Mutex::new(catalog(
            "work",
            "/accounts/first",
        ))));
        manager.profile_source = Some(current.clone());
        let frozen = manager.configured().unwrap();
        assert_eq!(frozen.default_profile.as_deref(), Some("work"));
        assert_eq!(frozen.agents.len(), 1);
        *current.0.lock().unwrap() = catalog("personal", "/accounts/second");
        let next = manager.configured().unwrap();
        assert_eq!(next.default_profile.as_deref(), Some("personal"));
        assert!(next.agents.contains_key("personal"));
        assert!(!next.agents.contains_key("work"));
        assert!(frozen.profile_source.is_none());
        assert!(frozen.configured().unwrap().agents.contains_key("work"));
        assert_eq!(
            serde_json::to_value(&frozen.agents["work"]).unwrap()["home"],
            "/accounts/first"
        );
        current.0.lock().unwrap().default_profile = Some("missing".into());
        assert!(manager.configured().is_err());
    }
    use std::path::PathBuf;

    use tempfile::TempDir;

    use super::*;
    use adroit_protocol::sessions::TurnEnding;

    pub(super) fn fake_host() -> Vec<String> {
        let script: PathBuf = [env!("CARGO_MANIFEST_DIR"), "tests", "fake-host.pl"]
            .iter()
            .collect();
        vec!["perl".into(), script.display().to_string()]
    }

    /// The agent adroit-chat describes as `agent`.
    fn agent(agent: serde_json::Value) -> Agent {
        serde_json::from_value(agent).unwrap()
    }

    /// What the host of `socket` was told on its standard input.
    fn told(socket: &Path) -> crate::startup::HostStartup {
        let bytes = std::fs::read(format!("{}.startup", socket.display())).unwrap();
        crate::startup::HostStartup::read(&bytes).unwrap()
    }

    pub(super) fn sessions(host: Vec<String>) -> (Sessions, TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let agents = [(
            "claude".to_string(),
            agent(serde_json::json!({
                "id": "claude", "kind": "acp", "command": ["claude-acp", "--flag"]
            })),
        )]
        .into();
        let sessions = Sessions {
            profile_source: None,
            default_profile: None,
            correspondence: None,
            grouping: None,
            dir: dir.path().join("sessions"),
            host,
            agents,
            max_entry: 4096,
            worktrees: Arc::new(Made::default()),
            surroundings: None,
            asked: Default::default(),
            archive: Default::default(),
            plans: Default::default(),
        };
        std::fs::create_dir(&sessions.dir).unwrap();
        (sessions, dir)
    }

    /// An environment whose neighbours and variables a test gives.
    pub(super) struct Around {
        pub(super) claims: PathBuf,
        pub(super) others: Vec<(String, Sessions)>,
        pub(super) variables: Vec<(String, String)>,
    }

    impl crate::surroundings::Surroundings for Around {
        fn variables(&self) -> Result<Vec<(String, String)>, String> {
            Ok(self.variables.clone())
        }
        fn others(&self) -> Vec<(String, Sessions)> {
            self.others.clone()
        }
        fn claims(&self) -> PathBuf {
            self.claims.clone()
        }
    }

    #[tokio::test]
    async fn a_record_open_in_one_environment_is_not_continued_in_another() {
        for sleeps in [false, true] {
            let (home, dir) = sessions(fake_host());
            let (mut work, _work_dir) = sessions(fake_host());
            let cwd = dir.path().display().to_string();
            let held = home.start(&cwd, "claude", Some("kept-1")).await.unwrap();
            if sleeps {
                parked(&home, &held).await;
            }
            work.surroundings = Some(Arc::new(Around {
                claims: dir.path().into(),
                others: vec![("Home".into(), home.clone())],
                variables: Vec::new(),
            }));

            let refused = work.start(&cwd, "claude", Some("kept-1")).await;
            let other = work.start(&cwd, "claude", Some("kept-2")).await;

            assert!(
                refused.as_ref().is_err_and(|why| why.contains("Home")),
                "{sleeps}: {refused:?}"
            );
            assert!(other.is_ok(), "{sleeps}: {other:?}");
        }
    }

    #[tokio::test]
    async fn a_conversation_let_go_can_be_continued_while_a_process_is_being_started() {
        let (mut sessions, dir) = sessions(Vec::new());
        sessions.surroundings = Some(Arc::new(Around {
            claims: dir.path().into(),
            others: Vec::new(),
            variables: Vec::new(),
        }));
        let claude = sessions.configured().unwrap().agents["claude"].clone();

        let claimed = sessions.claim(&claude, "kept-1").await.unwrap().unwrap();
        let _starting = claimed.copied();
        assert!(sessions.claim(&claude, "kept-1").await.is_err());
        drop(claimed);
        assert!(sessions.claim(&claude, "kept-1").await.is_ok());

        let resuming = sessions.resume_lock("claude", "kept-1").unwrap();
        let _starting = resuming.copied();
        assert!(sessions.resume_lock("claude", "kept-1").is_err());
        drop(resuming);
        assert!(sessions.resume_lock("claude", "kept-1").is_ok());
    }

    #[tokio::test]
    async fn a_host_runs_with_the_variables_of_its_environment() {
        let dir = tempfile::tempdir().unwrap();
        let told = dir.path().join("told");
        let program = dir.path().join("host");
        std::fs::write(
            &program,
            format!(
                "#!/bin/sh\ncat >/dev/null\nprintf %s \"$ACCOUNT\" > '{}'\necho '[]'\n",
                told.display()
            ),
        )
        .unwrap();
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let (mut sessions, _state) = sessions(vec![program.display().to_string()]);
        sessions.surroundings = Some(Arc::new(Around {
            claims: dir.path().into(),
            others: Vec::new(),
            variables: vec![("ACCOUNT".into(), "work".into())],
        }));

        sessions
            .kept("claude", &dir.path().display().to_string())
            .await
            .unwrap();

        assert_eq!(std::fs::read_to_string(told).unwrap(), "work");
    }

    #[tokio::test]
    async fn an_account_status_is_read_from_the_agents_own_program_in_its_account_folder() {
        use std::os::unix::fs::PermissionsExt;
        let (mut sessions, dir) = sessions(vec!["adroit".into(), "session-host".into()]);
        let program = dir.path().join("claude");
        std::fs::write(
            &program,
            "#!/bin/sh\n[ \"$CLAUDE_CONFIG_DIR\" = /accounts/work ] && echo '{\"loggedIn\":true}' || echo '{\"loggedIn\":false}'\n",
        )
        .unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o700)).unwrap();
        let set_up = |folder: &str| {
            agent(serde_json::json!({
                "id": "work", "kind": "claude", "program": program, "configDir": folder
            }))
        };
        for (folder, signed_in) in [
            ("/accounts/work", adroit_chat::SignIn::SignedIn),
            ("/accounts/other", adroit_chat::SignIn::SignedOut),
        ] {
            sessions.agents.insert("work".into(), set_up(folder));
            let revision = crate::profiles::revision("work", &sessions.agents["work"]);

            let status = sessions.account_status("work", &revision).await;

            assert_eq!(status, Ok(signed_in));
        }
    }

    #[tokio::test]
    async fn an_account_whose_program_cannot_run_is_unknown_and_one_unread_is_refused() {
        let (mut sessions, dir) = sessions(vec!["adroit".into(), "session-host".into()]);
        sessions.agents.insert(
            "work".into(),
            agent(serde_json::json!({
                "id": "work", "kind": "claude", "program": dir.path().join("missing")
            })),
        );
        let work = crate::profiles::revision("work", &sessions.agents["work"]);
        let tool = crate::profiles::revision("claude", &sessions.agents["claude"]);

        assert_eq!(
            sessions.account_status("work", &work).await,
            Ok(adroit_chat::SignIn::Unknown)
        );
        assert!(sessions.account_status("claude", &tool).await.is_err());
        assert!(sessions.account_status("work", &tool).await.is_err());
    }

    #[test]
    fn account_login_commands_keep_the_selected_snapshot_and_refuse_stale_contexts() {
        let (mut sessions, dir) = sessions(vec!["host with spaces".into(), "session-host".into()]);
        let work = agent(serde_json::json!({
            "id": "work", "kind": "claude", "configDir": "/accounts/selected home",
            "args": ["--setting", "one argument"], "env": { "SECRET": "private" }
        }));
        sessions.agents.insert("work".into(), work);
        let revision = crate::profiles::revision("work", &sessions.agents["work"]);
        let command = sessions.account_login_command("work", &revision).unwrap();
        let state = format!("ADROIT_STATE={}", dir.path().display());
        assert_eq!(&command[..4], ["/usr/bin/env", &state, "/bin/sh", "-c"]);
        assert!(command[4].contains("--agent=work"), "{}", command[4]);
        for private in ["/accounts/selected home", "one argument", "private"] {
            assert!(!command.join(" ").contains(private), "{command:?}");
        }
        if let adroit_chat::Kind::Claude { config_dir } =
            &mut sessions.agents.get_mut("work").unwrap().kind
        {
            *config_dir = Some("/accounts/changed".into());
        }
        assert!(sessions.account_login_command("work", &revision).is_err());
        let current = crate::profiles::revision("work", &sessions.agents["work"]);
        assert!(sessions.account_login_command("work", &current).is_ok());
        let custom = crate::profiles::revision("claude", &sessions.agents["claude"]);
        assert!(sessions.account_login_command("claude", &custom).is_err());
    }

    #[tokio::test]
    async fn a_start_with_a_base_but_no_worktree_is_refused_before_agent_or_host_lookup() {
        let (sessions, dir) = sessions(Vec::new());
        let reply = sessions
            .answer(SessionsRequest::Start {
                cwd: dir.path().display().to_string(),
                agent: "not-configured".into(),
                resume: None,
                worktree: None,
                from: Some(Fetched::Revision {
                    revision: "main~2".into(),
                }),
                config_options: Vec::new(),
                options_cwd: None,
                profile_revision: None,
            })
            .await;
        assert!(
            matches!(reply, SessionsReply::Refused { reason } if reason.contains("base") && reason.contains("worktree")),
            "a base must never be silently dropped"
        );
        assert_eq!(std::fs::read_dir(sessions.dir).unwrap().count(), 0);
    }

    /// Records a session no host serves, its files last written at `at`,
    /// with an image of its own.
    fn stopped(sessions: &Sessions, id: &str, at: SystemTime) {
        let record = Record {
            id: id.into(),
            cwd: "/w".into(),
            agent: "claude".into(),
            launch: None,
            startup_meta: None,
            started: 0,
            host_started: None,
            host: String::new(),
            released: false,
            pid: None,
            pid_identity: None,
            host_instance: None,
            max_entry: None,
            checkpoint_cwd: None,
            start_timeout_ms: None,
            launch_barrier: false,
            mcp_secret: None,
            stopped: false,
            closed: None,
        };
        let json = sessions.dir.join(format!("{id}.json"));
        let log = sessions.dir.join(format!("{id}.jsonl"));
        std::fs::write(&json, serde_json::to_vec(&record).unwrap()).unwrap();
        std::fs::write(&log, "{}\n").unwrap();
        let blobs = sessions.dir.join(format!("{id}.blobs"));
        std::fs::create_dir(&blobs).unwrap();
        std::fs::write(blobs.join("a.png"), "png").unwrap();
        for path in [json, log, blobs] {
            File::open(path).unwrap().set_modified(at).unwrap();
        }
    }

    /// A session whose host went without closing it, its turn left as `state`.
    fn interrupted(sessions: &Sessions, id: &str, state: &str, at: SystemTime) {
        stopped(sessions, id, at);
        let told = sessions.dir.join(format!("{id}.host.json"));
        let activity = serde_json::json!({"state": state, "completed": 1});
        std::fs::write(
            &told,
            serde_json::json!({"hello": {"session": "kept"}, "activity": activity}).to_string(),
        )
        .unwrap();
        File::open(told).unwrap().set_modified(at).unwrap();
    }

    const DAY: Duration = Duration::from_secs(24 * 60 * 60);

    #[test]
    fn a_launch_kept_in_a_shape_adroit_chat_does_not_describe_is_not_kept() {
        let kept = serde_json::json!({
            "id": "session", "cwd": "/work", "agent": "work", "started": 0,
            "launch": { "adapter": "claude", "home": "/accounts/work" }
        });
        let record: Record = serde_json::from_value(kept).unwrap();
        assert_eq!(record.launch, None);
    }

    #[test]
    fn retained_launch_metadata_is_opaque_and_legacy_records_do_not_gain_a_profile() {
        let legacy = serde_json::json!({"id":"session","cwd":"/work","agent":"configured-profile","started":0});
        let record: Record = serde_json::from_value(legacy.clone()).unwrap();
        assert!(
            serde_json::to_value(record)
                .unwrap()
                .get("startup_meta")
                .is_none()
        );
        let mut retained = legacy;
        let meta = serde_json::json!({"acpAdapter":{"permissions":{"custom":{"agent":"future-provider","native":{"kept":[1,2,3]}}}},"other":{"opaque":17}});
        retained["startup_meta"] = meta.clone();
        let record: Record = serde_json::from_value(retained).unwrap();
        assert_eq!(serde_json::to_value(record).unwrap()["startup_meta"], meta);
    }

    #[tokio::test]
    async fn an_interrupted_or_failed_session_untouched_longer_than_kept_is_closed_and_stays_whole()
    {
        let (sessions, _dir) = sessions(fake_host());
        let long_ago = SystemTime::now() - 40 * DAY;
        interrupted(&sessions, "old", "idle", long_ago);
        interrupted(&sessions, "failed", "failed", long_ago);
        interrupted(&sessions, "recent", "idle", SystemTime::now() - DAY);
        let before = now();

        let closed = sessions.close_idle(7 * DAY).await.unwrap();

        assert_eq!(closed, ["failed", "old"]);
        let listed = sessions.list().await.unwrap();
        for one in &listed {
            let (state, at) = (one.state.unwrap(), one.closed);
            if one.id == "recent" {
                assert_eq!((state, at), (SessionState::Suspended, None));
            } else {
                assert_eq!(state, SessionState::Stopped);
                assert!(at.unwrap() >= before);
            }
        }
        assert_eq!(listed.len(), 3);
        assert!(sessions.dir.join("old.jsonl").exists());
        assert!(sessions.dir.join("old.blobs/a.png").exists());
    }

    #[tokio::test]
    async fn a_closed_session_is_kept_however_old_and_as_closed_when_it_was() {
        let (sessions, _dir) = sessions(fake_host());
        let long_ago = SystemTime::now() - 400 * DAY;
        stopped(&sessions, "old", long_ago);

        assert!(sessions.close_idle(7 * DAY).await.unwrap().is_empty());

        let listed = sessions.list().await.unwrap();
        let at = long_ago.duration_since(UNIX_EPOCH).unwrap().as_millis();
        assert_eq!(listed[0].closed.map(u128::from), Some(at));
        assert!(sessions.dir.join("old.jsonl").exists());
    }

    #[tokio::test]
    async fn a_sleeping_session_untouched_longer_than_kept_is_closed_and_wakes_no_more() {
        let (sessions, dir) = sessions(fake_host());
        let old = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        parked(&sessions, &old).await;

        assert!(sessions.close_idle(DAY).await.unwrap().is_empty());
        assert_eq!(
            sessions.close_idle(Duration::ZERO).await.unwrap(),
            [old.id.as_str()]
        );

        let listed = sessions.list().await.unwrap();
        assert_eq!(listed[0].state, Some(SessionState::Stopped));
        assert!(sessions.wake(&old.id).await.is_err());
        assert!(sessions.dir.join(format!("{}.host.json", old.id)).exists());
    }

    #[tokio::test]
    async fn closing_an_interrupted_session_keeps_it_as_closed() {
        let (sessions, _dir) = sessions(fake_host());
        interrupted(&sessions, "s", "idle", SystemTime::now());

        let reply = sessions
            .answer(SessionsRequest::Stop { id: "s".into() })
            .await;

        assert_eq!(reply, SessionsReply::Stopped { id: "s".into() });
        let listed = sessions.list().await.unwrap();
        assert_eq!(listed[0].state, Some(SessionState::Stopped));
        assert!(listed[0].closed.is_some());
    }

    #[tokio::test]
    async fn a_running_session_sleeps_when_asked_and_wakes_as_the_same_session() {
        let (sessions, dir) = sessions(fake_host());
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        let id = started.id.clone();

        let reply = sessions
            .answer(SessionsRequest::Sleep { id: id.clone() })
            .await;

        assert_eq!(reply, SessionsReply::Slept { id: id.clone() });
        let listed = sessions.list().await.unwrap();
        assert_eq!(listed[0].state, Some(SessionState::Sleeping));
        assert_eq!(listed[0].closed, None);
        assert_eq!(sessions.wake(&id).await.unwrap().id, id);
        sessions.end(&id, false).await.unwrap();
    }

    #[tokio::test]
    async fn a_session_that_cannot_sleep_now_says_why_and_runs_on() {
        let mut host = fake_host();
        host.push("--refuse-sleep".into());
        let (sessions, dir) = sessions(host);
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();

        let refused = sessions.sleep(&started.id).await.unwrap_err();

        assert!(refused.contains("its agent is working"), "{refused}");
        assert!(sessions.list().await.unwrap()[0].running);
        sessions.end(&started.id, false).await.unwrap();
        let ended = sessions.sleep(&started.id).await.unwrap_err();
        assert!(ended.contains("does not run"), "{ended}");
    }

    #[tokio::test]
    async fn a_closed_session_is_unread_in_no_window() {
        let (sessions, _dir) = sessions(fake_host());
        interrupted(&sessions, "s", "idle", SystemTime::now());
        assert!(sessions.list_for(Some("a")).await.unwrap()[0].unread);

        sessions.close("s").await.unwrap();

        assert!(!sessions.list_for(Some("a")).await.unwrap()[0].unread);
    }

    #[tokio::test]
    async fn a_listed_session_says_whether_the_user_named_it() {
        let (sessions, _dir) = sessions(fake_host());
        for id in ["theirs", "agents"] {
            stopped(&sessions, id, SystemTime::now());
        }

        sessions
            .rename("theirs", "Fix the cart", false)
            .await
            .unwrap();
        sessions
            .name_from_agent("agents", "Fix the cart")
            .await
            .unwrap();

        let listed = sessions.list().await.unwrap();
        let named = |id: &str| listed.iter().find(|one| one.id == id).unwrap();
        assert!(named("theirs").named_by_user);
        assert!(!named("agents").named_by_user);
    }

    #[tokio::test]
    async fn a_closed_session_is_read_once_and_again_only_when_it_changes() {
        let (sessions, _dir) = sessions(fake_host());
        let now = SystemTime::now();
        for id in ["a", "b"] {
            stopped(&sessions, id, now);
        }
        interrupted(&sessions, "lost", "idle", now);
        let first = sessions.list().await.unwrap();
        assert_eq!(sessions.archive.ids(), ["a", "b"]);
        assert_eq!(sessions.list().await.unwrap(), first);

        sessions.rename("a", "Fix the cart", false).await.unwrap();
        let told = serde_json::json!({
            "hello": {"session": "kept"},
            "activity": {"state": "idle", "completed": 1},
        });
        std::fs::write(sessions.dir.join("b.host.json"), told.to_string()).unwrap();

        let listed = sessions.list().await.unwrap();
        let named = |id: &str| listed.iter().find(|one| one.id == id).unwrap();
        assert_eq!(named("a").title.as_deref(), Some("Fix the cart"));
        assert_eq!(named("b").state, Some(SessionState::Suspended));
        assert_eq!(sessions.archive.ids(), ["a"]);

        sessions
            .answer(SessionsRequest::Forget {
                id: "a".into(),
                more: vec![],
            })
            .await;
        assert!(
            sessions
                .list()
                .await
                .unwrap()
                .iter()
                .all(|one| one.id != "a")
        );
        assert!(sessions.archive.ids().is_empty());
    }

    #[tokio::test]
    async fn several_sessions_are_deleted_at_once_but_for_those_that_run() {
        let (sessions, dir) = sessions(fake_host());
        for id in ["a", "b", "c"] {
            stopped(&sessions, id, SystemTime::now());
        }
        let running = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();

        let reply = sessions
            .answer(SessionsRequest::Forget {
                id: "a".into(),
                more: vec![running.id.clone(), "missing".into(), "b".into()],
            })
            .await;

        assert_eq!(
            reply,
            SessionsReply::Forgotten {
                id: "a".into(),
                earlier: vec!["b".into()]
            }
        );
        let mut left: Vec<_> = sessions
            .list()
            .await
            .unwrap()
            .into_iter()
            .map(|one| one.id)
            .collect();
        left.sort();
        let mut kept = vec!["c".to_string(), running.id.clone()];
        kept.sort();
        assert_eq!(left, kept);
        sessions.end(&running.id, false).await.unwrap();
    }

    #[test]
    fn a_host_is_known_gone_only_when_nothing_or_no_one_listens_on_its_socket() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("s.sock");
        assert!(gone(&socket));
        let listener = std::os::unix::net::UnixListener::bind(&socket).unwrap();
        assert!(!gone(&socket));

        // Left by a process that has gone: one closed here may live on in a
        // child another test spawned before this one's socket was marked
        // close-on-exec.
        let stale = dir.path().join("stale.sock");
        let status = std::process::Command::new("perl")
            .args([
                "-MIO::Socket::UNIX",
                "-e",
                "IO::Socket::UNIX->new(Local => $ARGV[0], Listen => 1) or die",
            ])
            .arg(&stale)
            .status()
            .unwrap();
        assert!(status.success());
        assert!(gone(&stale));
        drop(listener);
    }

    #[tokio::test]
    async fn a_host_that_saved_its_handshake_but_has_not_listened_is_still_starting() {
        let mut host = fake_host();
        host.push("--delay-listen".into());
        let (sessions, dir) = sessions(host);
        let cwd = workspace(&dir);
        let (started, ()) = tokio::join!(sessions.start(&cwd, "claude", None), async {
            tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    if std::fs::read_dir(&sessions.dir)
                        .unwrap()
                        .flatten()
                        .any(|entry| entry.file_name().to_string_lossy().ends_with(".host.json"))
                    {
                        break;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
            assert_eq!(
                sessions.list().await.unwrap()[0].state,
                Some(SessionState::Starting)
            );
        });
        let session = started.unwrap();
        sessions.release(&session.id).await.unwrap();
    }

    #[tokio::test]
    async fn each_window_keeps_unread_completions_and_an_acknowledgment_cannot_read_a_future_turn()
    {
        let (sessions, _dir) = sessions(fake_host());
        stopped(&sessions, "s", SystemTime::now());
        let metadata = sessions.dir.join("s.host.json");
        let save = |completed| {
            std::fs::write(&metadata, serde_json::json!({"hello":{"session":"kept"},"activity":{"state":"idle","completed":completed}}).to_string()).unwrap()
        };
        save(7);
        let listed = sessions.list_for(Some("a")).await.unwrap();
        assert!(listed[0].unread);
        assert_eq!(listed[0].state, Some(SessionState::Suspended));
        sessions.seen("s", "a", u64::MAX).await.unwrap();
        assert!(!sessions.list_for(Some("a")).await.unwrap()[0].unread);
        assert!(sessions.list_for(Some("b")).await.unwrap()[0].unread);
        save(11);
        sessions.seen("s", "a", 7).await.unwrap();
        assert!(sessions.list_for(Some("a")).await.unwrap()[0].unread);
    }

    #[tokio::test]
    async fn a_running_session_tells_what_its_last_turn_left_and_an_ended_one_does_not() {
        let (sessions, dir) = sessions(fake_host());
        let left = serde_json::json!({"hello":{"session":"kept"},"activity":{"state":"idle","completed":7,"background":true,"ending":"asked"}}).to_string();
        let running = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        stopped(&sessions, "ended", SystemTime::now());
        for id in [running.id.as_str(), "ended"] {
            std::fs::write(sessions.dir.join(format!("{id}.host.json")), &left).unwrap();
        }
        let listed = sessions.list().await.unwrap();
        let told = |id: &str| {
            let session = listed.iter().find(|one| one.id == id).unwrap();
            (session.background, session.ending)
        };
        assert_eq!(told(&running.id), (true, Some(TurnEnding::Asked)));
        assert_eq!(told("ended"), (false, None));
        sessions.release(&running.id).await.unwrap();
    }

    #[tokio::test]
    async fn an_interrupted_session_receiving_an_image_is_not_closed() {
        let (sessions, _dir) = sessions(fake_host());
        interrupted(&sessions, "old", "idle", SystemTime::now() - 40 * DAY);
        std::fs::write(sessions.dir.join("old.blobs/upload.tmp"), "").unwrap();

        let closed = sessions.close_idle(30 * DAY).await.unwrap();

        assert!(closed.is_empty());
    }

    #[tokio::test]
    async fn a_running_session_stays_however_long_it_was_idle() {
        let (sessions, dir) = sessions(fake_host());
        let session = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();

        let closed = sessions.close_idle(Duration::ZERO).await.unwrap();

        assert!(closed.is_empty());
        assert!(sessions.dir.join(format!("{}.json", session.id)).exists());
    }

    pub(super) fn workspace(dir: &TempDir) -> String {
        let workspace = dir.path().join("workspace");
        std::fs::create_dir_all(&workspace).unwrap();
        workspace.display().to_string()
    }

    #[tokio::test]
    async fn a_host_is_told_its_agent_on_its_standard_input_and_not_on_its_command_line() {
        let (mut sessions, dir) = sessions(fake_host());
        let codex = agent(serde_json::json!({
            "id": "codex", "kind": "codex", "home": "/accounts/Work account",
            "program": "/opt/codex", "args": ["--verbose"], "env": { "OPENAI_API_KEY": "private" },
            "defaults": { "model": "gpt-5" }
        }));
        sessions.agents.insert("codex".into(), codex.clone());
        let cwd = workspace(&dir);

        let session = sessions.start(&cwd, "codex", None).await.unwrap();

        let socket = sessions.dir.join(format!("{}.sock", session.id));
        assert_eq!(told(&socket).agent, codex);
        let args = std::fs::read_to_string(format!("{}.args", socket.display())).unwrap();
        for private in [
            "/accounts/Work account",
            "/opt/codex",
            "--verbose",
            "private",
        ] {
            assert!(!args.contains(private), "{args}");
        }
    }

    #[tokio::test]
    async fn a_started_session_is_running_and_its_host_is_told_what_to_run_and_where() {
        let (sessions, dir) = sessions(fake_host());
        let cwd = workspace(&dir);

        let session = sessions.start(&cwd, "claude", None).await.unwrap();

        assert!(session.running);
        assert_eq!(
            (session.cwd.as_str(), session.agent.as_str()),
            (cwd.as_str(), "claude")
        );
        let socket = sessions.dir.join(format!("{}.sock", session.id));
        let args: Vec<String> =
            serde_json::from_slice(&std::fs::read(format!("{}.args", socket.display())).unwrap())
                .unwrap();
        let log = sessions.dir.join(format!("{}.jsonl", session.id));
        assert_eq!(
            args,
            [
                "--socket",
                &socket.display().to_string(),
                "--log",
                &log.display().to_string(),
                "--cwd",
                &cwd,
                "--max-entry",
                "4096",
                "--startup-stdin",
            ]
        );
        assert_eq!(told(&socket).agent, sessions.agents["claude"]);
    }

    #[tokio::test]
    async fn the_list_holds_each_started_session_in_the_order_they_started() {
        let (sessions, dir) = sessions(fake_host());
        let cwd = workspace(&dir);
        let first = sessions.start(&cwd, "claude", None).await.unwrap();
        let second = sessions.start(&cwd, "claude", None).await.unwrap();

        let list = sessions.list().await.unwrap();

        assert_eq!(list, vec![first, second]);
    }

    #[tokio::test]
    async fn a_session_whose_host_is_gone_is_listed_as_not_running() {
        let (sessions, dir) = sessions(fake_host());
        let session = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        std::fs::remove_file(sessions.dir.join(format!("{}.sock", session.id))).unwrap();

        let list = sessions.list().await.unwrap();

        assert!(!list[0].running);
    }

    #[tokio::test]
    async fn a_released_session_is_named_as_its_agent_names_it_and_stays_listed_as_released() {
        let (sessions, dir) = sessions(fake_host());
        let cwd = workspace(&dir);
        let session = sessions.start(&cwd, "claude", None).await.unwrap();

        let released = sessions
            .answer(SessionsRequest::Release {
                id: session.id.clone(),
            })
            .await;

        assert_eq!(
            released,
            SessionsReply::Released {
                agent: "claude".into(),
                cwd,
                session: format!("agent-session-{}", session.id),
            }
        );
        let record: Record = serde_json::from_slice(
            &std::fs::read(sessions.dir.join(format!("{}.json", session.id))).unwrap(),
        )
        .unwrap();
        assert!(
            !group_runs(record.pid.unwrap()),
            "released while a process of the session still runs"
        );
        let list = sessions.list().await.unwrap();
        assert!(!list[0].running);
        assert!(list[0].released);
    }

    #[tokio::test]
    async fn closing_a_session_ends_what_its_agent_left_running_outside_the_host_s_group() {
        let mut command = fake_host();
        command.push("--detached-shell".into());
        let (sessions, dir) = sessions(command);
        let session = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        let shell =
            std::fs::read_to_string(sessions.dir.join(format!("{}.sock.shell", session.id)))
                .unwrap();
        let started: Vec<u32> = shell
            .split_whitespace()
            .map(|pid| pid.parse().unwrap())
            .collect();
        let running = || {
            let table = adroit_processes::snapshot().unwrap();
            started
                .iter()
                .copied()
                .filter(|pid| table.iter().any(|one| one.pid == *pid))
                .collect::<Vec<_>>()
        };
        assert_eq!(started.len(), 2);
        assert_eq!(running(), started);

        sessions.close(&session.id).await.unwrap();

        assert_eq!(running(), Vec::<u32>::new());
    }

    #[tokio::test]
    async fn a_session_whose_host_s_process_is_not_recorded_is_not_released_and_runs_on() {
        let (sessions, dir) = sessions(fake_host());
        let session = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        let json = sessions.dir.join(format!("{}.json", session.id));
        let mut record: Record = serde_json::from_slice(&std::fs::read(&json).unwrap()).unwrap();
        record.pid = None;
        std::fs::write(&json, serde_json::to_vec(&record).unwrap()).unwrap();

        let released = sessions
            .answer(SessionsRequest::Release {
                id: session.id.clone(),
            })
            .await;

        assert!(matches!(released, SessionsReply::Refused { .. }));
        assert!(sessions.list().await.unwrap()[0].running);
    }

    #[tokio::test]
    async fn a_session_that_is_not_running_is_not_released() {
        let (sessions, _dir) = sessions(fake_host());
        stopped(&sessions, "s1", SystemTime::now());

        let released = sessions
            .answer(SessionsRequest::Release { id: "s1".into() })
            .await;

        assert!(matches!(released, SessionsReply::Refused { .. }));
        assert!(!sessions.list().await.unwrap()[0].released);
    }

    #[tokio::test]
    async fn an_id_that_names_no_session_is_not_released() {
        let (sessions, _dir) = sessions(fake_host());

        for id in ["missing", "../outside", ""] {
            let released = sessions
                .answer(SessionsRequest::Release { id: id.into() })
                .await;
            assert_eq!(
                released,
                SessionsReply::Refused {
                    reason: format!("there is no session {id}")
                }
            );
        }
    }

    #[tokio::test]
    async fn an_agent_the_settings_do_not_name_is_refused() {
        let (sessions, dir) = sessions(fake_host());

        let refusal = sessions
            .start(&workspace(&dir), "nobody", None)
            .await
            .unwrap_err();

        assert!(refusal.contains("nobody"), "{refusal}");
        assert_eq!(sessions.list().await.unwrap(), vec![]);
    }

    #[tokio::test]
    async fn a_workspace_that_is_relative_or_not_a_directory_is_refused() {
        let (sessions, dir) = sessions(fake_host());
        let file = dir.path().join("file");
        std::fs::write(&file, "").unwrap();

        for cwd in [
            "relative".to_string(),
            dir.path().join("missing").display().to_string(),
            file.display().to_string(),
        ] {
            assert!(sessions.start(&cwd, "claude", None).await.is_err(), "{cwd}");
        }
        assert_eq!(sessions.list().await.unwrap(), vec![]);
    }

    #[tokio::test]
    async fn a_host_that_fails_to_start_is_refused_with_what_it_said_and_leaves_no_session() {
        let failing = vec![
            "perl".into(),
            "-e".into(),
            "print STDERR qq(the agent is not installed\\n); exit 1".into(),
            "--".into(),
        ];
        let (sessions, dir) = sessions(failing);

        let refusal = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap_err();

        assert!(refusal.contains("the agent is not installed"), "{refusal}");
        assert_eq!(sessions.list().await.unwrap(), vec![]);
    }

    #[tokio::test]
    async fn a_start_whose_agent_waits_for_a_sign_in_says_so() {
        let signed_out = vec![
            "perl".into(),
            "-e".into(),
            "print STDERR qq(signed out\\n); exit 77".into(),
            "--".into(),
        ];
        let (sessions, dir) = sessions(signed_out);

        let reply = sessions
            .answer(SessionsRequest::Start {
                cwd: workspace(&dir),
                agent: "claude".into(),
                resume: None,
                worktree: None,
                from: None,
                config_options: vec![],
                options_cwd: None,
                profile_revision: None,
            })
            .await;

        let SessionsReply::SignInRequired { reason } = reply else {
            panic!("{reply:?}");
        };
        assert!(reason.contains("signed out"), "{reason}");
    }

    #[tokio::test]
    async fn forgetting_a_continued_conversation_takes_the_sessions_it_went_on_from() {
        let (sessions, _dir) = sessions(fake_host());
        let long_ago = SystemTime::now() - 40 * DAY;
        for (id, from) in [
            ("a1", None),
            ("a2", Some("a1")),
            ("a3", Some("a2")),
            ("other", None),
        ] {
            stopped(&sessions, id, long_ago);
            crate::codes::assign(&sessions.dir, id, from).unwrap();
        }

        let forgotten = sessions.forget_ended("a2", &[]).await.unwrap();
        assert_eq!(forgotten, ("a2".into(), vec!["a1".into()]));

        let left: Vec<_> = sessions
            .list()
            .await
            .unwrap()
            .into_iter()
            .map(|session| session.id)
            .collect();
        assert_eq!(left, ["a3", "other"]);
    }

    #[tokio::test]
    async fn a_sleeping_session_is_forgotten_and_no_input_wakes_it() {
        let (sessions, dir) = sessions(fake_host());
        let old = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        parked(&sessions, &old).await;
        let state = sessions.list().await.unwrap()[0].state;
        assert_eq!(state, Some(SessionState::Sleeping));

        let forgotten = sessions.forget_ended(&old.id, &[]).await.unwrap();

        assert_eq!(forgotten, (old.id.clone(), vec![]));
        assert_eq!(sessions.list().await.unwrap(), []);
        assert!(sessions.wake(&old.id).await.is_err());
        assert!(!sessions.dir.join(format!("{}.jsonl", old.id)).exists());
    }

    #[tokio::test]
    async fn a_session_whose_host_is_still_going_to_sleep_is_forgotten_once_it_ended() {
        let (sessions, dir) = sessions(fake_host());
        let old = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        let mut record = parked(&sessions, &old).await;
        let mut host = tokio::process::Command::new("sleep")
            .arg("60")
            .process_group(0)
            .spawn()
            .unwrap();
        record.pid = host.id();
        record.pid_identity = Some(crate::process::identity(host.id().unwrap()).unwrap());
        write_record(&sessions.dir.join(format!("{}.json", old.id)), &record).unwrap();
        let state = sessions.list().await.unwrap()[0].state;
        assert_eq!(state, Some(SessionState::Sleeping));

        let (forgotten, ()) = tokio::join!(sessions.forget_ended(&old.id, &[]), async {
            tokio::time::sleep(Duration::from_millis(200)).await;
            assert!(sessions.dir.join(format!("{}.json", old.id)).exists());
            host.kill().await.unwrap();
        });

        assert_eq!(forgotten.unwrap(), (old.id.clone(), vec![]));
        assert_eq!(sessions.list().await.unwrap(), []);
    }

    #[tokio::test]
    async fn a_running_session_is_not_forgotten() {
        let (sessions, dir) = sessions(fake_host());
        let running = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();

        let refused = sessions.forget_ended(&running.id, &[]).await.unwrap_err();

        assert!(refused.contains("still runs"), "{refused}");
        assert!(sessions.list().await.unwrap()[0].running);
        sessions.end(&running.id, false).await.unwrap();
    }

    #[tokio::test]
    async fn a_session_woken_before_its_sleep_is_given_up_keeps_running() {
        let (sessions, dir) = sessions(fake_host());
        let running = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();

        let refused = sessions.end_sleeping(&running.id).await.unwrap_err();

        assert!(refused.contains("still runs"), "{refused}");
        assert!(sessions.list().await.unwrap()[0].running);
        sessions.end(&running.id, false).await.unwrap();
    }

    #[tokio::test]
    async fn a_record_gone_while_the_list_is_read_leaves_the_others_listed() {
        let (sessions, _dir) = sessions(fake_host());
        stopped(&sessions, "kept", SystemTime::now());
        // The folder still names it, and reading it finds nothing, as when a
        // session is forgotten between the two.
        std::os::unix::fs::symlink("gone", sessions.dir.join("forgotten.json")).unwrap();

        let left: Vec<_> = sessions
            .list()
            .await
            .unwrap()
            .into_iter()
            .map(|session| session.id)
            .collect();
        assert_eq!(left, ["kept"]);
    }

    #[tokio::test]
    async fn a_folder_outlives_the_last_session_that_worked_in_it() {
        let (sessions, dir) = sessions(fake_host());
        let cwd = workspace(&dir);
        stopped(&sessions, "old", SystemTime::now() - 40 * DAY);
        let path = sessions.dir.join("old.json");
        let mut record: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        record["cwd"] = cwd.clone().into();
        std::fs::write(&path, record.to_string()).unwrap();

        let reply = sessions
            .answer(SessionsRequest::Forget {
                id: "old".into(),
                more: vec![],
            })
            .await;
        assert_eq!(
            reply,
            SessionsReply::Forgotten {
                id: "old".into(),
                earlier: vec![]
            }
        );

        let SessionsReply::Sessions {
            sessions: listed,
            folders,
        } = sessions.answer(SessionsRequest::List).await
        else {
            panic!("no list");
        };
        assert_eq!(listed, []);
        assert_eq!(folders[0].path, cwd);
        assert!(!folders[0].hidden);

        sessions
            .answer(SessionsRequest::HideFolder { path: cwd.clone() })
            .await;
        let SessionsReply::Sessions { folders, .. } = sessions.answer(SessionsRequest::List).await
        else {
            panic!("no list");
        };
        assert_eq!(folders[0].path, cwd);
        assert!(folders[0].hidden);
    }

    #[tokio::test]
    async fn a_worktree_is_deleted_only_once_no_session_runs_in_it() {
        let (mut sessions, dir) = sessions(fake_host());
        let made = Arc::new(Made::default());
        sessions.worktrees = made.clone();
        let cwd = workspace(&dir);
        let SessionsReply::Started { session } = sessions
            .answer(SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: cwd.clone(),
                agent: "claude".into(),
                resume: None,
                worktree: None,
                from: None,
            })
            .await
        else {
            panic!("not started");
        };
        let delete = || sessions.answer(SessionsRequest::DeleteWorktree { path: cwd.clone() });

        assert!(matches!(delete().await, SessionsReply::Refused { .. }));
        assert!(made.deleted.lock().unwrap().is_empty());

        sessions
            .answer(SessionsRequest::Stop { id: session.id })
            .await;
        assert_eq!(
            delete().await,
            SessionsReply::WorktreeDeleted { path: cwd.clone() }
        );
        assert_eq!(*made.deleted.lock().unwrap(), [cwd]);
    }

    #[tokio::test]
    async fn a_worktree_is_kept_while_a_session_in_it_is_still_starting() {
        let (mut sessions, dir) = sessions(Vec::new());
        let gives_up = dir.path().join("gives-up");
        sessions.host = [
            "perl",
            "-e",
            "select undef, undef, undef, 0.02 until -e $ARGV[0];",
            &gives_up.display().to_string(),
        ]
        .map(String::from)
        .into();
        let made = Arc::new(Made::default());
        sessions.worktrees = made.clone();
        let cwd = workspace(&dir);
        let starting = tokio::spawn({
            let (sessions, cwd) = (sessions.clone(), cwd.clone());
            async move { sessions.start(&cwd, "claude", None).await }
        });
        while sessions.list().await.unwrap().is_empty() {
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        let delete = || sessions.answer(SessionsRequest::DeleteWorktree { path: cwd.clone() });

        let refused = delete().await;

        assert!(!starting.is_finished());
        assert!(
            matches!(refused, SessionsReply::Refused { .. }),
            "{refused:?}"
        );
        assert!(made.deleted.lock().unwrap().is_empty());
        std::fs::write(&gives_up, "").unwrap();
        starting.await.unwrap().unwrap_err();
        assert_eq!(
            delete().await,
            SessionsReply::WorktreeDeleted { path: cwd.clone() }
        );
    }

    /// Takes a while to delete a worktree, and says when it has begun.
    #[derive(Default)]
    struct Slow {
        begun: tokio::sync::Notify,
        ends: tokio::sync::Notify,
    }

    impl Worktrees for Slow {
        fn create<'a>(
            &'a self,
            _: &'a str,
            _: &'a str,
            _: Option<&'a Fetched>,
        ) -> crate::worktrees::Boxed<'a, Result<String, String>> {
            unreachable!("no worktree is made here")
        }

        fn delete<'a>(&'a self, path: &'a str) -> crate::worktrees::Boxed<'a, Result<(), String>> {
            Box::pin(async move {
                self.begun.notify_one();
                self.ends.notified().await;
                std::fs::remove_dir(path).map_err(|error| error.to_string())
            })
        }

        fn remove<'a>(&'a self, _: &'a str) -> crate::worktrees::Boxed<'a, Result<(), String>> {
            unreachable!("no worktree is taken back here")
        }
    }

    #[tokio::test]
    async fn no_session_starts_or_wakes_in_a_worktree_being_deleted() {
        for sleeps in [false, true] {
            let (mut sessions, dir) = sessions(fake_host());
            let slow = Arc::new(Slow::default());
            sessions.worktrees = slow.clone();
            let cwd = workspace(&dir);
            let asleep = if sleeps {
                let session = sessions
                    .start(&cwd, "claude", Some("kept-1"))
                    .await
                    .unwrap();
                parked(&sessions, &session).await;
                Some(session.id)
            } else {
                None
            };
            let deleting = tokio::spawn({
                let (sessions, path) = (sessions.clone(), cwd.clone());
                async move {
                    sessions
                        .answer(SessionsRequest::DeleteWorktree { path })
                        .await
                }
            });
            slow.begun.notified().await;
            let starting = tokio::spawn({
                let (sessions, cwd) = (sessions.clone(), cwd.clone());
                async move {
                    match asleep {
                        Some(id) => sessions.wake(&id).await,
                        None => sessions.start(&cwd, "claude", None).await,
                    }
                }
            });
            tokio::time::sleep(Duration::from_millis(300)).await;
            slow.ends.notify_one();

            assert_eq!(
                deleting.await.unwrap(),
                SessionsReply::WorktreeDeleted { path: cwd }
            );
            let started = starting.await.unwrap();
            assert!(started.is_err(), "{sleeps}: {started:?}");
        }
    }

    #[tokio::test]
    async fn requests_on_the_stream_are_answered_with_the_same_outcomes() {
        let (sessions, dir) = sessions(fake_host());
        let cwd = workspace(&dir);

        let started = sessions
            .answer(SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd,
                agent: "claude".into(),
                resume: None,
                worktree: None,
                from: None,
            })
            .await;
        let SessionsReply::Started { session } = started else {
            panic!("expected started, got {started:?}");
        };
        assert_eq!(
            sessions.answer(SessionsRequest::List).await,
            SessionsReply::Sessions {
                folders: vec![adroit_protocol::sessions::WorkedFolder {
                    path: session.cwd.clone(),
                    workspace: session.workspace.clone(),
                    agent: session.agent.clone(),
                    started: session.started,
                    hidden: false,
                }],
                sessions: vec![session],
            }
        );
        let refused = sessions
            .answer(SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: "relative".into(),
                agent: "claude".into(),
                resume: None,
                worktree: None,
                from: None,
            })
            .await;
        assert!(matches!(refused, SessionsReply::Refused { .. }));
    }

    /// Worktrees made beside the folder they are asked for, and those taken
    /// back.
    #[derive(Default)]
    pub(super) struct Made {
        pub(super) removed: std::sync::Mutex<Vec<String>>,
        /// What this one made, which it knows no longer once started anew.
        pub(super) made: std::sync::Mutex<Vec<String>>,
        /// Whether what it made is no longer as it was.
        pub(super) changed: bool,
        /// Holds up the making of a worktree.
        pub(super) held: Option<Held>,
        pub(super) deleted: std::sync::Mutex<Vec<String>>,
    }

    #[derive(Default)]
    pub(super) struct Held {
        pub(super) begun: tokio::sync::Notify,
        pub(super) ends: tokio::sync::Notify,
    }

    impl Worktrees for Made {
        fn create<'a>(
            &'a self,
            cwd: &'a str,
            name: &'a str,
            from: Option<&'a Fetched>,
        ) -> crate::worktrees::Boxed<'a, Result<String, String>> {
            Box::pin(async move {
                let on = match from {
                    Some(Fetched::Reference { reference, .. }) => format!("@{reference}"),
                    Some(Fetched::Branch { branch, .. }) => format!("@{branch}"),
                    Some(Fetched::Revision { revision }) => format!("@{revision}"),
                    None => String::new(),
                };
                let made = format!("{cwd}-{}{}", name.replace(' ', "-"), on.replace('/', "-"));
                if let Some(held) = &self.held {
                    held.begun.notify_one();
                    held.ends.notified().await;
                }
                std::fs::create_dir(&made).map_err(|e| e.to_string())?;
                self.made.lock().unwrap().push(made.clone());
                Ok(made)
            })
        }

        fn delete<'a>(&'a self, path: &'a str) -> crate::worktrees::Boxed<'a, Result<(), String>> {
            Box::pin(async move {
                self.deleted.lock().unwrap().push(path.into());
                Ok(())
            })
        }

        fn remove<'a>(&'a self, path: &'a str) -> crate::worktrees::Boxed<'a, Result<(), String>> {
            Box::pin(async move {
                if !self.made.lock().unwrap().iter().any(|made| made == path) {
                    return Err(format!("no worktree was made at {path}"));
                }
                if self.changed {
                    return Err("files in it were changed".into());
                }
                self.removed.lock().unwrap().push(path.into());
                Ok(())
            })
        }

        fn receipt<'a>(
            &'a self,
            path: &'a str,
        ) -> crate::worktrees::Boxed<'a, Option<serde_json::Value>> {
            Box::pin(async move { Some(path.into()) })
        }

        fn take_back<'a>(
            &'a self,
            receipt: &'a serde_json::Value,
        ) -> crate::worktrees::Boxed<'a, Result<(), String>> {
            Box::pin(async move {
                if self.changed {
                    return Err("files in it were changed".into());
                }
                let path = receipt.as_str().unwrap().into();
                self.removed.lock().unwrap().push(path);
                Ok(())
            })
        }
    }

    #[tokio::test]
    async fn a_session_asked_to_start_in_a_new_worktree_works_in_it() {
        let (sessions, dir) = sessions(fake_host());
        let cwd = workspace(&dir);

        let started = sessions
            .answer(SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: cwd.clone(),
                agent: "claude".into(),
                resume: None,
                worktree: Some("fix login".into()),
                from: None,
            })
            .await;

        let SessionsReply::Started { session } = started else {
            panic!("expected started, got {started:?}");
        };
        assert_eq!(session.cwd, format!("{cwd}-fix-login"));
    }

    #[tokio::test]
    async fn a_session_s_new_worktree_is_made_on_what_it_asked_to_be_fetched() {
        let (sessions, dir) = sessions(fake_host());
        let cwd = workspace(&dir);

        let started = sessions
            .answer(SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: cwd.clone(),
                agent: "claude".into(),
                resume: None,
                worktree: Some("pr-12".into()),
                from: Some(Fetched::Reference {
                    remote: "origin".into(),
                    reference: "refs/pull/12/head".into(),
                }),
            })
            .await;

        let SessionsReply::Started { session } = started else {
            panic!("expected started, got {started:?}");
        };
        assert_eq!(session.cwd, format!("{cwd}-pr-12@refs-pull-12-head"));
    }

    #[tokio::test]
    async fn a_worktree_changed_before_its_session_failed_to_start_stays_and_its_place_is_told() {
        let (mut sessions, dir) = sessions(fake_host());
        sessions.worktrees = Arc::new(Made {
            changed: true,
            ..Made::default()
        });
        let cwd = workspace(&dir);

        let refused = sessions
            .start_in_worktree(&cwd, "fix", None, "nobody", None)
            .await
            .unwrap_err();

        assert!(refused.contains(&format!("{cwd}-fix")), "{refused}");
    }

    #[tokio::test]
    async fn a_worktree_changed_while_its_conversation_goes_on_elsewhere_stays_and_its_place_is_told()
     {
        let (mut sessions, dir) = sessions(fake_host());
        sessions.worktrees = Arc::new(Made {
            changed: true,
            ..Made::default()
        });
        let cwd = workspace(&dir);
        let running = sessions.start(&cwd, "claude", None).await.unwrap();
        let conversation = format!("agent-session-{}", running.id);

        let refused = sessions
            .start_in_worktree(&cwd, "fix", None, "claude", Some(&conversation))
            .await
            .unwrap_err();

        assert!(refused.contains(&format!("{cwd}-fix")), "{refused}");
        assert_eq!(sessions.list().await.unwrap().len(), 1);
        sessions.close(&running.id).await.unwrap();
    }

    #[tokio::test]
    async fn a_worktree_made_for_a_session_that_does_not_start_is_taken_back() {
        let (mut sessions, dir) = sessions(fake_host());
        let made = Arc::new(Made::default());
        sessions.worktrees = made.clone();
        let cwd = workspace(&dir);

        let refused = sessions
            .answer(SessionsRequest::Start {
                options_cwd: None,
                profile_revision: None,
                config_options: Vec::new(),
                cwd: cwd.clone(),
                agent: "nobody".into(),
                resume: None,
                worktree: Some("fix login".into()),
                from: None,
            })
            .await;

        assert!(
            matches!(refused, SessionsReply::Refused { .. }),
            "{refused:?}"
        );
        assert_eq!(*made.removed.lock().unwrap(), [format!("{cwd}-fix-login")]);
    }

    #[tokio::test]
    async fn a_sleep_marker_does_not_release_a_host_that_still_runs() {
        let (sessions, dir) = sessions(fake_host());
        let old = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        let record: Record = serde_json::from_slice(
            &std::fs::read(sessions.dir.join(format!("{}.json", old.id))).unwrap(),
        )
        .unwrap();
        let native = sleeping::native(&sessions.dir, &old.id).unwrap();
        let marker = sessions.dir.join(format!("{}.sleeping.json", old.id));
        std::fs::write(
            &marker,
            serde_json::to_vec(&adroit_protocol::session::host::Sleeping {
                version: 1,
                session: native,
                through: 0,
                instance: record.host_instance.clone().unwrap(),
            })
            .unwrap(),
        )
        .unwrap();
        std::fs::write(
            sessions.dir.join(format!("{}.checkpoint.json", old.id)),
            "{}",
        )
        .unwrap();
        let release =
            tokio::time::timeout(Duration::from_millis(100), sessions.end(&old.id, true)).await;
        let retained: Record = serde_json::from_slice(
            &std::fs::read(sessions.dir.join(format!("{}.json", old.id))).unwrap(),
        )
        .unwrap();
        std::fs::remove_file(marker).unwrap();
        sessions.end(&old.id, false).await.unwrap();
        assert!(
            release.is_err(),
            "release must wait for the original launch to end"
        );
        assert!(!retained.released);
    }

    pub(super) async fn parked(sessions: &Sessions, old: &Session) -> Record {
        sessions.end(&old.id, false).await.unwrap();
        let path = sessions.dir.join(format!("{}.json", old.id));
        let mut record: Record = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        record.stopped = false;
        write_record(&path, &record).unwrap();
        std::fs::write(
            sessions.dir.join(format!("{}.sleeping.json", old.id)),
            serde_json::to_vec(&adroit_protocol::session::host::Sleeping {
                version: 1,
                session: sleeping::native(&sessions.dir, &old.id).unwrap(),
                through: 0,
                instance: record.host_instance.clone().unwrap(),
            })
            .unwrap(),
        )
        .unwrap();
        std::fs::write(
            sessions.dir.join(format!("{}.checkpoint.json", old.id)),
            "{}",
        )
        .unwrap();
        File::create(sessions.dir.join(format!("{}.lease", old.id))).unwrap();
        record
    }

    #[tokio::test]
    async fn a_replacement_that_sleeps_before_readiness_keeps_its_new_checkpoint() {
        let (mut sessions, dir) = sessions(fake_host());
        let old = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        let prior = parked(&sessions, &old).await;
        sessions.host.push("--sleep-at-once".into());
        let woke = sessions.wake(&old.id).await.unwrap();
        let current: Record = serde_json::from_slice(
            &std::fs::read(sessions.dir.join(format!("{}.json", old.id))).unwrap(),
        )
        .unwrap();
        assert_eq!(woke.id, old.id);
        assert_eq!(woke.code, old.code);
        assert_eq!(woke.state, Some(SessionState::Sleeping));
        assert_ne!(current.host_instance, prior.host_instance);
        assert!(sleeping::kept(&sessions.dir, &current).is_some());
        assert!(
            !sessions
                .dir
                .join(format!("{}.waking.json", old.id))
                .exists()
        );
        sessions.end(&old.id, false).await.unwrap();
    }

    #[tokio::test]
    async fn waking_keeps_the_record_and_code_and_rotates_the_launch_credential() {
        let (mut sessions, dir) = sessions(fake_host());
        let old = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        let path = sessions.dir.join(format!("{}.json", old.id));
        let before: Record = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        let record = parked(&sessions, &old).await;
        let native = sleeping::native(&sessions.dir, &old.id).unwrap();
        let socket = sessions.socket(&old.id);
        assert!(gone(&socket));
        let _ = std::fs::remove_file(&socket);
        drop(std::os::unix::net::UnixListener::bind(&socket).unwrap());
        let mut interrupted = record.clone();
        interrupted.host_instance = Some("interrupted-wake".into());
        interrupted.pid = None;
        interrupted.pid_identity = Some("missing".into());
        interrupted.host_started = Some(0);
        let journal =
            serde_json::json!({"version":1,"prior":record,"replacement":"interrupted-wake"});
        std::fs::write(
            sessions.dir.join(format!("{}.waking.json", old.id)),
            journal.to_string(),
        )
        .unwrap();
        let mut interrupted = serde_json::to_value(interrupted).unwrap();
        interrupted["launch_barrier"] = serde_json::json!(true);
        write_record(&path, &interrupted).unwrap();
        sessions.agents.clear();
        assert!(
            sessions.is_sleeping(&old.id),
            "an interrupted wake retains its recovery path"
        );
        assert!(sessions.close_idle(DAY).await.unwrap().is_empty());
        sessions.host.push("--bind-before-ready".into());
        let waking = tokio::time::timeout(Duration::from_millis(250), sessions.wake(&old.id)).await;
        assert!(
            waking.is_err(),
            "the caller leaves while restoration is still starting: {waking:?}"
        );
        std::fs::write(sessions.dir.join(format!("{}.sock.ready", old.id)), "").unwrap();
        let woke = sessions.wake(&old.id).await.unwrap();
        let after: Record = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        sessions.end(&old.id, false).await.unwrap();
        assert_eq!(woke.id, old.id);
        assert_eq!(woke.code, old.code);
        assert_eq!(woke.started, old.started);
        assert_eq!(sessions.list().await.unwrap().len(), 1);
        assert_ne!(before.mcp_secret, after.mcp_secret);
        assert_ne!(before.host_instance, after.host_instance);
        assert_eq!(before.launch, after.launch);
        assert!(
            !sessions
                .dir
                .join(format!("{}.sleeping.json", old.id))
                .exists()
        );
        let args: Vec<String> = serde_json::from_slice(
            &std::fs::read(sessions.dir.join(format!("{}.sock.args", old.id))).unwrap(),
        )
        .unwrap();
        assert!(
            args.windows(2)
                .any(|args| args == ["--resume", native.as_str()])
        );
        assert!(args.iter().any(|arg| arg == "--checkpoint"));
    }

    #[tokio::test]
    async fn continuing_a_conversation_keeps_its_launch_when_the_named_agent_changes() {
        let (mut sessions, dir) = sessions(fake_host());
        let cwd = workspace(&dir);
        let old = sessions.start(&cwd, "claude", None).await.unwrap();
        sessions.end(&old.id, false).await.unwrap();
        sessions.agents.clear();

        let continued = sessions.resume(&old.id, &[]).await.unwrap();
        let args: Vec<String> = serde_json::from_slice(
            &std::fs::read(sessions.dir.join(format!("{}.sock.args", continued.id))).unwrap(),
        )
        .unwrap();
        sessions.end(&continued.id, false).await.unwrap();
        assert!(args.iter().any(|arg| arg == "--resume"));
        let socket = sessions.dir.join(format!("{}.sock", continued.id));
        assert_eq!(
            told(&socket).agent.kind,
            adroit_chat::Kind::Acp {
                command: vec!["claude-acp".into(), "--flag".into()]
            }
        );
        assert_eq!(continued.agent, "claude");
    }

    #[tokio::test]
    async fn an_older_conversation_without_launch_settings_uses_the_named_agent() {
        let (mut sessions, dir) = sessions(fake_host());
        let cwd = workspace(&dir);
        let old = sessions.start(&cwd, "claude", None).await.unwrap();
        sessions.end(&old.id, false).await.unwrap();
        let path = sessions.dir.join(format!("{}.json", old.id));
        let mut record: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        record.as_object_mut().unwrap().remove("launch");
        std::fs::write(&path, serde_json::to_vec(&record).unwrap()).unwrap();
        let replacement = agent(serde_json::json!({
            "id": "claude", "kind": "acp", "command": ["replacement-acp"]
        }));
        sessions.agents.insert("claude".into(), replacement.clone());
        let continued = sessions.resume(&old.id, &[]).await.unwrap();
        let socket = sessions.dir.join(format!("{}.sock", continued.id));
        let startup = told(&socket);
        sessions.end(&continued.id, false).await.unwrap();
        assert_eq!(startup.agent, replacement);
    }

    #[tokio::test]
    async fn the_agents_are_named_as_the_settings_name_them() {
        let (mut sessions, _dir) = sessions(fake_host());
        sessions.agents.insert(
            "codex".into(),
            adroit_chat::Agent::by_itself("codex").unwrap(),
        );

        assert_eq!(
            sessions.answer(SessionsRequest::Agents).await,
            SessionsReply::Agents {
                agents: vec!["claude".into(), "codex".into()],
                labels: [
                    ("claude".to_string(), "ACP agent".to_string()),
                    ("codex".to_string(), "Codex".to_string()),
                ]
                .into(),
                default: Some("claude".into()),
            }
        );
    }

    #[test]
    fn a_session_starts_with_the_settings_default_else_claude_else_the_first_agent() {
        let (mut sessions, _dir) = sessions(fake_host());
        let by_itself = |id: &str| adroit_chat::Agent::by_itself(id).unwrap();
        for id in ["codex", "antigravity"] {
            sessions.agents.insert(id.into(), by_itself(id));
        }

        assert_eq!(sessions.default_agent(), Some("claude"));
        sessions.default_profile = Some("codex".into());
        assert_eq!(sessions.default_agent(), Some("codex"));
        sessions.default_profile = None;
        sessions.agents.remove("claude");
        assert_eq!(sessions.default_agent(), Some("antigravity"));
        sessions.agents.clear();
        assert_eq!(sessions.default_agent(), None);
    }

    #[tokio::test]
    async fn a_bound_socket_is_not_ready_until_the_host_answers_and_has_saved_its_identity() {
        let mut command = fake_host();
        command.push("--bind-before-ready".into());
        let (sessions, dir) = sessions(command);
        let cwd = workspace(&dir);
        let (started, ()) = tokio::join!(sessions.start(&cwd, "claude", None), async {
            let socket = tokio::time::timeout(Duration::from_secs(5), async {
                loop {
                    if let Some(socket) = std::fs::read_dir(&sessions.dir)
                        .unwrap()
                        .flatten()
                        .map(|entry| entry.path())
                        .find(|path| path.extension().is_some_and(|ext| ext == "sock"))
                    {
                        break socket;
                    }
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
            let listed = sessions.list().await.unwrap();
            std::fs::write(format!("{}.ready", socket.display()), "").unwrap();
            assert_eq!(listed[0].state, Some(SessionState::Starting));
        });
        let started = started.unwrap();
        assert!(started.running);
        sessions.end(&started.id, false).await.unwrap();
    }

    #[tokio::test]
    async fn waiting_to_connect_to_a_full_host_socket_is_bounded_too() {
        use std::os::fd::AsRawFd;
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("full.sock");
        let listener = tokio::net::UnixListener::bind(&socket).unwrap();
        assert_eq!(unsafe { libc::listen(listener.as_raw_fd(), 1) }, 0);
        let mut held = Vec::new();
        let mut full = false;
        for _ in 0..100 {
            match tokio::time::timeout(Duration::from_millis(10), UnixStream::connect(&socket))
                .await
            {
                Ok(Ok(stream)) => held.push(stream),
                Err(_) => {
                    full = true;
                    break;
                }
                // macOS refuses a connection to a listener whose backlog is
                // full, where Linux holds it or says it would block.
                Ok(Err(error))
                    if matches!(
                        error.kind(),
                        io::ErrorKind::WouldBlock | io::ErrorKind::ConnectionRefused
                    ) =>
                {
                    full = true;
                    break;
                }
                Ok(Err(error)) => panic!("connect: {error}"),
            }
        }
        assert!(full);
        assert!(
            !tokio::time::timeout(STATUS + Duration::from_secs(1), ready(&socket))
                .await
                .expect("the readiness query must time out even before connecting")
        );
    }

    #[tokio::test]
    async fn a_host_that_fails_during_startup_does_not_leave_its_child_running() {
        struct Child(u32);
        impl Drop for Child {
            fn drop(&mut self) {
                unsafe {
                    libc::kill(self.0 as libc::pid_t, libc::SIGKILL);
                }
            }
        }
        let files = tempfile::tempdir().unwrap();
        let pid_file = files.path().join("child.pid");
        let failing = vec![
            "perl".into(), "-e".into(),
            r#"my $path = shift; my $child = fork; die "fork" unless defined $child; if (!$child) { sleep 30; exit 0; } open my $out, '>', $path or die $!; print {$out} $child; close $out; print STDERR "restore failed\n"; exit 1;"#.into(),
            "--".into(), pid_file.display().to_string(),
        ];
        let (sessions, dir) = sessions(failing);
        assert!(
            sessions
                .start(&workspace(&dir), "claude", None)
                .await
                .unwrap_err()
                .contains("restore failed")
        );
        let child = Child(std::fs::read_to_string(pid_file).unwrap().parse().unwrap());
        for _ in 0..100 {
            if unsafe { libc::kill(child.0 as libc::pid_t, 0) } != 0 {
                break;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
        assert_ne!(
            unsafe { libc::kill(child.0 as libc::pid_t, 0) },
            0,
            "the failed host's child is still running"
        );
        assert!(sessions.list().await.unwrap().is_empty());
    }
    #[tokio::test]
    async fn selected_options_do_not_disappear_when_a_retained_conversation_is_sleeping() {
        let (sessions, dir) = sessions(fake_host());
        let cwd = workspace(&dir);
        let old = sessions.start(&cwd, "claude", None).await.unwrap();
        parked(&sessions, &old).await;
        let native = sleeping::native(&sessions.dir, &old.id).unwrap();
        let answer = sessions
            .start_with_options(
                &cwd,
                "claude",
                Some(&native),
                &[serde_json::json!({"configId":"model", "type":"id", "value":"chosen"})],
            )
            .await;
        let unchanged = sessions.is_sleeping(&old.id);
        sessions.end(&old.id, false).await.unwrap();
        assert!(
            answer.is_err(),
            "changed options must not be silently lost: {answer:?}"
        );
        assert!(
            unchanged,
            "a refused changed resume must leave the checkpoint asleep"
        );
    }
    #[tokio::test]
    async fn continuing_a_sleeping_session_with_settings_is_refused_rather_than_waking_it_as_it_was()
     {
        let (sessions, dir) = sessions(fake_host());
        let cwd = workspace(&dir);
        let old = sessions.start(&cwd, "claude", None).await.unwrap();
        parked(&sessions, &old).await;
        let answer = sessions
            .resume(
                &old.id,
                &[serde_json::json!({"configId":"model", "type":"id", "value":"chosen"})],
            )
            .await;
        let unchanged = sessions.is_sleeping(&old.id);
        sessions.end(&old.id, false).await.unwrap();
        assert!(
            answer.is_err(),
            "settings must not be silently lost: {answer:?}"
        );
        assert!(
            unchanged,
            "a refused continue must leave the session asleep"
        );
    }
    #[tokio::test]
    async fn continuing_a_sleeping_session_whose_account_signed_out_asks_for_a_sign_in() {
        let (mut sessions, dir) = sessions(fake_host());
        let old = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        parked(&sessions, &old).await;
        let signed_out = [
            "perl",
            "-e",
            "print STDERR qq(signed out\\n); exit 77",
            "--",
        ];
        sessions.host = signed_out.map(String::from).into();

        let answer = sessions
            .answer(SessionsRequest::Resume {
                id: old.id.clone(),
                config_options: vec![],
            })
            .await;

        let asleep = sessions.is_sleeping(&old.id);
        let _ = sessions.end(&old.id, false).await;
        assert!(
            matches!(&answer, SessionsReply::SignInRequired { reason } if reason.contains("signed out")),
            "{answer:?}"
        );
        assert!(asleep, "it can be continued once signed in");
    }

    #[tokio::test]
    async fn a_session_names_the_revision_of_the_profile_it_started_with() {
        let (mut sessions, dir) = sessions(fake_host());
        let started_with = crate::profiles::revision("claude", &sessions.agents["claude"]);
        let old = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        let edited = serde_json::json!({"id": "claude", "kind": "acp", "command": ["another"]});
        sessions.agents.insert("claude".into(), agent(edited));

        let listed = sessions.list().await.unwrap();
        sessions.end(&old.id, false).await.unwrap();

        assert_eq!(listed[0].profile_revision.as_ref(), Some(&started_with));
    }

    #[tokio::test]
    async fn a_worktree_that_moved_since_its_options_were_read_is_taken_back_without_starting() {
        let (mut sessions, dir) = sessions(fake_host());
        let made = Arc::new(Made::default());
        sessions.worktrees = made.clone();
        let cwd = workspace(&dir);
        let request = serde_json::from_value(serde_json::json!({
            "op":"start", "cwd":cwd, "agent":"claude", "worktree":"fix",
            "options_cwd":format!("{cwd}-previous"),
            "config_options":[{"configId":"model", "type":"id", "value":"chosen"}],
        }))
        .unwrap();
        let answer = sessions.answer(request).await;
        if let SessionsReply::Started { session } = &answer {
            sessions.end(&session.id, false).await.unwrap();
        }
        assert!(
            matches!(answer, SessionsReply::Refused { .. }),
            "a different query context must not be ignored: {answer:?}"
        );
        assert_eq!(*made.removed.lock().unwrap(), [format!("{cwd}-fix")]);
        assert!(sessions.list().await.unwrap().is_empty());
    }
}

/// A launch credential as a Link identity; malformed input is never a key.
pub fn mcp_identity(secret: &str) -> Option<adroit_link::Identity> {
    let mut bytes = [0; 32];
    hex::decode_to_slice(secret, &mut bytes).ok()?;
    Some(adroit_link::Identity::from_secret(bytes))
}

/// Replaces a complete record atomically, readable only by its owner.
fn write_record(path: &Path, record: &impl Serialize) -> io::Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
    serde_json::to_writer(&mut file, record)?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod credential_tests {
    use super::*;

    #[tokio::test]
    async fn a_managed_host_waits_for_its_exact_kernel_identity_before_admission() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s1.json");
        let mut record: Record = serde_json::from_value(serde_json::json!({
            "id":"s1", "cwd":"/work", "agent":"fake", "started":1,
            "launch_barrier":true, "host_instance":"launch",
        }))
        .unwrap();
        write_record(&path, &record).unwrap();
        assert!(
            tokio::time::timeout(
                Duration::from_millis(50),
                await_launch_record(&path, "launch")
            )
            .await
            .is_err()
        );
        record.pid = Some(std::process::id());
        record.pid_identity = Some("a-reused-pid".into());
        write_record(&path, &record).unwrap();
        assert!(await_launch_record(&path, "launch").await.is_err());
        record.pid_identity = Some(crate::process::identity(std::process::id()).unwrap());
        write_record(&path, &record).unwrap();
        await_launch_record(&path, "launch").await.unwrap();
        assert!(
            await_launch_record(&path, "a-replaced-launch")
                .await
                .is_err()
        );
    }

    #[test]
    fn a_private_record_is_replaced_whole_and_stays_private() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s1.json");
        std::fs::write(&path, "old").unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o644)).unwrap();
        let mut record: Record = serde_json::from_value(serde_json::json!({
            "id": "s1", "agent": "claude", "cwd": "/w", "started": 0,
        }))
        .unwrap();
        record.mcp_secret = Some(hex::encode(adroit_link::Identity::generate().secret()));
        write_record(&path, &record).unwrap();
        assert_eq!(
            std::fs::metadata(&path).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let read: Record = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(read.mcp_secret, record.mcp_secret);
        assert!(mcp_identity(read.mcp_secret.as_deref().unwrap()).is_some());
        assert!(mcp_identity("").is_none());
        assert!(mcp_identity("s1").is_none());
    }
    #[test]
    fn a_new_host_of_an_old_conversation_is_starting_until_it_answers() {
        let dir = tempfile::tempdir().unwrap();
        let record: Record = serde_json::from_value(serde_json::json!({
            "id":"old", "agent":"claude", "cwd":dir.path(), "started":0,
            "host_started":now(),
        }))
        .unwrap();
        let listed = session(record, Some(HostStatus::default()), dir.path(), None, None);
        assert_eq!(listed.state, Some(SessionState::Starting));
        assert_eq!(
            listed.started, 0,
            "the conversation's creation time is retained"
        );
    }
    #[test]
    fn an_uncommitted_opening_keeps_the_previous_completion_position_in_the_list() {
        let dir = tempfile::tempdir().unwrap();
        let record: Record = serde_json::from_value(
            serde_json::json!({"id":"s", "agent":"claude", "cwd":dir.path(), "started":0}),
        )
        .unwrap();
        std::fs::write(
            dir.path().join("s.host.json"),
            serde_json::json!({"activity":{"state":"idle","completed":9}}).to_string(),
        )
        .unwrap();
        std::fs::write(dir.path().join("s.opening.json"), serde_json::json!({"version":1,"anchor":7,"last":7,"bytes":100,"completed":4,"committed":null}).to_string()).unwrap();
        assert_eq!(session(record, None, dir.path(), None, None).completed, 4);
    }
}
