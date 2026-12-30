//! The session host as a process: the hub behind a Unix socket, with the
//! agent on the other end of its standard input and output.
//!
//! Both sides speak newline-delimited JSON: clients the envelope of
//! `adroit-protocol`, the agent ACP's stdio transport. One task owns the hub
//! and handles every event in the order it arrives, so what every client
//! sees is in one order.

mod native;

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use adroit_chat::{AgentConnection, AgentSpec, Kind};
use adroit_protocol::session::{AcpRevision, SessionRequest, host};
use serde_json::Value;
use tokio::io::{AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::net::{UnixListener, UnixStream};
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot};

use crate::hub::{Hub, Out};
use crate::line::Line;
use crate::log::Log;
use crate::router::ClientId;

pub struct Correspondence {
    pub dir: PathBuf,
    pub code: String,
}

pub struct Config {
    /// Read at handover, including while the supervising server is absent.
    pub requests: Option<Arc<dyn Fn() -> bool + Send + Sync>>,
    /// Machine correspondence shared with the server, bound to this conversation.
    pub correspondence: Option<Correspondence>,
    /// Hold the platform's idle-sleep inhibitors for this host's lifetime.
    pub keep_awake: bool,
    /// Stop after a durable checkpoint and acknowledged relay handoff.
    pub hibernate: bool,
    /// The supervising manager's identity for this launch.
    pub instance: Option<String>,
    /// Retain a private checkpoint after continuous quiescence; disabled without one.
    pub checkpoint_after: Option<std::time::Duration>,
    /// Where clients connect.
    pub socket: PathBuf,
    /// The session's log.
    pub log: PathBuf,
    /// About how many bytes the log keeps.
    pub cap: u64,
    /// The most bytes one message may hold, from a client or from the agent;
    /// [`MAX_ENTRY`] unless set.
    pub max_entry: u64,
    pub agent: AgentSpec,
    /// The directory the agent runs in; the session host's own when `None`.
    pub cwd: Option<PathBuf>,
    /// The session the agent kept to continue; a new one when `None`.
    pub resume: Option<String>,
    /// Opaque ACP values applied on this launch before the first prompt.
    pub config_options: Vec<Value>,
    /// Opaque ACP metadata sent on every opening, including checkpoint resume.
    pub startup_meta: Option<Value>,
    /// A private checkpoint of this session at the current log position.
    pub checkpoint: Option<PathBuf>,
    /// The folder the checkpoint was taken in, when the session was moved to
    /// `cwd` since.
    pub checkpoint_cwd: Option<PathBuf>,
    /// The revision of ACP the agent speaks, named to every client.
    pub acp: AcpRevision,
    /// The MCP servers the agent is given for the session, as ACP's
    /// `McpServer`s.
    pub mcp_servers: Vec<serde_json::Value>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum End {
    Ended,
    Sleeping,
}

/// How many bytes may pass between the host and an adapter inside it before
/// the writer waits, as a pipe to a program holds.
const IN_PROCESS: usize = 64 << 10;

/// What runs the agent: dropping it stops the agent.
enum Running {
    Program(tokio::process::Child),
    Adapter(tokio::task::JoinHandle<()>),
}

impl Running {
    /// Stops the agent and waits until it has ended.
    async fn stop(mut self) {
        match &mut self {
            Self::Program(child) => {
                let _ = child.kill().await;
            }
            Self::Adapter(task) => {
                task.abort();
                let _ = task.await;
            }
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        if let Self::Adapter(task) = self {
            task.abort();
        }
    }
}

type AgentIn = Box<dyn AsyncWrite + Send + Unpin>;
type AgentOut = Box<dyn AsyncRead + Send + Unpin>;

/// Starts the agent, and the two ends of the ACP it speaks.
fn start(agent: AgentSpec, cwd: Option<&Path>) -> io::Result<(AgentIn, AgentOut, Running)> {
    if !matches!(agent.agent.kind, Kind::Acp { .. }) {
        return Ok(in_process(agent.connection()));
    }
    // adroit-chat connects to an ACP program with no working folder of its
    // own, and changing the process's would move every host one process
    // runs; the program, arguments and environment are still adroit-chat's.
    let invocation = agent.terminal_invocation()?;
    if invocation.program.as_os_str().is_empty() {
        return Err(io::Error::other("no agent program to run"));
    }
    let mut program = Command::new(&invocation.program);
    if let Some(cwd) = cwd {
        program.current_dir(cwd);
    }
    let mut program = program
        .args(&invocation.args)
        .envs(&agent.agent.env)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .kill_on_drop(true)
        .spawn()?;
    let agent_in = Box::new(program.stdin.take().expect("piped"));
    let agent_out = Box::new(program.stdout.take().expect("piped"));
    Ok((agent_in, agent_out, Running::Program(program)))
}

fn in_process(agent: AgentConnection) -> (AgentIn, AgentOut, Running) {
    use acp_adapter::acp::ConnectTo;
    use tokio_util::compat::{TokioAsyncReadCompatExt, TokioAsyncWriteCompatExt};

    let (host, adapter_end) = tokio::io::duplex(IN_PROCESS);
    let (host_read, host_write) = tokio::io::split(host);
    let (adapter_read, adapter_write) = tokio::io::split(adapter_end);
    let task = tokio::spawn(async move {
        let streams =
            acp_adapter::acp::ByteStreams::new(adapter_write.compat_write(), adapter_read.compat());
        // Its end closes as it returns, which ends the session; what it
        // said is all the host has to tell why.
        if let Err(e) = agent.connect_to(streams).await {
            eprintln!("acp-adapter ended: {e}");
        }
    });
    (
        Box::new(host_write),
        Box::new(host_read),
        Running::Adapter(task),
    )
}

/// The most bytes one message may hold unless set otherwise. The largest
/// request a Claude model takes is 32 MB, so a tool result larger than this
/// could not go back to a model as it is anyway.
pub const MAX_ENTRY: u64 = 32 << 20;

enum Event {
    Connected(Outbox, oneshot::Sender<ClientId>),
    Request(ClientId, SessionRequest),
    Control(ClientId, host::Request),
    Gone(ClientId),
    Agent(Value),
    AgentEnded,
    /// A progress row should be shown anew.
    Progress(String),
    AgentUnwritable(io::Error),
    AgentTooLarge,
    Tick,
}

/// The sessions `agent` kept that worked in `cwd`, as ACP's `session/list`
/// names them; the agent is stopped once it has said.
pub async fn kept(agent: AgentSpec, cwd: &Path) -> io::Result<Vec<serde_json::Value>> {
    let (mut agent_in, agent_out, _running) = start(agent, Some(cwd))?;
    let max_entry = usize::try_from(MAX_ENTRY).unwrap_or(usize::MAX);
    let mut agent_out = crate::line::Lines::new(BufReader::new(agent_out), max_entry);
    crate::handshake::kept(&mut agent_in, &mut agent_out, cwd).await
}

/// Read the agent's opaque startup snapshot and stop the probe afterward.
pub async fn options(
    agent: AgentSpec,
    cwd: &Path,
    resume: Option<&str>,
) -> io::Result<Option<Value>> {
    options_with_meta(agent, cwd, resume, None).await
}

/// Probe native options under an opaque setup context without a conversation.
pub async fn options_with_meta(
    agent: AgentSpec,
    cwd: &Path,
    resume: Option<&str>,
    meta: Option<&Value>,
) -> io::Result<Option<Value>> {
    if !cwd.is_absolute() {
        return Err(io::Error::other("the options folder must be absolute"));
    }
    let mut directory = None;
    for parent in cwd.ancestors() {
        match std::fs::metadata(parent) {
            Ok(metadata) if metadata.is_dir() => {
                directory = Some(parent);
                break;
            }
            Ok(_) => return Err(io::Error::other("the options folder is not a directory")),
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    let directory =
        directory.ok_or_else(|| io::Error::other("the options folder has no existing parent"))?;
    let (mut input, output, running) = start(agent, Some(directory))?;
    let mut output = crate::line::Lines::new(
        BufReader::new(output),
        usize::try_from(MAX_ENTRY).unwrap_or(usize::MAX),
    );
    let result = tokio::time::timeout(
        std::time::Duration::from_secs(30),
        crate::handshake::options_with_meta(&mut input, &mut output, cwd, resume, meta),
    )
    .await
    .unwrap_or_else(|_| {
        Err(io::Error::other(
            "the agent did not report its options in time",
        ))
    });
    running.stop().await;
    result
}

/// The lock a running host holds on its session's log. It is let go by
/// unlocking rather than by closing the file: a process being started holds a
/// copy of every open file until it runs its program, and the lock with it.
struct Lease(std::fs::File);

impl Lease {
    fn take(path: &Path) -> io::Result<Self> {
        use std::os::unix::fs::OpenOptionsExt;
        let file = std::fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .mode(0o600)
            .open(path)?;
        file.try_lock()
            .map_err(|_| io::Error::other("a host already holds this session log"))?;
        Ok(Self(file))
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

/// Runs the session until its agent ends or a client stops it; the agent is
/// stopped with it.
pub async fn run(config: Config) -> io::Result<End> {
    let _lease = Lease::take(&config.log.with_extension("lease"))?;
    let correspondence = config
        .correspondence
        .as_ref()
        .map(|config| {
            adroit_delegation::Inbox::open(
                &config.dir,
                &config.code,
                &uuid::Uuid::new_v4().simple().to_string(),
                now(),
            )
        })
        .transpose()?;
    let _awake = config.keep_awake.then(crate::awake::Awake::take);
    let instance = config
        .instance
        .clone()
        .unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
    let sleeping_path = config.log.with_extension("sleeping.json");
    let metadata = config.log.with_extension("host.json");
    let checkpoint_path = config.log.with_extension("checkpoint.json");
    let mut log = Log::open(config.log, config.cap)?;
    let checkpoint = config
        .checkpoint
        .as_deref()
        .map(crate::checkpoint::Checkpoint::read)
        .transpose()?;
    if let Some(checkpoint) = &checkpoint {
        checkpoint.validate_log(config.resume.as_deref(), &log)?;
    }

    let mut saved_metadata = if checkpoint.is_some() {
        match std::fs::read(&metadata) {
            Ok(bytes) => serde_json::from_slice::<Value>(&bytes)?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => serde_json::json!({}),
            Err(error) => return Err(error),
        }
    } else {
        serde_json::json!({})
    };
    if !saved_metadata.is_object() {
        return Err(io::Error::other("the saved host metadata is not an object"));
    }
    if checkpoint.is_some()
        && saved_metadata["hello"]["session"].as_str() != config.resume.as_deref()
    {
        return Err(io::Error::other(
            "the saved host identity does not match the checkpoint",
        ));
    }
    let completed = log.retained_completed(
        saved_metadata["activity"]["completed"]
            .as_u64()
            .unwrap_or(0),
    );
    // A socket's path appears when it is bound, before it listens, and a
    // client that connects in between is refused. So it is bound under a
    // name no client looks for, no longer than its own as a socket's path is
    // short, and moved into place once it listens; the move also replaces a
    // socket left behind by a host that is gone.
    let binding = config.socket.with_extension("bind");
    let _ = std::fs::remove_file(&binding);
    let listener = UnixListener::bind(&binding)?;
    std::fs::rename(&binding, &config.socket)?;
    // Gone with the host however it ends, so a socket on disk means a host
    // that listens.
    let _unlink = Unlink(config.socket.clone());

    let defaults = config.agent.agent.defaults.clone();
    let (mut agent_in, agent_out, running) = start(config.agent, config.cwd.as_deref())?;
    let max_entry = usize::try_from(config.max_entry).unwrap_or(usize::MAX);
    let mut agent_out = crate::line::Lines::new(BufReader::new(agent_out), max_entry);

    // The session is opened before any client is let in, so every client
    // finds it open; a host whose agent opens none ends, saying why.
    let cwd = match &config.cwd {
        Some(cwd) => std::path::absolute(cwd)?,
        None => std::env::current_dir()?,
    };
    let checkpoint_cwd = config
        .checkpoint_cwd
        .as_deref()
        .map(std::path::absolute)
        .transpose()?;
    let opened = crate::handshake::open_with_startup(
        &mut agent_in,
        &mut agent_out,
        &cwd,
        config.resume.as_deref(),
        &config.mcp_servers,
        crate::handshake::Startup {
            checkpoint: checkpoint.as_ref().map(|checkpoint| checkpoint.token()),
            checkpoint_cwd: checkpoint_cwd.as_deref(),
            options: &config.config_options,
            meta: config.startup_meta.as_ref(),
            defaults: Some(&defaults),
        },
    )
    .await?;
    saved_metadata["hello"] =
        serde_json::to_value(adroit_protocol::session::SessionReply::Hello {
            acp: config.acp.clone(),
            session: opened.session.clone(),
            read_only: false,
            progress: true,
            asks: true,
            notices: correspondence.is_some()
                && (config.acp.protocol != 2
                    || opened.initialized["_meta"]["acpAdapter"]["idle"] == 1),
            relays: correspondence.is_some()
                && (config.acp.protocol != 2
                    || opened.initialized["_meta"]["acpAdapter"]["idle"] == 1),
            requests: correspondence.is_some()
                && (config.acp.protocol != 2
                    || opened.initialized["_meta"]["acpAdapter"]["idle"] == 1),
            correspondence: correspondence.is_some()
                && (config.acp.protocol != 2
                    || opened.initialized["_meta"]["acpAdapter"]["idle"] == 1),
        })?;
    saved_metadata["initialized"] = opened.initialized.clone();
    saved_metadata["instance"] = instance.clone().into();
    crate::metadata::write(&metadata, &saved_metadata)?;
    let anchor = checkpoint
        .as_ref()
        .map_or(log.last(), |checkpoint| checkpoint.position());
    log.begin_opening(anchor, completed)?;
    let checkpoints =
        opened.initialized["_meta"]["acpAdapter"]["checkpoint"] == 1 && config.acp.protocol == 2;
    let native_tui =
        opened.initialized["_meta"]["acpAdapter"]["tui"] == 1 && config.acp.protocol == 2;
    let mut hub = Hub::new(log, config.acp, opened.session, opened.initialized)
        .with_completed(completed)
        .with_ending(
            serde_json::from_value(saved_metadata["activity"]["ending"].clone()).unwrap_or(None),
        )
        .with_cancelled(saved_metadata["activity"]["cancelled"].as_u64());
    if checkpoint.is_some() {
        hub = hub.with_rest();
    }
    for acp in opened.early {
        let _ = crate::metadata::remember_title(&metadata, &acp);
        hub.from_agent(acp, now())?;
    }

    crate::metadata::remember_activity(&metadata, &hub.activity())?;
    hub.commit_opening()?;
    if let Some(correspondence) = correspondence {
        hub = hub.with_inbox(correspondence)?;
    }
    hub = hub.with_requests(config.requests);

    let mut rows = crate::progress::Rows::new(crate::progress::SILENCE);
    let served: io::Result<End> = async {
        let (events, mut inbox) = mpsc::unbounded_channel();
        tokio::spawn(read_agent(agent_out, events.clone()));
        // Written apart from the events, so an agent that stops reading holds up
        // no client, nor a client's stop.
        // Room for the largest message and then some.
        let backlog_max = config.max_entry.saturating_mul(2);
        let (to_agent, backlog) = {
            let (to_agent, queued) = mpsc::unbounded_channel();
            let backlog = Arc::new(AtomicU64::new(0));
            tokio::spawn(write_agent(
                agent_in,
                queued,
                backlog.clone(),
                events.clone(),
            ));
            (to_agent, backlog)
        };
        // Room for a replay of the whole log and what follows it; a client
        // further behind than that is let go, to catch up from the log.
        let limit = config.cap.saturating_mul(2);
        tokio::spawn(accept(listener, events.clone(), limit, max_entry));

        let mut clients: HashMap<ClientId, Outbox> = HashMap::new();
        let mut managed = HashMap::<ClientId, Managed>::new();
        let mut idle = crate::idle::Idle::new(config.checkpoint_after.unwrap_or(std::time::Duration::MAX));
        let mut preparing: Option<crate::idle::Preparing> = None;
        let mut native: Option<native::Native> = None;
        let mut epoch = 0u64;
        let mut retained = None;
        // Who asked for the sleep being prepared; until it ends, the host
        // parks as though it hibernated.
        let mut asked_to_sleep: Option<ClientId> = None;
        // Set while the session is to sleep once its turn is over.
        let mut sleep_planned: Option<crate::idle::Idle> = None;
        let mut ticks = tokio::time::interval(std::time::Duration::from_millis(100));
        loop {
            if preparing.is_none()
                && let Some(asker) = asked_to_sleep.take()
            {
                private(&mut clients, asker, host::Reply::SleepRefused {
                    reason: "the session cannot sleep now: it was given input or did not settle in time".into(),
                })?;
            }
            let event = tokio::select! {
                event = inbox.recv() => match event { Some(event) => event, None => break },
                _ = ticks.tick(), if (config.checkpoint_after.is_some() && checkpoints) || native.is_some() || preparing.is_some() || asked_to_sleep.is_some() || sleep_planned.is_some() || hub.has_queued() || hub.correspondence() => Event::Tick,
            };
            if matches!(event, Event::Tick) {
                hub.refresh_inbox(now())?;
            }
            let client = match &event {
                Event::Request(client, _) | Event::Control(client, _) => Some(*client),
                _ => None,
            };
            if client.is_some_and(|client| !clients.contains_key(&client)) {
                continue;
            }
            let mut accepted = None;
            let out = match event {
                Event::Connected(sender, id) => {
                    let client = hub.connect();
                    clients.insert(client, sender);
                    // Once ready, input is refused rather than waited for, so only a
                    // relay attaching has a boundary left to reach.
                    if let Some(native) = native.as_mut().filter(|native| !native.ready) {
                        native.fences.join(client);
                    }
                    if let Some(preparing) = &mut preparing {
                        preparing.fences.join(client);
                    }
                    let _ = id.send(client);
                    continue;
                }
                Event::Gone(client) => {
                    clients.remove(&client);
                    managed.remove(&client);
                    if asked_to_sleep == Some(client) {
                        asked_to_sleep = None;
                        resume_input(&mut preparing, &mut clients)?;
                    }
                    if native.as_ref().is_some_and(|native| native.owner == client) {
                        native::cancel(&mut native, &mut clients, None)?;
                    } else if let Some(native) = &mut native {
                        native.fences.left(client);
                        native.paused.remove(&client);
                    }
                    if let Some(preparing) = &mut preparing {
                        preparing.fences.left(client);
                        preparing.paused.remove(&client);
                    }
                    hub.disconnect(client);
                    hub.withdraw_asks(Some(client), now())?
                }
                Event::Request(client, request) => {
                    if managed.contains_key(&client) {
                        clients.remove(&client);
                        hub.disconnect(client);
                        continue;
                    }
                    if !matches!(request, SessionRequest::Status | SessionRequest::Earlier { .. } | SessionRequest::Standing { .. } | SessionRequest::Subscribe { .. } | SessionRequest::Stop)
                        && !native::input(&mut native, &mut clients, client)? {
                        hub.disconnect(client);
                        continue;
                    }
                    if !matches!(request, SessionRequest::Status | SessionRequest::Earlier { .. } | SessionRequest::Standing { .. }) {
                        idle.input();
                        resume_input(&mut preparing, &mut clients)?;
                    }
                    if prompts(&request) {
                        sleep_planned = None;
                    }
                    hub.from_client(client, request, now())?
                }
                Event::Control(client, host::Request::NativeTui) => {
                    if !native_tui || native.is_some() || managed.contains_key(&client)
                        || !hub.checkpoint_candidate() || backlog.load(Ordering::Acquire) != 0
                        || clients.keys().any(|other| managed.get(other).is_some_and(|relay| !relay.fence)) {
                        native::refuse(&mut clients, client, "the session cannot prepare a native continuation now")?;
                        continue;
                    }
                    resume_input(&mut preparing, &mut clients)?;
                    idle.input();
                    epoch = epoch.checked_add(1).ok_or_else(|| io::Error::other("too many input boundaries"))?;
                    let mut preparation = native::Native::new(client, epoch, hub.position());
                    for other in clients.keys().copied().filter(|other| *other != client).collect::<Vec<_>>() {
                        if managed.contains_key(&other) {
                            preparation.join(other, &mut clients)?;
                        } else {
                            // It understands no pause, and is heard until it leaves:
                            // whoever asks how the session is connects like this.
                            preparation.fences.join(other);
                        }
                    }
                    native = Some(preparation);
                    continue;
                }
                Event::Control(client, host::Request::AwaitUser { withdrawn }) => {
                    let reply = match (hub.await_user(!withdrawn), withdrawn) {
                        (false, _) => host::Reply::AwaitUserRefused { reason: "no turn is under way".into() },
                        (true, true) => host::Reply::AwaitWithdrawn,
                        (true, false) => host::Reply::AwaitsUser,
                    };
                    private(&mut clients, client, reply)?;
                    continue;
                }
                Event::Control(client, host::Request::Ask { title, description }) => {
                    hub.ask(client, &title, &description, now())?
                }
                Event::Control(client, host::Request::Progress { title, file, total }) => {
                    let events = events.clone();
                    match rows.start(&title, file, total, move |id| events.send(Event::Progress(id)).is_ok()) {
                        Ok((shown, update)) => {
                            private(&mut clients, client, host::Reply::Progress(shown))?;
                            hub.show_progress(update, now())?
                        }
                        Err(reason) => {
                            private(&mut clients, client, host::Reply::ProgressRefused { reason })?;
                            continue;
                        }
                    }
                }
                Event::Progress(id) => {
                    let Some(update) = rows.show(&id) else { continue };
                    hub.show_progress(update, now())?
                }
                Event::Control(client, host::Request::Sleep { after_turn: true }) if !managed.contains_key(&client) => {
                    let refusal = if !checkpoints {
                        Some("its agent cannot keep its place while asleep")
                    } else if native.is_some() {
                        Some("it is being continued in a terminal")
                    } else {
                        hub.planned_sleep_refusal()
                    };
                    let reply = if let Some(reason) = refusal {
                        host::Reply::SleepRefused { reason: format!("the session cannot sleep after this turn: {reason}") }
                    } else {
                        sleep_planned = Some(crate::idle::Idle::new(crate::idle::SETTLED));
                        host::Reply::SleepPlanned
                    };
                    private(&mut clients, client, reply)?;
                    continue;
                }
                Event::Control(client, host::Request::Sleep { .. }) => {
                    if managed.contains_key(&client) {
                        clients.remove(&client);
                        managed.remove(&client);
                        hub.disconnect(client);
                        continue;
                    }
                    let refusal = if !checkpoints {
                        Some("its agent cannot keep its place while asleep")
                    } else if native.is_some() {
                        Some("it is being continued in a terminal")
                    } else if asked_to_sleep.is_some() {
                        Some("it is already going to sleep")
                    } else if let Some(reason) = hub.sleep_refusal() {
                        Some(reason)
                    } else if backlog.load(Ordering::Acquire) != 0 {
                        Some("its agent has not yet taken all its input")
                    } else if clients.keys().any(|other| managed.get(other).is_some_and(|relay| !relay.fence || !relay.handoff)) {
                        Some("a connection that cannot follow it to sleep is open")
                    } else {
                        None
                    };
                    if let Some(reason) = refusal {
                        private(&mut clients, client, host::Reply::SleepRefused { reason: format!("the session cannot sleep now: {reason}") })?;
                        continue;
                    }
                    resume_input(&mut preparing, &mut clients)?;
                    idle.input();
                    epoch = epoch.checked_add(1).ok_or_else(|| io::Error::other("too many input boundaries"))?;
                    let instant = std::time::Instant::now();
                    let mut preparation = crate::idle::Preparing::new(epoch, instant + std::time::Duration::from_secs(15), true);
                    for other in clients.keys().copied().filter(|other| *other != client).collect::<Vec<_>>() {
                        // A connection that is no relay understands no pause, and
                        // is waited for until it leaves.
                        preparation.fences.join(other);
                        if managed.contains_key(&other) {
                            preparation.paused.insert(other);
                            private(&mut clients, other, host::Reply::Pause { epoch })?;
                        }
                    }
                    preparing = Some(preparation);
                    asked_to_sleep = Some(client);
                    continue;
                }
                Event::Control(client, host::Request::CommitNativeTui { epoch: boundary }) => {
                    let instant = std::time::Instant::now();
                    // The backlog is not asked: once ready it can hold only our
                    // own request, which the agent may answer before its writer
                    // has counted it as written.
                    if native.as_ref().is_some_and(|native| native.owner == client && native.ready
                        && native.fences.epoch == boundary && native.fences.ready(instant)
                        && native.unchanged(&hub)) {
                        let mut activity = hub.activity();
                        activity.state = adroit_protocol::sessions::SessionState::Stopped;
                        crate::metadata::remember_activity(&metadata, &activity)?;
                        private(&mut clients, client, host::Reply::NativeTuiCommitted { epoch: boundary })?;
                        clients.get(&client).ok_or_else(|| io::Error::other("the native controller disconnected before commit"))?.drain().await?;
                        return Ok(End::Ended);
                    }
                    if native.as_ref().is_some_and(|native| native.owner == client) {
                        native::cancel(&mut native, &mut clients, Some("the native continuation boundary is no longer ready"))?;
                    } else {
                        native::refuse(&mut clients, client, "there is no native continuation for this connection")?;
                    }
                    continue;
                }
                Event::Control(client, host::Request::Attach { version, fence, handoff, from }) => {
                    if version != host::VERSION || managed.contains_key(&client) || (handoff && !fence) || (from.is_some() && !handoff) {
                        clients.remove(&client);
                        hub.disconnect(client);
                        continue;
                    }
                    managed.insert(client, Managed { fence, handoff, accepted: None });
                    if let Some(outbox) = clients.get_mut(&client) {
                        let line = host::reply_line(&host::Reply::Attached {
                            version: host::VERSION,
                            max_entry: config.max_entry,
                            handoff,
                        })?;
                        outbox.sent_at_once(line.len() as u64);
                        outbox.push(line);
                    }
                    if let Some(native) = &mut native {
                        if !fence || native.owner == client {
                            clients.remove(&client);
                            managed.remove(&client);
                            hub.disconnect(client);
                            continue;
                        }
                        native.join(client, &mut clients)?;
                    }
                    if preparing.as_ref().is_some_and(|preparation| preparation.parking) {
                        resume_input(&mut preparing, &mut clients)?;
                    } else if let Some(preparation) = &mut preparing {
                        if fence && (!preparation.sleeps || handoff) {
                            preparation.paused.insert(client);
                            private(&mut clients, client, host::Reply::Pause { epoch: preparation.fences.epoch })?;
                        } else {
                            resume_input(&mut preparing, &mut clients)?;
                        }
                    }
                    if let Some(from) = from {
                        hub.from_client(client, SessionRequest::Subscribe { from }, now())?
                    } else {
                        continue;
                    }
                }
                Event::Control(client, host::Request::Forward { delivery, request }) => {
                    let Some(capabilities) = managed.get_mut(&client) else {
                        clients.remove(&client);
                        hub.disconnect(client);
                        continue;
                    };
                    if capabilities.accepted.is_some_and(|last| delivery <= last) {
                        clients.remove(&client);
                        managed.remove(&client);
                        hub.disconnect(client);
                        continue;
                    }
                    capabilities.accepted = Some(delivery);
                    if !matches!(request, SessionRequest::Status | SessionRequest::Earlier { .. } | SessionRequest::Standing { .. } | SessionRequest::Subscribe { .. } | SessionRequest::Stop)
                        && !native::input(&mut native, &mut clients, client)? {
                        managed.remove(&client);
                        hub.disconnect(client);
                        continue;
                    }
                    if !matches!(request, SessionRequest::Status | SessionRequest::Earlier { .. } | SessionRequest::Standing { .. }) {
                        idle.input();
                        resume_input(&mut preparing, &mut clients)?;
                    }
                    if prompts(&request) {
                        sleep_planned = None;
                    }
                    accepted = Some((client, delivery));
                    hub.from_client(client, request, now())?
                }
                Event::Control(client, host::Request::Fence { epoch: boundary }) => {
                    if managed.get(&client).is_some_and(|capabilities| capabilities.fence) && boundary <= epoch {
                        if let Some(native) = &mut native {
                            native.fences.reached(client, boundary);
                        }
                        // Pause and in-flight input can cross; the eventual fence
                        // still belongs to this connection after cancellation.
                        if let Some(preparing) = &mut preparing
                            && !preparing.parking {
                            preparing.fences.reached(client, boundary);
                        }
                    } else {
                        clients.remove(&client);
                        managed.remove(&client);
                        hub.disconnect(client);
                    }
                    continue;
                }
                Event::Control(client, host::Request::Parked { epoch: boundary }) => {
                    if managed.get(&client).is_some_and(|capabilities| capabilities.handoff) && boundary <= epoch {
                        if let Some(preparing) = &mut preparing
                            && preparing.parking
                            && preparing.paused.contains(&client) {
                            preparing.fences.reached(client, boundary);
                        }
                    } else {
                        clients.remove(&client);
                        managed.remove(&client);
                        hub.disconnect(client);
                    }
                    continue;
                }
                Event::Agent(acp) => {
                    if acp.get("method").is_none() && acp["id"].as_str().is_some_and(|id| id.starts_with("adroit-host-native-")) {
                        if let Some(preparation) = &mut native
                            && preparation.requested.as_ref().is_some_and(|id| acp["id"] == *id) {
                            if preparation.unchanged(&hub) && acp["result"]["terminal"].is_object() {
                                preparation.ready = true;
                                private(&mut clients, preparation.owner, host::Reply::NativeTuiReady {
                                    epoch: preparation.fences.epoch,
                                    terminal: host::NativeCommand(acp["result"]["terminal"].clone()),
                                })?;
                            } else {
                                native::cancel(&mut native, &mut clients, Some("the agent could not prepare its native continuation"))?;
                            }
                        }
                        continue;
                    }
                    if acp.get("method").is_none() && acp["id"].as_str().is_some_and(|id| id.starts_with("adroit-host-checkpoint-")) {
                        if let Some(preparation) = &mut preparing
                            && preparation.requested.as_ref().is_some_and(|(id, _)| acp["id"] == *id)
                        {
                            preparation.token = acp["result"]["checkpoint"].as_str().map(str::to_owned);
                            if preparation.token.is_none() {
                                idle.input();
                                resume_input(&mut preparing, &mut clients)?;
                            }
                        }
                        continue;
                    }
                    let _ = crate::metadata::remember_title(&metadata, &acp);
                    let out = agent_update(&mut hub, &mut idle, &mut preparing, &mut clients, acp, now(), std::time::Instant::now())?;
                    if native.as_ref().is_some_and(|native| !native.unchanged(&hub)) {
                        native::cancel(&mut native, &mut clients, Some("the session changed during native preparation"))?;
                    }
                    out
                }
                Event::Tick if hub.queue_due(now()) => hub.poll_queue(now())?,
                Event::Tick => {
                    let instant = std::time::Instant::now();
                    if native.is_some() {
                        if native.as_ref().is_some_and(|native| native.fences.expired(instant) || !native.unchanged(&hub)) {
                            native::cancel(&mut native, &mut clients, Some("the native continuation did not remain ready in time"))?;
                        } else if let Some(native) = &mut native
                            && native.fences.ready(instant) && native.requested.is_none()
                            && backlog.load(Ordering::Acquire) == 0 {
                            let id = format!("adroit-host-native-{}", native.fences.epoch);
                            let line = adroit_protocol::session::line(&serde_json::json!({"jsonrpc":"2.0","id":id,"method":"_acp-adapter/session/tui","params":{"sessionId":hub.native_session()}}))?;
                            backlog.fetch_add(line.len() as u64, Ordering::AcqRel);
                            let _ = to_agent.send(line);
                            native.requested = Some(id);
                        }
                        continue;
                    }
                    let candidate = checkpoint_quiescent(&hub, preparing.as_ref(), backlog.load(Ordering::Acquire));
                    let mut due = idle.observe(candidate, instant);
                    if preparing.as_ref().is_some_and(|preparation| preparation.fences.expired(instant)
                        || !candidate
                        || preparation.requested.as_ref().is_some_and(|(_, through)| *through != hub.position())) {
                        idle.input();
                        due = false;
                        resume_input(&mut preparing, &mut clients)?;
                    }
                    if hub.has_queued() || hub.asked() {
                        sleep_planned = None;
                    }
                    let planned = sleep_planned.as_mut().is_some_and(|planned| planned.observe(candidate, instant));
                    let sleeps = (config.hibernate && !hub.asked()) || planned;
                    if preparing.is_none() && (due || planned) && (sleeps || retained != Some(hub.position()))
                        && clients.keys().all(|client| managed.get(client).is_some_and(|capabilities| capabilities.fence && (!sleeps || capabilities.handoff))) {
                        // Tried once: a session disturbed as it goes to sleep
                        // is left to the idle timer.
                        if planned {
                            sleep_planned = None;
                        }
                        epoch = epoch.checked_add(1).ok_or_else(|| io::Error::other("too many input boundaries"))?;
                        let mut preparation = crate::idle::Preparing::new(epoch, instant + std::time::Duration::from_secs(15), sleeps);
                        for &client in clients.keys() {
                            preparation.fences.join(client);
                            preparation.paused.insert(client);
                        }
                        for &client in &preparation.paused {
                            private(&mut clients, client, host::Reply::Pause { epoch })?;
                        }
                        preparing = Some(preparation);
                    }
                    if let Some(preparation) = &mut preparing
                        && preparation.fences.ready(instant)
                    {
                        if preparation.parking {
                            let sleeping = host::Sleeping { version: 1, session: hub.native_session().to_owned(), through: hub.position(), instance: instance.clone() };
                            if sleeping.validate().is_ok() && crate::metadata::write_durable(&sleeping_path, &sleeping).is_ok() {
                                let mut activity = hub.activity();
                                activity.state = adroit_protocol::sessions::SessionState::Sleeping;
                                let _ = crate::metadata::remember_activity(&metadata, &activity);
                                if let Some(asker) = asked_to_sleep {
                                    private(&mut clients, asker, host::Reply::Slept)?;
                                    if let Some(outbox) = clients.get(&asker) {
                                        // The marker is written: the sleep holds whether or not
                                        // the asker reads this.
                                        let _ = outbox.drain().await;
                                    }
                                }
                                return Ok(End::Sleeping);
                            }
                            idle.input();
                            resume_input(&mut preparing, &mut clients)?;
                        } else if preparation.requested.is_none() {
                            let id = format!("adroit-host-checkpoint-{}", preparation.fences.epoch);
                            let request = serde_json::json!({"jsonrpc":"2.0","id":id,"method":"_acp-adapter/session/checkpoint","params":{"sessionId":hub.native_session()}});
                            let line = adroit_protocol::session::line(&request)?;
                            backlog.fetch_add(line.len() as u64, Ordering::AcqRel);
                            let _ = to_agent.send(line);
                            preparation.requested = Some((id, hub.position()));
                        } else if let Some(token) = preparation.token.take() {
                            let saved = crate::checkpoint::Checkpoint::new(hub.native_session().to_owned(), hub.position(), token);
                            if let Ok(saved) = saved
                                && hub.sync().and_then(|()| saved.write(&checkpoint_path)).is_ok() {
                                retained = Some(hub.position());
                                if preparation.sleeps {
                                    preparation.parking = true;
                                    preparation.fences = crate::idle::Fences::new(preparation.fences.epoch, instant + std::time::Duration::from_secs(10));
                                    for &client in clients.keys().filter(|client| Some(**client) != asked_to_sleep) {
                                        preparation.fences.join(client);
                                    }
                                    for &client in &preparation.paused {
                                        private(&mut clients, client, host::Reply::Park { epoch: preparation.fences.epoch, last: hub.position(), accepted: managed.get(&client).and_then(|capabilities| capabilities.accepted) })?;
                                    }
                                    continue;
                                }
                            }
                            idle.input();
                            resume_input(&mut preparing, &mut clients)?;
                        }
                    }
                    continue;
                }
                Event::AgentEnded => return Ok(End::Ended),
                Event::AgentUnwritable(e) => return Err(e),
                Event::AgentTooLarge => return Err(crate::handshake::too_large()),
            };
            let _ = crate::metadata::remember_activity(&metadata, &hub.activity());
            // Whether a client is too far behind is judged once per event, before
            // anything of it is queued, so what one event sends (a whole replay,
            // say) reaches a client that keeps up, however large it is.
            let mut sent: HashMap<ClientId, u64> = HashMap::new();
            for out in out {
                match out {
                    Out::Client(client, reply) => {
                        if let Ok(line) = adroit_protocol::session::line(&reply) {
                            queue(&mut clients, &mut sent, client, line);
                        }
                    }
                    Out::Allowed(client, allowed) => {
                        let reply = match allowed {
                            Some(allowed) => host::Reply::Allowed { allowed },
                            None => host::Reply::AskRefused { reason: "the question was withdrawn before anyone answered it".into() },
                        };
                        private(&mut clients, client, reply)?;
                    }
                    Out::Agent(acp) => {
                        let mut line = serde_json::to_vec(&acp)?;
                        line.push(b'\n');
                        let len = line.len() as u64;
                        // An agent this far behind its input has stopped taking
                        // it; the session ends rather than hold the input.
                        if backlog.fetch_add(len, Ordering::AcqRel) + len > backlog_max {
                            return Err(io::Error::other("the agent takes no more input"));
                        }
                        let _ = to_agent.send(line);
                    }
                    Out::End => {
                        let mut activity = hub.activity();
                        activity.state = adroit_protocol::sessions::SessionState::Stopped;
                        crate::metadata::remember_activity(&metadata, &activity)?;
                        return Ok(End::Ended);
                    }
                }
            }
            if let Some((client, delivery)) = accepted {
                queue(
                    &mut clients,
                    &mut sent,
                    client,
                    host::reply_line(&host::Reply::Accepted { delivery })?,
                );
            }
            for (client, bytes) in sent {
                if let Some(outbox) = clients.get_mut(&client) {
                    outbox.sent_at_once(bytes);
                }
            }
        }
        Ok(End::Ended)
    }
    .await;
    for update in rows.end() {
        let _ = hub.show_progress(update, now());
    }
    // The socket goes only after the agent has ended, so a client that sees
    // it gone may continue the agent's session elsewhere at once.
    running.stop().await;
    served
}

/// Whether `request` gives the agent something new to do.
fn prompts(request: &SessionRequest) -> bool {
    match request {
        SessionRequest::Acp { acp } => acp["method"] == "session/prompt",
        SessionRequest::Enqueue { .. } | SessionRequest::Deliver { .. } => true,
        _ => false,
    }
}

fn checkpoint_quiescent(
    hub: &Hub,
    preparing: Option<&crate::idle::Preparing>,
    backlog: u64,
) -> bool {
    // Once fenced, the only queued write is our own checkpoint request;
    // client input and agent activity cancel that preparation separately.
    hub.checkpoint_candidate()
        && (backlog == 0 || preparing.is_some_and(|preparing| preparing.requested.is_some()))
}

fn agent_update(
    hub: &mut Hub,
    idle: &mut crate::idle::Idle,
    preparing: &mut Option<crate::idle::Preparing>,
    clients: &mut HashMap<ClientId, Outbox>,
    acp: Value,
    at: u64,
    instant: std::time::Instant,
) -> io::Result<Vec<Out>> {
    let out = hub.from_agent(acp, at)?;
    let eligible = hub.checkpoint_candidate();
    idle.observe(eligible, instant);
    if !eligible {
        resume_input(preparing, clients)?;
    }
    Ok(out)
}

fn private(
    clients: &mut HashMap<ClientId, Outbox>,
    client: ClientId,
    reply: host::Reply,
) -> io::Result<()> {
    let mut sent = HashMap::new();
    queue(clients, &mut sent, client, host::reply_line(&reply)?);
    for (client, bytes) in sent {
        if let Some(outbox) = clients.get_mut(&client) {
            outbox.sent_at_once(bytes);
        }
    }
    Ok(())
}

fn resume_input(
    preparing: &mut Option<crate::idle::Preparing>,
    clients: &mut HashMap<ClientId, Outbox>,
) -> io::Result<()> {
    if let Some(preparation) = preparing.take() {
        for client in preparation.paused {
            private(
                clients,
                client,
                host::Reply::Resume {
                    epoch: preparation.fences.epoch,
                },
            )?;
        }
    }
    Ok(())
}

async fn write_agent(
    mut agent_in: AgentIn,
    mut queued: mpsc::UnboundedReceiver<Vec<u8>>,
    backlog: Arc<AtomicU64>,
    events: mpsc::UnboundedSender<Event>,
) {
    while let Some(line) = queued.recv().await {
        let written = agent_in.write_all(&line).await;
        let written = match written {
            Ok(()) => agent_in.flush().await,
            Err(e) => Err(e),
        };
        backlog.fetch_sub(line.len() as u64, Ordering::AcqRel);
        if let Err(e) = written {
            let _ = events.send(Event::AgentUnwritable(e));
            return;
        }
    }
}

async fn read_agent(
    mut lines: crate::line::Lines<BufReader<AgentOut>>,
    events: mpsc::UnboundedSender<Event>,
) {
    while let Ok(Some(line)) = lines.next().await {
        // ACP's stdio transport is one JSON message per line; anything else
        // is not ACP, and the session has no use for it.
        let Line::Whole(line) = line else {
            let _ = events.send(Event::AgentTooLarge);
            return;
        };
        if let Ok(acp) = serde_json::from_slice(&line) {
            let _ = events.send(Event::Agent(acp));
        }
    }
    let _ = events.send(Event::AgentEnded);
}

async fn accept(
    listener: UnixListener,
    events: mpsc::UnboundedSender<Event>,
    limit: u64,
    max_entry: usize,
) {
    while let Ok((stream, _)) = listener.accept().await {
        tokio::spawn(serve(stream, events.clone(), limit, max_entry));
    }
}

struct Managed {
    fence: bool,
    handoff: bool,
    accepted: Option<u64>,
}

/// The replies on their way to one client. Dropping it closes the queue and
/// cuts the client off.
struct Outbox {
    sender: mpsc::UnboundedSender<Vec<u8>>,
    queued: Arc<AtomicU64>,
    /// How many bytes may wait before the client counts as behind: the
    /// outbox's limit over the most it was ever sent at once, so a client
    /// is not cut while it is still taking a replay larger than the limit.
    allowance: u64,
    limit: u64,
    /// Never sent: its being dropped is what tells the connection to end.
    _cut: oneshot::Sender<()>,
}

impl Outbox {
    /// A commit is useful only once its confirmation is fully written. The
    /// actor admits no more input while draining this one controller.
    async fn drain(&self) -> io::Result<()> {
        tokio::time::timeout(DRAIN, async {
            while self.queued.load(Ordering::Acquire) != 0 {
                if self.sender.is_closed() {
                    return Err(io::Error::other(
                        "the native controller stopped taking its commit confirmation",
                    ));
                }
                tokio::time::sleep(std::time::Duration::from_millis(2)).await;
            }
            Ok(())
        })
        .await
        .map_err(|_| io::Error::other("the native commit confirmation did not drain in time"))?
    }

    /// Whether more than its allowance still waits to be written.
    fn behind(&self) -> bool {
        self.queued.load(Ordering::Acquire) > self.allowance
    }

    /// Records that one event sent the client `bytes`.
    fn sent_at_once(&mut self, bytes: u64) {
        self.allowance = self.allowance.max(self.limit.saturating_add(bytes));
    }

    fn push(&self, line: Vec<u8>) {
        self.queued.fetch_add(line.len() as u64, Ordering::AcqRel);
        let _ = self.sender.send(line);
    }
}

/// Judge the queue once per event, so a whole replay and its acknowledgment
/// stay together even when that one event is larger than the normal allowance.
fn queue(
    clients: &mut HashMap<ClientId, Outbox>,
    sent: &mut HashMap<ClientId, u64>,
    client: ClientId,
    line: Vec<u8>,
) {
    if !sent.contains_key(&client) && clients.get(&client).is_some_and(Outbox::behind) {
        clients.remove(&client);
    }
    if let Some(outbox) = clients.get(&client) {
        *sent.entry(client).or_default() += line.len() as u64;
        outbox.push(line);
    }
}

async fn serve(
    stream: UnixStream,
    events: mpsc::UnboundedSender<Event>,
    limit: u64,
    max_entry: usize,
) {
    let (read, mut write) = stream.into_split();
    let (sender, mut replies) = mpsc::unbounded_channel::<Vec<u8>>();
    let queued = Arc::new(AtomicU64::new(0));
    let (cut, cut_off) = oneshot::channel();
    let outbox = Outbox {
        sender,
        queued: queued.clone(),
        allowance: limit,
        limit,
        _cut: cut,
    };
    let (id, client) = oneshot::channel();
    if events.send(Event::Connected(outbox, id)).is_err() {
        return;
    }
    let Ok(client) = client.await else {
        return;
    };
    let mut writer = tokio::spawn(async move {
        while let Some(line) = replies.recv().await {
            if write.write_all(&line).await.is_err() || write.flush().await.is_err() {
                break;
            }
            queued.fetch_sub(line.len() as u64, Ordering::AcqRel);
        }
    });
    let mut lines = crate::line::Lines::new(
        BufReader::new(read),
        max_entry.saturating_add(host::OVERHEAD),
    );
    let read = async {
        loop {
            match lines.next().await {
                Ok(Some(Line::Whole(line))) => {
                    // A line that is not a request ends the connection rather
                    // than being guessed at.
                    let event = if let Ok(control) = serde_json::from_slice::<host::Request>(&line)
                    {
                        if let host::Request::Forward { request, .. } = &control
                            && serde_json::to_vec(request)
                                .map_or(true, |line| line.len() > max_entry)
                        {
                            break false;
                        }
                        Event::Control(client, control)
                    } else if line.len() <= max_entry {
                        let Ok(request) = serde_json::from_slice(&line) else {
                            break false;
                        };
                        Event::Request(client, request)
                    } else {
                        break false;
                    };
                    if events.send(event).is_err() {
                        break false;
                    }
                }
                Ok(Some(Line::TooLong)) => break false,
                Ok(None) => break true,
                Err(_) => break false,
            }
        }
    };
    let ended = tokio::select! {
        ended = read => ended,
        // The client fell too far behind, or the host is ending.
        _ = cut_off => false,
    };
    let _ = events.send(Event::Gone(client));
    if ended {
        // A client that ended its side is sent the answers to what it asked:
        // they were queued before it was gone, and the queue closes after them.
        // One that does not read them is not waited on for long.
        if tokio::time::timeout(DRAIN, &mut writer).await.is_err() {
            writer.abort();
        }
    } else {
        writer.abort();
    }
}

/// How long a client that ended its side is given to take its answers.
const DRAIN: std::time::Duration = std::time::Duration::from_secs(10);

struct Unlink(PathBuf);

impl Drop for Unlink {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_log_let_go_is_free_though_a_process_being_started_holds_a_copy_of_its_file() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s1.lease");
        let lease = Lease::take(&path).unwrap();
        let _inherited = lease.0.try_clone().unwrap();
        assert!(Lease::take(&path).is_err());
        drop(lease);
        assert!(Lease::take(&path).is_ok());
    }

    #[test]
    fn a_fenced_checkpoints_own_request_does_not_make_the_session_busy() {
        let dir = tempfile::tempdir().unwrap();
        let log = Log::open(dir.path().join("log"), u64::MAX).unwrap();
        let mut hub = Hub::new(
            log,
            adroit_protocol::session::AcpRevision {
                protocol: 2,
                sdk: "test".into(),
            },
            "s1".into(),
            serde_json::json!({}),
        );
        let state = |state| serde_json::json!({"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"state_update","state":state,"background":[]}}});
        hub.from_agent(state("idle"), 0).unwrap();
        let mut preparing = crate::idle::Preparing::new(
            17,
            std::time::Instant::now() + std::time::Duration::from_secs(15),
            false,
        );
        assert!(!checkpoint_quiescent(&hub, None, 64));
        assert!(!checkpoint_quiescent(&hub, Some(&preparing), 64));
        preparing.requested = Some(("private-checkpoint".into(), hub.position()));
        assert!(checkpoint_quiescent(&hub, Some(&preparing), 64));
        assert!(checkpoint_quiescent(&hub, Some(&preparing), 0));
        hub.from_agent(state("running"), 1).unwrap();
        assert!(!checkpoint_quiescent(&hub, Some(&preparing), 64));
        assert!(!checkpoint_quiescent(&hub, Some(&preparing), 0));
    }

    #[test]
    fn agent_activity_between_ticks_starts_a_fresh_idle_period() {
        let dir = tempfile::tempdir().unwrap();
        let log = Log::open(dir.path().join("log"), u64::MAX).unwrap();
        let mut hub = Hub::new(
            log,
            adroit_protocol::session::AcpRevision {
                protocol: 2,
                sdk: "test".into(),
            },
            "s1".into(),
            serde_json::json!({}),
        );
        let mut idle = crate::idle::Idle::new(std::time::Duration::from_secs(30));
        let start = std::time::Instant::now();
        let mut preparing = None;
        let mut clients = HashMap::new();
        let report = |state| serde_json::json!({"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"state_update","state":state,"background":[]}}});
        agent_update(
            &mut hub,
            &mut idle,
            &mut preparing,
            &mut clients,
            report("idle"),
            0,
            start,
        )
        .unwrap();
        idle.observe(hub.checkpoint_candidate(), start);
        preparing = Some(crate::idle::Preparing::new(
            17,
            start + std::time::Duration::from_secs(100),
            false,
        ));
        agent_update(
            &mut hub,
            &mut idle,
            &mut preparing,
            &mut clients,
            report("running"),
            1,
            start + std::time::Duration::from_secs(20),
        )
        .unwrap();
        assert!(
            preparing.is_none(),
            "activity cancels an outstanding input fence immediately"
        );
        agent_update(
            &mut hub,
            &mut idle,
            &mut preparing,
            &mut clients,
            report("idle"),
            2,
            start + std::time::Duration::from_secs(21),
        )
        .unwrap();
        assert!(!idle.observe(
            hub.checkpoint_candidate(),
            start + std::time::Duration::from_secs(30)
        ));
        assert!(idle.observe(
            hub.checkpoint_candidate(),
            start + std::time::Duration::from_secs(51)
        ));
    }

    #[test]
    fn an_outbox_is_behind_once_more_than_its_limit_waits_and_no_longer_once_written() {
        let (sender, mut written) = mpsc::unbounded_channel();
        let (cut, _cut_off) = oneshot::channel();
        let queued = Arc::new(AtomicU64::new(0));
        let outbox = Outbox {
            sender,
            queued: queued.clone(),
            allowance: 10,
            limit: 10,
            _cut: cut,
        };

        outbox.push(vec![0; 6]);
        outbox.push(vec![0; 4]);
        assert!(!outbox.behind());
        outbox.push(vec![0; 1]);
        assert!(outbox.behind());

        let line = written.try_recv().unwrap();
        queued.fetch_sub(line.len() as u64, Ordering::AcqRel);
        assert!(!outbox.behind());
    }

    #[test]
    fn an_outbox_sent_more_than_its_limit_at_once_is_behind_only_past_that() {
        let (sender, _written) = mpsc::unbounded_channel();
        let (cut, _cut_off) = oneshot::channel();
        let mut outbox = Outbox {
            sender,
            queued: Arc::new(AtomicU64::new(0)),
            allowance: 10,
            limit: 10,
            _cut: cut,
        };

        outbox.push(vec![0; 30]);
        outbox.sent_at_once(30);
        assert!(!outbox.behind());
        outbox.push(vec![0; 10]);
        assert!(!outbox.behind());
        outbox.push(vec![0; 1]);
        assert!(outbox.behind());
    }
    #[test]
    fn delivery_acknowledgments_cut_off_a_client_that_is_already_behind() {
        let (sender, mut receiver) = mpsc::unbounded_channel();
        let (cut, _cut_off) = oneshot::channel();
        let mut clients = HashMap::from([(
            1,
            Outbox {
                sender,
                queued: Arc::new(AtomicU64::new(11)),
                allowance: 10,
                limit: 10,
                _cut: cut,
            },
        )]);
        let mut sent = HashMap::new();
        queue(
            &mut clients,
            &mut sent,
            1,
            host::reply_line(&host::Reply::Accepted { delivery: 1 }).unwrap(),
        );
        assert!(clients.is_empty());
        assert!(matches!(
            receiver.try_recv(),
            Err(mpsc::error::TryRecvError::Disconnected)
        ));
    }

    #[test]
    fn an_acknowledgment_does_not_cut_off_a_client_halfway_through_one_large_replay() {
        let (sender, _receiver) = mpsc::unbounded_channel();
        let (cut, _cut_off) = oneshot::channel();
        let mut clients = HashMap::from([(
            1,
            Outbox {
                sender,
                queued: Arc::new(AtomicU64::new(0)),
                allowance: 10,
                limit: 10,
                _cut: cut,
            },
        )]);
        let mut sent = HashMap::new();
        queue(&mut clients, &mut sent, 1, vec![b'x'; 100]);
        let ack = host::reply_line(&host::Reply::Accepted { delivery: 1 }).unwrap();
        let total = 100 + ack.len() as u64;
        queue(&mut clients, &mut sent, 1, ack);
        assert!(clients.contains_key(&1));
        assert_eq!(sent[&1], total);
    }
}
