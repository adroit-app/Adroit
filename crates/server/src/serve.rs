//! A machine's server: it admits this user's clients on the socket in its
//! state folder, and paired devices over TCP and, for the browser, over
//! WebSocket, and routes each stream they open.
//!
//! What lives in the state folder:
//!
//! - `key`, the server's key, and `server.json`, its fingerprint for this
//!   user's clients to read;
//! - `peers.json`, the devices it knows;
//! - `link.sock`, where this user's clients link;
//! - `sessions/`, each running session's host socket and log;
//! - `terminals/`, the terminal host's socket and what it keeps of itself;
//! - `hosts/`, the copies of the program session hosts and the terminal host
//!   run from.

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use adroit_link::{
    Accepted, Connection, Identity, Limits, MAX_WIRE, Origin, PeerFile, Peers, Server, Stream,
    WireRead, WireWrite, byte_stream, local, web_socket,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::net::{TcpListener, UnixListener};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;

use crate::terminals::Terminals;
use adroit_chat::Agent;
use adroit_files::{Files, Part, Tickets};
use adroit_protocol::blob::{BLOB_PIECE, BlobReply, BlobRequest};
use adroit_protocol::extension::{CommandReply, CommandRequest};
use adroit_protocol::file::{FileReply, FileRequest};
use adroit_protocol::server::{ServerReply, ServerRequest};
use adroit_protocol::sessions::{SessionsReply, SessionsRequest};
use adroit_protocol::terminals::TerminalsRequest;
use adroit_sessions::blobs::{Blobs, Stored};
use adroit_sessions::relay::{relay_with_sessions, socket_for};
use adroit_sessions::sessions::Sessions;

/// When this program was built, in seconds since the epoch, as the build that
/// made it and the page beside it stamped them both (`just page`, `just
/// bundle`); a window built at the same time compares its own with it.
const BUILT: Option<&str> = option_env!("ADROIT_BUILT");

/// How long a browser has to finish its WebSocket upgrade.
const UPGRADE: std::time::Duration = std::time::Duration::from_secs(10);

/// How often a watch looks at the sessions or the terminals again.
const WATCH: std::time::Duration = std::time::Duration::from_millis(500);

/// How often the sessions stopped longer than they are kept are looked for.
const SWEEP_EVERY: std::time::Duration = std::time::Duration::from_secs(60 * 60);
/// How often the sessions are looked at for changes of how they stand.
const CHANGES_EVERY: std::time::Duration = std::time::Duration::from_secs(1);

/// Removes the sessions stopped longer than `kept`; one that cannot be read
/// now is looked at again at the next sweep.
async fn sweep_sessions(sessions: &Sessions, kept: std::time::Duration) {
    let _ = sessions.sweep(kept).await;
}

/// The folder in `state` that holds the copies of the program session hosts
/// run from.
pub fn hosts_in(state: &Path) -> PathBuf {
    state.join("hosts")
}

/// The folder in `state` that holds the session hosts' sockets and logs.
pub fn sessions_in(state: &Path) -> PathBuf {
    state.join("sessions")
}

/// The folder in `state` that holds the terminal host's files.
pub fn terminals_in(state: &Path) -> PathBuf {
    state.join("terminals")
}

pub struct Config {
    pub profile_settings: Option<Arc<dyn crate::profiles::Store>>,
    /// Supplies current account profiles for future launches and discovery.
    pub profile_source: Option<Arc<dyn adroit_sessions::profiles::Source>>,
    pub default_profile: Option<String>,
    pub requests: Option<Arc<dyn crate::requests::Preferences>>,
    /// The default scratch folder, unless the live setting overrides it.
    pub scratch: Option<PathBuf>,
    /// The server's state folder.
    pub state: PathBuf,
    /// The program that runs one session host, and the arguments before its
    /// own.
    pub host: Vec<String>,
    /// The program that runs the terminal host, and the arguments before its
    /// own.
    pub terminal_host: Vec<String>,
    /// The agents sessions can be started with, by name.
    pub agents: BTreeMap<String, Agent>,
    /// The most bytes one message of a session may hold.
    pub max_entry: u64,
    /// How long a stopped session is kept untouched before its record, log
    /// and images go: its conversation stays in the agent's own record.
    pub sessions_kept: std::time::Duration,
    /// What each link holds for a device that is slow to read.
    pub link: Limits,
    /// Where paired devices link, if anywhere.
    pub tcp: Option<std::net::TcpListener>,
    /// Where paired browsers link over WebSocket, if anywhere, and where the
    /// page is served.
    pub web: Option<std::net::TcpListener>,
    /// The browser page, if there is one to serve.
    pub page: Option<crate::page::Page>,
    /// The extensions the user turned on, run beside the server.
    pub extensions: Vec<adroit_extension_host::Extension>,
    /// What keeps the settings a window changes, if anything does.
    pub keep_settings: Option<Arc<dyn crate::settings::KeepSettings>>,
    /// Reads the configured directory sources each time they are requested.
    pub places: Option<Arc<dyn crate::places::Source>>,
    /// Whether it runs as the user's service, which starts it again once
    /// it ends.
    pub service: bool,
}

/// What every link is served with.
pub(super) struct Shared {
    pub(super) peer_starts: crate::peer_starts::PeerStarts,
    pub(super) requests: Option<Arc<dyn crate::requests::Preferences>>,
    pub(super) correspondence: Arc<adroit_delegation::Store>,
    scratch: Arc<crate::scratch::Scratch>,
    pub(super) server: Server,
    peers: Arc<PeerFile>,
    pub(super) sessions: Sessions,
    pub(super) terminals: Terminals,
    /// The changes of how the sessions stand, numbered for those who follow them.
    changes: crate::changes::Changes,
    clones: crate::cloning::Clones,
    blobs: Blobs,
    files: Arc<Files>,
    tickets: Arc<Tickets>,
    extensions: Arc<adroit_extension_host::Host>,
    keep_settings: Option<Arc<dyn crate::settings::KeepSettings>>,
    profile_settings: Option<Arc<dyn crate::profiles::Store>>,
    places: Option<Arc<dyn crate::places::Source>>,
    /// Told each time a device may have been forgotten, so the links it holds
    /// are cut rather than kept until it goes.
    forgotten: tokio::sync::watch::Sender<()>,
    service: bool,
    /// Set once a client asks the server to restart.
    restarting: tokio::sync::watch::Sender<bool>,
    /// Set once the server stops listening, which is when its links close.
    /// Every link holds a receiver while it is routed, so the server knows
    /// when all are closed.
    closing: tokio::sync::watch::Sender<bool>,
}

impl Shared {
    /// Whether `page` can be opened now: one built into the program only while
    /// the settings, read afresh, say so.
    fn opens(&self, page: &crate::page::Page) -> bool {
        match page {
            crate::page::Page::Folder(_) => true,
            crate::page::Page::Built(_) => self
                .keep_settings
                .as_ref()
                .and_then(|settings| settings.machine().ok())
                .is_some_and(|settings| settings.serve_page),
        }
    }

    pub(super) async fn repository_id(&self, path: &str) -> Result<Option<String>, String> {
        self.extensions
            .vcs_identity(path)
            .await
            .map_err(|error| error.to_string())
    }
}

/// A state folder taken by one server, whose sockets listen before it
/// serves: a client that links meanwhile waits to be admitted.
pub struct Listening {
    state: PathBuf,
    _lock: std::fs::File,
    identity: Identity,
    peers: Arc<PeerFile>,
    unix: std::os::unix::net::UnixListener,
    agent: std::os::unix::net::UnixListener,
}

/// Takes the state folder `state` and listens on its sockets.
pub fn listen(state: &Path) -> io::Result<Listening> {
    // Absolute, as the paths in it are handed to session hosts and named
    // to clients, neither of which shares the server's working directory.
    let state = std::path::absolute(state)?;
    private_dir(&state)?;
    // One server to a state folder: a second would take the first one's
    // socket over and sweep away the program copies its sessions start from.
    let lock = lock(&state)?;
    private_dir(&sessions_in(&state))?;
    // The terminal host listens only in a folder of this user's alone.
    private_dir(&terminals_in(&state))?;
    let identity = Identity::load_or_create(state.join("key")).map_err(io::Error::other)?;
    let peers = Arc::new(PeerFile::open(state.join("peers.json"))?);
    // The fingerprint is left before the socket listens, so a client that
    // finds the socket can always read whom it is linking to.
    local::publish(&state, &identity)?;
    let bind = |name: &str| {
        let socket = state.join(name);
        // A socket left behind by a server that is gone would refuse the bind.
        let _ = std::fs::remove_file(&socket);
        let listener = std::os::unix::net::UnixListener::bind(&socket)?;
        listener.set_nonblocking(true)?;
        Ok::<_, io::Error>(listener)
    };
    Ok(Listening {
        unix: bind(local::SOCKET_FILE)?,
        agent: bind("agent.sock")?,
        state,
        _lock: lock,
        identity,
        peers,
    })
}

/// Serves until a listening socket fails, or until a client asks it to
/// restart: then it closes every link once what it queued is sent, and
/// returns.
pub async fn serve(config: Config) -> io::Result<()> {
    serve_on(listen(&config.state)?, config).await
}

/// Serves on what `listening` holds, as [`serve`] does.
pub async fn serve_on(listening: Listening, config: Config) -> io::Result<()> {
    let Listening {
        state,
        _lock,
        identity,
        peers,
        unix,
        agent,
    } = listening;
    let unix = UnixListener::from_std(unix)?;
    let agent = UnixListener::from_std(agent)?;
    let tcp = config.tcp.map(listener).transpose()?;
    let web = config.web.map(listener).transpose()?;
    if let Some(source) = &config.requests {
        source.activate(&state).map_err(io::Error::other)?;
    }
    let extensions = Arc::new(adroit_extension_host::Host::start_on_machine(
        config.extensions,
        Arc::new(crate::profiles::Told {
            source: config.profile_source.clone(),
            fixed: config.agents.clone(),
        }),
    ));
    let scratch = Arc::new(crate::scratch::Scratch::new(
        config.scratch,
        config.places.clone(),
    ));
    let shared = Arc::new(Shared {
        peer_starts: Default::default(),
        requests: config.requests,
        scratch: scratch.clone(),
        server: Server::new(identity, peers.clone()).with_limits(config.link),
        peers,
        correspondence: Arc::new(adroit_delegation::Store::open(&state.join("delegation"))?),
        sessions: Sessions {
            profile_source: config.profile_source,
            default_profile: config.default_profile,
            correspondence: Some(state.join("delegation")),
            grouping: Some(scratch.clone()),
            dir: sessions_in(&state),
            host: config.host,
            agents: config.agents,
            max_entry: config.max_entry,
            worktrees: Arc::new(crate::worktrees::Provided::new(extensions.clone())),
        },
        terminals: match &config.keep_settings {
            Some(settings) => Terminals::new(terminals_in(&state), config.terminal_host)
                .with_grouping(scratch)
                .with_settings(settings.clone()),
            None => {
                Terminals::new(terminals_in(&state), config.terminal_host).with_grouping(scratch)
            }
        },
        clones: crate::cloning::Clones::new(state.join("clones")),
        changes: crate::changes::Changes::open(&state.join("changes.jsonl"))?,
        blobs: Blobs {
            dir: sessions_in(&state),
        },
        files: Arc::new(Files {
            home: std::env::home_dir(),
        }),
        tickets: Arc::default(),
        extensions,
        keep_settings: config.keep_settings,
        profile_settings: config.profile_settings,
        places: config.places,
        forgotten: tokio::sync::watch::Sender::new(()),
        service: config.service,
        restarting: tokio::sync::watch::Sender::new(false),
        closing: tokio::sync::watch::Sender::new(false),
    });
    // Copies no running host uses and that will start no new one go; the
    // copy of an updated program's predecessor stays while a session it
    // hosts runs, or while the terminal host it started runs.
    // Polled as a watch is: a host can change how it stands with no word to
    // the server.
    tokio::spawn({
        let shared = shared.clone();
        async move {
            let mut every = tokio::time::interval(CHANGES_EVERY);
            loop {
                every.tick().await;
                if let SessionsReply::Sessions { sessions, .. } =
                    shared.sessions.answer(SessionsRequest::List).await
                {
                    let _ = shared.changes.observe(&sessions, crate::mcp::now_ms());
                }
            }
        }
    });
    let kept = config.sessions_kept;
    sweep_sessions(&shared.sessions, kept).await;
    tokio::spawn({
        let shared = shared.clone();
        async move {
            let mut every = tokio::time::interval(SWEEP_EVERY);
            every.tick().await;
            loop {
                every.tick().await;
                sweep_sessions(&shared.sessions, kept).await;
            }
        }
    });
    let mut keep = shared.sessions.running_hosts().await?;
    keep.extend(shared.sessions.host.first().map(PathBuf::from));
    keep.extend(shared.terminals.running_host().await);
    adroit_sessions::hosts::sweep(&hosts_in(&state), &keep)?;
    let local = {
        let shared = shared.clone();
        async move {
            loop {
                let (stream, _) = unix.accept().await?;
                let Ok(origin) = local::origin_of(&stream) else {
                    continue;
                };
                let (read, write) = byte_stream(stream);
                tokio::spawn(admit(shared.clone(), read, write, origin));
            }
        }
    };
    let remote = {
        let shared = shared.clone();
        async move {
            let Some(tcp) = tcp else {
                return std::future::pending().await;
            };
            loop {
                let (stream, _) = tcp.accept().await?;
                let (read, write) = byte_stream(stream);
                tokio::spawn(admit(shared.clone(), read, write, Origin::Elsewhere));
            }
        }
    };
    let restart = {
        let mut asked = shared.restarting.subscribe();
        async move {
            let _ = asked.wait_for(|restarting| *restarting).await;
            Ok(())
        }
    };
    let ending = shared.clone();
    let agents = crate::mcp::serve(agent, shared.clone());
    let page = Arc::new(config.page);
    let browser = async move {
        let Some(web) = web else {
            return std::future::pending().await;
        };
        loop {
            let (mut stream, peer) = web.accept().await?;
            let shared = shared.clone();
            let page = page.clone();
            tokio::spawn(async move {
                // A connection that never finishes its request or its upgrade
                // is dropped rather than held.
                let Ok(Ok(Some(head))) =
                    tokio::time::timeout(UPGRADE, crate::page::read_head(&mut stream)).await
                else {
                    return;
                };
                if !crate::page::is_upgrade(&head) {
                    let page = page.as_ref().as_ref();
                    let open = page.is_some_and(|page| shared.opens(page));
                    crate::page::answer(stream, &head, page, open, peer.ip()).await;
                    return;
                }
                let replayed = crate::page::Replayed::new(head, stream);
                // A message larger than the wire takes is refused as it
                // arrives, rather than held whole before it is refused.
                let config = WebSocketConfig::default()
                    .max_message_size(Some(MAX_WIRE))
                    .max_frame_size(Some(MAX_WIRE));
                let upgraded = tokio::time::timeout(
                    UPGRADE,
                    tokio_tungstenite::accept_async_with_config(replayed, Some(config)),
                )
                .await;
                if let Ok(Ok(socket)) = upgraded {
                    let (read, write) = web_socket(socket);
                    admit(shared, read, write, Origin::Elsewhere).await;
                }
            });
        }
    };
    tokio::select! {
        result = local => result,
        result = remote => result,
        result = browser => result,
        result = agents => result,
        result = restart => result,
    }?;
    // The listeners went with the select above, so a client that relinks
    // on seeing its link close is refused and tries again, rather than
    // left in a listener's backlog to be reset when the listener goes.
    ending.closing.send_replace(true);
    // Each link gives its peer that long to take what it was sent.
    let _ = tokio::time::timeout(adroit_link::CLOSING * 2, ending.closing.closed()).await;
    Ok(())
}

fn listener(listener: std::net::TcpListener) -> io::Result<TcpListener> {
    listener.set_nonblocking(true)?;
    TcpListener::from_std(listener)
}

async fn admit<R: WireRead, W: WireWrite>(shared: Arc<Shared>, read: R, write: W, origin: Origin) {
    // A link that paired has done what it came for; the device links again
    // with its key.
    if let Ok(Accepted::Link(connection)) = shared.server.accept(read, write, origin).await {
        route(connection, shared, origin).await;
    }
}

/// Answers every stream the client opens on `connection`, until it closes
/// or its device is forgotten.
async fn route(mut connection: Connection, shared: Arc<Shared>, origin: Origin) {
    let mut forgotten = shared.forgotten.subscribe();
    // A device forgotten since it was admitted is cut at once.
    forgotten.mark_changed();
    let mut closing = shared.closing.subscribe();
    loop {
        tokio::select! {
            _ = async { closing.wait_for(|closing| *closing).await.is_ok() } => {
                // The answer to the restart is among what is sent first.
                connection.close().await;
                return;
            }
            stream = connection.accept() => {
                let Some(stream) = stream else { return };
                let shared = shared.clone();
                tokio::spawn(async move { answer(stream, &shared, origin).await });
            }
            Ok(()) = forgotten.changed() => {
                // Dropping the connection closes the link and every stream
                // on it.
                if !shared.peers.knows(&connection.remote()) {
                    return;
                }
            }
        }
    }
}

async fn answer(stream: Stream, shared: &Arc<Shared>, _origin: Origin) {
    match stream.name() {
        "sessions" => answer_sessions(stream, shared).await,
        "profiles" => {
            answer_once(stream, async |asked| {
                crate::profiles::answer(
                    asked,
                    shared.profile_settings.as_deref(),
                    &shared.sessions,
                    &shared.terminals,
                )
                .await
            })
            .await;
        }
        "correspondence" => answer_correspondence(stream, shared).await,
        "timeline" => crate::timeline::serve(stream, shared).await,
        "requests" => crate::requests::serve(stream, shared).await,
        "relays" => crate::relays::serve(stream, shared).await,
        "server" => {
            let restarting = std::sync::atomic::AtomicBool::new(false);
            answer_once(stream, async |asked| match asked {
                ServerRequest::About => ServerReply::About {
                    version: env!("CARGO_PKG_VERSION").into(),
                    service: shared.service,
                    built: BUILT.and_then(|built| built.parse().ok()),
                },
                ServerRequest::Restart => {
                    restarting.store(true, std::sync::atomic::Ordering::Relaxed);
                    ServerReply::Restarting
                }
                ServerRequest::RestartTerminalHost => match shared.terminals.restart_host().await {
                    Ok(()) => ServerReply::TerminalHostRestarted,
                    Err(reason) => ServerReply::Refused { reason },
                },
            })
            .await;
            // Once the answer is queued, so it leaves before the link closes.
            if restarting.into_inner() {
                shared.restarting.send_replace(true);
            }
        }
        "blob" => answer_blob(stream, &shared.blobs, &shared.tickets).await,
        "file" => answer_file(stream, shared).await,
        "host" => answer_once(stream, crate::host::answer).await,
        "work" => adroit_work::serve(stream, &shared.extensions).await,
        "terminals" => answer_terminals(stream, &shared.terminals).await,
        "settings" => {
            answer_once(stream, async |asked| {
                let kept = shared.keep_settings.as_deref();
                crate::settings::answer(asked, &shared.extensions, kept)
            })
            .await;
        }
        "command" => {
            answer_once(stream, async |asked: CommandRequest| {
                let ran = shared.extensions.command(
                    &asked.extension,
                    &asked.id,
                    &asked.subject,
                    asked.argument,
                );
                match ran.await {
                    Ok(ran) => CommandReply::Done {
                        message: ran.message,
                        view: ran.view,
                        start: ran.start,
                    },
                    Err(error) => CommandReply::Refused {
                        reason: error.to_string(),
                    },
                }
            })
            .await;
        }
        // Only authenticated windows reach this router; agents have a separate entrance.
        "pairing" => {
            answer_once(stream, async |request| {
                let reply =
                    crate::pairing::answer(shared.server.pairing(), &shared.peers, request).await;
                shared.forgotten.send_replace(());
                reply
            })
            .await;
        }
        name if name.starts_with("terminal/") => {
            let id = name["terminal/".len()..].to_string();
            shared.terminals.carry(stream, id).await;
        }
        name => match socket_for(&shared.sessions.dir, name) {
            // The relay resets the stream itself when the session is not
            // running.
            Some(socket) => {
                let _ = relay_with_sessions(stream, &socket, &shared.sessions).await;
            }
            None => stream.reset("this server serves no such stream"),
        },
    }
}

/// Answers a `sessions` stream: one request and its answer, or a watch that
/// sends the list each time it changes until the client ends the stream.
async fn answer_sessions(mut stream: Stream, shared: &Shared) {
    let sessions = &shared.sessions;
    let Ok(Some(message)) = stream.recv().await else {
        return;
    };
    let Ok(request) = serde_json::from_slice::<SessionsRequest>(&message) else {
        stream.reset("the request does not read");
        return;
    };
    if !matches!(request, SessionsRequest::Watch { .. }) {
        send(
            &stream,
            &shared.peer_starts.apply(
                answer_session_action(request, sessions, &shared.terminals, &shared.changes).await,
            ),
        )
        .await;
        stream.finish();
        return;
    }
    // Polled rather than told: whether a host waits, and whether it still
    // runs, is known only to the host, and a host can end with no word to
    // the server.
    watch(stream, || async {
        shared
            .peer_starts
            .apply(sessions.answer(request.clone()).await)
    })
    .await;
}

async fn answer_session_action(
    request: SessionsRequest,
    sessions: &Sessions,
    terminals: &Terminals,
    changes: &crate::changes::Changes,
) -> SessionsReply {
    let result = match request {
        SessionsRequest::Native { id, cols, rows } => {
            open_native(sessions, terminals, &id, cols, rows).await
        }
        SessionsRequest::Changes { since } => {
            let (events, next, missed) = changes.since(since);
            Ok(SessionsReply::Changes {
                events,
                next,
                missed,
            })
        }
        SessionsRequest::Launch(launch) => match crate::launch::start(sessions, &launch).await {
            Ok(session) => crate::launch::settle(sessions, &session, &launch)
                .await
                .map(|()| SessionsReply::Started { session }),
            Err(reason) => Err(reason),
        },
        SessionsRequest::NativeStatus { id } => sessions
            .native_terminal(&id)
            .map(|terminal| SessionsReply::Native { id, terminal }),
        SessionsRequest::ReturnNative { id, terminal } => {
            match sessions.cancel_native(&id, &terminal).await {
                Ok(()) => Ok(sessions
                    .answer(SessionsRequest::Resume {
                        id,
                        config_options: Vec::new(),
                    })
                    .await),
                Err(reason) => Err(reason),
            }
        }
        other => return sessions.answer(other).await,
    };
    result.unwrap_or_else(|reason| SessionsReply::Refused { reason })
}

async fn open_native(
    sessions: &Sessions,
    terminals: &Terminals,
    id: &str,
    cols: u16,
    rows: u16,
) -> Result<SessionsReply, String> {
    if cols == 0 || rows == 0 {
        return Err("the native terminal must have a nonzero size".into());
    }
    let id = sessions.resolve(id)?;
    let mut handoff = sessions.prepare_native(&id).await?;
    let program =
        std::env::current_exe().map_err(|_| "the native terminal runner could not be found")?;
    let command = handoff.terminal_command(&program)?;
    let session = sessions
        .party(&id)
        .ok()
        .map(|party| crate::terminals::session_tag(&party.code));
    let terminal = terminals
        .start_tagged(
            handoff.cwd(),
            command,
            cols,
            rows,
            std::iter::once(handoff.tag().into())
                .chain(session)
                .collect(),
        )
        .await?;
    if let Err(reason) = handoff.registered(&terminal.id) {
        // Dropping the reservation first prevents a delayed spawn from ever
        // entering the provider, even when ending its terminal fails.
        drop(handoff);
        let _ = terminals.stop(&terminal.id).await;
        return Err(reason);
    }
    drop(handoff);
    Ok(SessionsReply::Native {
        id,
        terminal: Some(terminal.id),
    })
}

/// Answers a `blob` stream: stores the image that follows the request, or
/// sends one back.
async fn answer_blob(mut stream: Stream, blobs: &Blobs, tickets: &Arc<Tickets>) {
    let Ok(Some(message)) = stream.recv().await else {
        return;
    };
    let Ok(request) = serde_json::from_slice::<BlobRequest>(&message) else {
        stream.reset("the request does not read");
        return;
    };
    match request {
        BlobRequest::Put {
            session,
            mime_type,
            size,
        } => {
            let reply = match store(&mut stream, blobs, &session, &mime_type, size).await {
                Ok(stored) => BlobReply::Stored {
                    uri: adroit_sessions::blobs::file_uri(&stored.path),
                    name: stored.name,
                },
                Err(reason) => BlobReply::Refused { reason },
            };
            send(&stream, &reply).await;
            stream.finish();
        }
        BlobRequest::Get { session, name } => {
            let (mime_type, size, file) = match blobs.get(&session, &name) {
                Ok(found) => found,
                Err(reason) => {
                    send(&stream, &BlobReply::Refused { reason }).await;
                    stream.finish();
                    return;
                }
            };
            if !send(&stream, &BlobReply::Found { mime_type, size }).await {
                return;
            }
            send_bytes(stream, tokio::fs::File::from_std(file)).await;
        }
        BlobRequest::Read {
            ticket,
            path,
            start,
            end,
        } => {
            let tickets = tickets.clone();
            let part = tokio::task::spawn_blocking(move || match path {
                Some(path) => tickets.read_in(ticket, path, start, end),
                None => tickets.read(ticket, start, end),
            })
            .await
            .unwrap_or_else(|error| Err(error.to_string()));
            let part = match part {
                Ok(part) => part,
                Err(reason) => {
                    send(&stream, &BlobReply::Refused { reason }).await;
                    stream.finish();
                    return;
                }
            };
            let reply = BlobReply::Part {
                mime_type: part.mime_type.clone(),
                start: part.start,
                size: part.size,
                total: part.total,
            };
            if !send(&stream, &reply).await {
                return;
            }
            send_part(stream, Arc::new(part)).await;
        }
    }
}

/// Sends `part` in pieces and ends the stream; resets it if the file is
/// closed meanwhile.
async fn send_part(stream: Stream, part: Arc<Part>) {
    let mut at = 0;
    loop {
        let piece = tokio::task::spawn_blocking({
            let part = part.clone();
            move || {
                let mut piece = vec![0; BLOB_PIECE];
                part.read(at, &mut piece).map(|read| {
                    piece.truncate(read);
                    piece
                })
            }
        })
        .await
        .unwrap_or_else(|error| Err(error.to_string()));
        match piece {
            Ok(piece) if piece.is_empty() => break,
            Ok(piece) => {
                at += piece.len() as u64;
                // A client that reads no more holds the send up; the file
                // closing ends the wait all the same.
                tokio::select! {
                    sent = stream.send(piece) => if sent.is_err() { return },
                    () = part.closed() => {
                        stream.reset("the file was closed");
                        return;
                    }
                }
            }
            Err(reason) => {
                stream.reset(reason);
                return;
            }
        }
    }
    stream.finish();
}

/// Sends what `bytes` reads, in pieces, and ends the stream.
async fn send_bytes(stream: Stream, mut bytes: impl AsyncRead + Unpin) {
    let mut piece = vec![0; BLOB_PIECE];
    loop {
        match bytes.read(&mut piece).await {
            Ok(0) => break,
            Ok(read) => {
                if stream.send(piece[..read].to_vec()).await.is_err() {
                    return;
                }
            }
            Err(e) => {
                stream.reset(format!("the file could not be read: {e}"));
                return;
            }
        }
    }
    stream.finish();
}

/// Answers a `file` stream: a listing, sent and ended; or a file opened to
/// be shown, whose ticket lasts until the client ends the stream.
/// The files of the repository holding the absolute `path`, as the provider
/// of version control that keeps it lists them.
async fn found(path: &str, extensions: &adroit_extension_host::Host) -> FileReply {
    let Some(kept) = extensions.vcs_root(path).await else {
        return FileReply::Refused {
            reason: format!("{path} is in no repository a version control keeps"),
        };
    };
    let asked = adroit_extension::vcs::Request::Files {
        root: kept.root.clone(),
    };
    match extensions
        .ask_vcs::<adroit_extension::vcs::Files>(&kept.provider, &asked)
        .await
    {
        Ok(listed) => FileReply::Found {
            root: kept.root,
            files: listed.paths,
            truncated: listed.truncated,
        },
        Err(error) => FileReply::Refused {
            reason: format!("the files of {path} cannot be listed: {error}"),
        },
    }
}

async fn answer_file(mut stream: Stream, shared: &Shared) {
    let files = &shared.files;
    let tickets = &shared.tickets;
    let extensions = shared.extensions.as_ref();
    let places = &shared.places;
    let terminals = &shared.terminals;
    let Ok(Some(message)) = stream.recv().await else {
        return;
    };
    let Ok(request) = serde_json::from_slice::<FileRequest>(&message) else {
        stream.reset("the request does not read");
        return;
    };
    match request {
        FileRequest::Scratch { create } => {
            let reply = shared
                .scratch
                .directory(create)
                .await
                .map(|path| FileReply::Scratch { path })
                .unwrap_or_else(|reason| FileReply::Refused { reason });
            send(&stream, &reply).await;
        }
        FileRequest::RepositoryChoices { query } => {
            let reply =
                crate::repositories::answer(extensions, &shared.clones, places.clone(), &query)
                    .await;
            send(&stream, &reply).await;
        }
        FileRequest::CloneOffer { target } => {
            let reply = crate::cloning::offer(&shared.clones, places.clone(), &target).await;
            send(
                &stream,
                &reply.unwrap_or_else(|reason| FileReply::Refused { reason }),
            )
            .await;
        }
        FileRequest::Clone { target, cols, rows } => {
            let reply = shared
                .clones
                .start(
                    places.clone(),
                    terminals,
                    files.home.as_deref(),
                    &target,
                    (cols, rows),
                )
                .await;
            send(
                &stream,
                &reply.unwrap_or_else(|reason| FileReply::Refused { reason }),
            )
            .await;
        }
        FileRequest::Cloned { target, after } => {
            let reply = shared.clones.finished(terminals, &target, &after).await;
            send(
                &stream,
                &reply.unwrap_or_else(|reason| FileReply::Refused { reason }),
            )
            .await;
        }
        FileRequest::Places => {
            let reply = shared
                .clones
                .filter_reply(crate::places::read(places.clone()).await);
            send(&stream, &reply).await;
        }
        FileRequest::List { path, hidden } => {
            let files = files.clone();
            let reply = tokio::task::spawn_blocking(move || files.list(path, hidden))
                .await
                .unwrap_or_else(|error| FileReply::Refused {
                    reason: error.to_string(),
                });
            send(&stream, &reply).await;
        }
        FileRequest::Create {
            folder,
            name,
            directory,
        } => {
            let reply = tokio::task::spawn_blocking(move || {
                adroit_files::create(Path::new(&folder), &name, directory)
            })
            .await
            .unwrap_or_else(|error| FileReply::Refused {
                reason: error.to_string(),
            });
            send(&stream, &reply).await;
        }
        FileRequest::Transfer {
            paths,
            folder,
            moving,
        } => {
            let reply = tokio::task::spawn_blocking(move || {
                let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
                adroit_files::transfer(&paths, Path::new(&folder), moving)
            })
            .await
            .unwrap_or_else(|error| FileReply::Refused {
                reason: error.to_string(),
            });
            send(&stream, &reply).await;
        }
        FileRequest::Trash { paths } => {
            let reply = tokio::task::spawn_blocking(move || {
                let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
                adroit_files::trash(&paths)
            })
            .await
            .unwrap_or_else(|error| FileReply::Refused {
                reason: error.to_string(),
            });
            send(&stream, &reply).await;
        }
        FileRequest::Find { path } => {
            let reply = if Path::new(&path).is_absolute() {
                found(&path, extensions).await
            } else {
                FileReply::Refused {
                    reason: format!("{path} is not an absolute path"),
                }
            };
            send(&stream, &reply).await;
        }
        FileRequest::Repositories => {
            let paths = adroit_vcs::ghq::list()
                .await
                .into_iter()
                .map(|path| path.display().to_string())
                .collect();
            send(
                &stream,
                &shared
                    .clones
                    .filter_reply(FileReply::Repositories { paths }),
            )
            .await;
        }
        FileRequest::Open { path } => {
            let tickets = tickets.clone();
            let opened = tokio::task::spawn_blocking(move || tickets.open(path))
                .await
                .unwrap_or_else(|error| Err(error.to_string()));
            let opened = match opened {
                Ok(opened) => opened,
                Err(reason) => {
                    send(&stream, &FileReply::Refused { reason }).await;
                    stream.finish();
                    return;
                }
            };
            let reply = FileReply::Opened {
                ticket: opened.ticket.clone(),
                name: opened.name.clone(),
                mime_type: opened.mime_type.clone(),
                size: opened.size,
            };
            if !send(&stream, &reply).await {
                return;
            }
            // The client closes the file by ending or resetting its side.
            while let Ok(Some(_)) = stream.recv().await {}
            drop(opened);
        }
        FileRequest::OpenFolder { path, temp } => {
            let tickets = tickets.clone();
            let also = if temp {
                adroit_files::temp_folders()
            } else {
                Vec::new()
            };
            let opened = tokio::task::spawn_blocking(move || tickets.open_folder_with(path, also))
                .await
                .unwrap_or_else(|error| Err(error.to_string()));
            let opened = match opened {
                Ok(opened) => opened,
                Err(reason) => {
                    send(&stream, &FileReply::Refused { reason }).await;
                    stream.finish();
                    return;
                }
            };
            let reply = FileReply::OpenedFolder {
                ticket: opened.ticket.clone(),
                path: opened.path.display().to_string(),
            };
            if !send(&stream, &reply).await {
                return;
            }
            // The client closes the folder by ending or resetting its side.
            while let Ok(Some(_)) = stream.recv().await {}
            drop(opened);
        }
    }
    stream.finish();
}

/// Receives the image's bytes until the client ends its side, and keeps it.
async fn store(
    stream: &mut Stream,
    blobs: &Blobs,
    session: &str,
    mime_type: &str,
    size: u64,
) -> Result<Stored, String> {
    let mut upload = blobs.put(session, mime_type, size)?;
    loop {
        match stream.recv().await {
            Ok(Some(bytes)) => upload.write(&bytes)?,
            Ok(None) => return upload.finish(),
            Err(e) => return Err(format!("the image did not all arrive: {e}")),
        }
    }
}

/// Answers a `terminals` stream as [`answer_sessions`] answers a `sessions`
/// one.
async fn answer_terminals(mut stream: Stream, terminals: &Terminals) {
    let Ok(Some(message)) = stream.recv().await else {
        return;
    };
    let Ok(request) = serde_json::from_slice::<TerminalsRequest>(&message) else {
        stream.reset("the request does not read");
        return;
    };
    if request != TerminalsRequest::Watch {
        send(&stream, &terminals.answer(request).await).await;
        stream.finish();
        return;
    }
    // Polled rather than told: felis tells no one of a terminal starting or
    // ending but a subscriber of its own, and the list is small.
    watch(stream, || terminals.answer(TerminalsRequest::List)).await;
}

/// Sends what `list` answers, and again each time it answers differently,
/// until the client ends the stream.
async fn watch<Reply: Serialize + PartialEq, Asked: Future<Output = Reply>>(
    mut stream: Stream,
    list: impl Fn() -> Asked,
) {
    let mut last = None;
    loop {
        let reply = list().await;
        if last.as_ref() != Some(&reply) {
            if !send(&stream, &reply).await {
                return;
            }
            last = Some(reply);
        }
        tokio::select! {
            // The client ends the watch by ending or resetting its side.
            _ = stream.recv() => return,
            _ = tokio::time::sleep(WATCH) => {}
        }
    }
}

async fn send(stream: &Stream, reply: &impl Serialize) -> bool {
    match serde_json::to_vec(reply) {
        Ok(reply) => stream.send(reply).await.is_ok(),
        Err(_) => false,
    }
}

/// Answers the one request a stream carries, and ends it.
async fn answer_correspondence(mut stream: Stream, shared: &Shared) {
    use adroit_protocol::delegation::{Reply, Request};
    let Ok(Some(bytes)) = stream.recv().await else {
        return;
    };
    let Ok(request) = serde_json::from_slice::<Request>(&bytes) else {
        stream.reset("the correspondence request does not read");
        return;
    };
    let (session, after, imported) = match request {
        Request::List { session, after } => (session, after, false),
        Request::Imported { session, after } => (session, after, true),
    };
    let reply = match shared.sessions.conversation_code(&session) {
        Ok(code) => {
            let store = shared.correspondence.clone();
            match tokio::task::spawn_blocking(move || -> io::Result<Reply> {
                if imported {
                    let mut records = store.imported_page(&code, after, 21)?;
                    let more = records.len() > 20;
                    records.truncate(20);
                    let next = more.then(|| records.last().expect("a full imported page").sequence);
                    Ok(Reply::Imported { records, next })
                } else {
                    let messages = store.page(&code, after, 20)?;
                    let next = (messages.len() == 20)
                        .then(|| messages.last().expect("a full page").sequence);
                    Ok(Reply::Messages {
                        messages,
                        next,
                        has_imported: store.has_imported(&code)?,
                    })
                }
            })
            .await
            {
                Ok(Ok(reply)) => reply,
                Ok(Err(error)) => Reply::Refused {
                    reason: error.to_string(),
                },
                Err(error) => Reply::Refused {
                    reason: error.to_string(),
                },
            }
        }
        Err(reason) => Reply::Refused { reason },
    };
    recorded_reply(stream, &reply).await;
}

pub(super) async fn recorded_reply(stream: Stream, reply: &impl Serialize) {
    if let Ok(bytes) = adroit_protocol::session::line(reply) {
        for piece in bytes.chunks(adroit_link::MAX_MESSAGE) {
            if stream.send(piece.to_vec()).await.is_err() {
                return;
            }
        }
    }
    stream.finish();
}

async fn answer_once<Request: DeserializeOwned, Reply: Serialize>(
    mut stream: Stream,
    answer: impl AsyncFnOnce(Request) -> Reply,
) {
    let Ok(Some(message)) = stream.recv().await else {
        return;
    };
    let Ok(request) = serde_json::from_slice::<Request>(&message) else {
        stream.reset("the request does not read");
        return;
    };
    let reply = answer(request).await;
    if let Ok(reply) = serde_json::to_vec(&reply) {
        let _ = stream.send(reply).await;
    }
    stream.finish();
}

/// Holds the state folder `state` for this server while the file returned
/// is open; an error when another server holds it.
fn lock(state: &Path) -> io::Result<std::fs::File> {
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(state.join("server.lock"))?;
    match file.try_lock() {
        Ok(()) => Ok(file),
        Err(std::fs::TryLockError::WouldBlock) => Err(io::Error::other(format!(
            "another server already serves {}",
            state.display()
        ))),
        Err(std::fs::TryLockError::Error(e)) => Err(e),
    }
}

/// Makes `dir`, readable by this user alone: it holds the server's key and
/// the sockets that admit this user's clients with no pairing.
fn private_dir(dir: &Path) -> io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}
