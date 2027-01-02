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
//!   run from;
//! - `e/<id>/`, what each environment but the default one keeps of its own.

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use adroit_link::nearby::{self, Announced};
use adroit_link::{
    Accepted, Connection, Fingerprint, Identity, Limits, MAX_WIRE, Origin, PeerFile, Peers, Server,
    Stream, WireRead, WireWrite, byte_stream, local, web_socket,
};
use serde::Serialize;
use serde::de::DeserializeOwned;
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::net::{TcpListener, UnixListener};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;

use crate::environments::{Around, Environments, Held, Opening, Store, Told, Variables};
use crate::terminals::Terminals;
use adroit_files::{Files, Part, ReadRefused, Tickets};
use adroit_protocol::blob::{BLOB_PIECE, BlobReply, BlobRequest};
use adroit_protocol::editing::{EditingReply, EditingRequest};
use adroit_protocol::environments::{DEFAULT, Environment, EnvironmentsRequest, opened_in};
use adroit_protocol::extension::{CommandReply, CommandRequest, MachineSettings, SettingsRequest};
use adroit_protocol::file::{FileReply, FileRequest};
use adroit_protocol::metrics::{MetricsReply, MetricsRequest};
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

/// How often the sessions left untouched longer than they are kept open are
/// looked for.
const CLOSE_EVERY: std::time::Duration = std::time::Duration::from_secs(60 * 60);
/// How often the sessions are looked at for changes of how they stand.
const CHANGES_EVERY: std::time::Duration = std::time::Duration::from_secs(1);

/// Closes the sessions left untouched longer than `kept`, or none when it is
/// zero; one that cannot be read now is looked at again the next time.
async fn close_idle(sessions: &Sessions, kept: std::time::Duration) {
    if !kept.is_zero() {
        let _ = sessions.close_idle(kept).await;
    }
}

/// The folder in `state` that holds the copies of the program session hosts
/// run from.
pub fn hosts_in(state: &Path) -> PathBuf {
    state.join("hosts")
}

/// The folder in `state` that holds the session hosts' sockets and logs of
/// the default environment.
pub fn sessions_in(state: &Path) -> PathBuf {
    crate::environments::sessions_in(state, DEFAULT)
}

/// The folder in `state` that holds the terminal host's files.
pub fn terminals_in(state: &Path) -> PathBuf {
    state.join("terminals")
}

/// What a server serves with.
pub struct Config {
    /// What the environment every machine has is opened with.
    pub default: Opening,
    /// Keeps the machine's list of environments, if it may hold others.
    pub environments: Option<Arc<dyn Store>>,
    /// The server's state folder.
    pub state: PathBuf,
    /// The program that runs the terminal host, and the arguments before its
    /// own.
    pub terminal_host: Vec<String>,
    /// What each link holds for a device that is slow to read.
    pub link: Limits,
    /// Where paired devices link, if anywhere.
    pub tcp: Option<std::net::TcpListener>,
    /// The machine's name to announce the server under on the local network,
    /// where paired devices link, while the default environment's settings
    /// say so; never without one.
    pub announce: Option<String>,
    /// Where paired browsers link over WebSocket, if anywhere, and where the
    /// page is served.
    pub web: Option<std::net::TcpListener>,
    /// Where the files that run the frame of a web page tab are served, if
    /// anywhere: at an origin of its own, apart from the page's.
    pub sites: Option<std::net::TcpListener>,
    /// The programs that may give those an address for browsers elsewhere,
    /// the preferred first.
    pub tailscale: Vec<PathBuf>,
    /// The browser page, if there is one to serve.
    pub page: Option<crate::page::Page>,
    /// Whether it runs as the user's service, which starts it again once
    /// it ends.
    pub service: bool,
    /// The program a restart runs, if it is known.
    pub installed: Option<Installed>,
}

/// The program a restart runs, and the file it was when this was made: as
/// the process starts, for an update while it prepares to be told too.
pub struct Installed {
    program: PathBuf,
    started: ProgramFile,
}

/// What tells one program file from another put in its place.
type ProgramFile = (u64, u64, u64, std::time::SystemTime);

impl Installed {
    pub fn new(program: PathBuf) -> Option<Self> {
        let started = Self::file(&program)?;
        Some(Self { program, started })
    }

    fn file(program: &Path) -> Option<ProgramFile> {
        use std::os::unix::fs::MetadataExt;
        let file = std::fs::metadata(program).ok()?;
        Some((file.dev(), file.ino(), file.len(), file.modified().ok()?))
    }

    /// Whether another program is installed since; none while there is none,
    /// as in the middle of an update.
    fn replaced(&self) -> Option<bool> {
        Some(Self::file(&self.program)? != self.started)
    }
}

/// What every link of the machine is served with, whichever of its
/// environments a stream is opened in.
pub(super) struct Served {
    pub(super) server: Server,
    peers: Arc<PeerFile>,
    /// What the server announces itself as, if it ever does.
    announces: Option<Announces>,
    /// How many links each paired device holds now.
    linked: Mutex<BTreeMap<Fingerprint, usize>>,
    pub(super) environments: Arc<Environments>,
    /// Keeps the list of environments, if anything does.
    pub(super) store: Option<Arc<dyn Store>>,
    pub(super) state: PathBuf,
    metrics: Arc<crate::metrics::Metrics>,
    pub(crate) terminal_host: Arc<crate::terminals::HostProgram>,
    /// Told each time a device may have been forgotten, so the links it holds
    /// are cut rather than kept until it goes.
    forgotten: tokio::sync::watch::Sender<()>,
    service: bool,
    installed: Option<Installed>,
    /// Set once a client asks the server to restart.
    restarting: tokio::sync::watch::Sender<bool>,
    /// Set once the server stops listening, which is when its links close.
    /// Every link holds a receiver while it is routed, so the server knows
    /// when all are closed.
    closing: tokio::sync::watch::Sender<bool>,
    /// The port the frames of web page tabs are served at.
    sites: Option<u16>,
    /// What gives that port an address for browsers elsewhere.
    tailscale: crate::tailscale::Tailscale,
    /// The origins of the windows that asked where those are, which alone may
    /// show them.
    windows: Mutex<std::collections::BTreeSet<String>>,
}

/// The server's announcement on the local network, while it is made.
struct Announces {
    name: String,
    listens: std::net::SocketAddr,
    made: Mutex<Option<Announced>>,
}

impl Served {
    /// The machine's own settings, read afresh from the default environment.
    fn machine_settings(&self) -> Option<MachineSettings> {
        let (shared, _) = self.environments.get(DEFAULT).ok()?;
        shared.keep_settings.as_ref()?.machine().ok()
    }

    /// The address the settings give for the frames of web page tabs.
    fn given_sites_address(&self) -> Option<String> {
        self.machine_settings()
            .map(|settings| settings.sites_address)
            .filter(|address| !address.is_empty())
    }

    /// Announces the server on the local network, or withdraws that, as the
    /// machine's settings say now.
    fn announce_as_set(&self) {
        let Some(announces) = &self.announces else {
            return;
        };
        // Held while the settings are read, so of two changes the later one stays.
        let mut made = announces.made.lock().unwrap();
        // Settings that do not read change nothing.
        let Some(settings) = self.machine_settings() else {
            return;
        };
        if !settings.announce {
            *made = None;
        } else if made.is_none() {
            let server = self.server.identity().fingerprint();
            // A device can still be given the address.
            *made = nearby::announce(&server, &announces.name, announces.listens).unwrap_or_else(
                |error| {
                    eprintln!("the server is not announced on the network: {error}");
                    None
                },
            );
        }
    }

    fn withdraw(&self) {
        if let Some(announces) = &self.announces {
            *announces.made.lock().unwrap() = None;
        }
    }

    /// Whether `page` can be opened now: one built into the program only while
    /// the default environment's settings, read afresh, say so.
    fn opens(&self, page: &crate::page::Page) -> bool {
        match page {
            crate::page::Page::Folder(_) => true,
            crate::page::Page::Built(_) => self
                .machine_settings()
                .is_some_and(|settings| settings.serve_page),
        }
    }
}

/// A paired device's link, counted among those it holds for as long as it is
/// routed.
struct DeviceLink {
    served: Arc<Served>,
    client: Fingerprint,
}

impl DeviceLink {
    fn hold(served: Arc<Served>, client: Fingerprint) -> Self {
        *served.linked.lock().unwrap().entry(client).or_default() += 1;
        let link = Self { served, client };
        link.keep();
        link
    }

    /// Keeps that the device is linked now.
    fn keep(&self) {
        if let Err(error) = self.served.peers.linked(&self.client) {
            eprintln!("when {} linked was not kept: {error}", self.client);
        }
    }
}

impl Drop for DeviceLink {
    fn drop(&mut self) {
        let mut linked = self.served.linked.lock().unwrap();
        if let Some(links) = linked.get_mut(&self.client) {
            *links -= 1;
            if *links == 0 {
                linked.remove(&self.client);
            }
        }
        drop(linked);
        // It was linked until now, however long ago it linked.
        self.keep();
    }
}

/// What the streams of one environment are served with.
pub(super) struct Shared {
    pub(super) requests: Option<Arc<dyn crate::requests::Preferences>>,
    pub(super) correspondence: Arc<adroit_delegation::Store>,
    pub(super) untold: crate::family::Untold,
    pub(super) unanswered: crate::family::Unanswered,
    scratch: Arc<crate::scratch::Scratch>,
    pub(super) sessions: Sessions,
    pub(super) terminals: Terminals,
    /// The terminals agents asked to be told of.
    pub(super) watches: crate::watches::Watches,
    /// The changes of how the sessions stand, numbered for those who follow them.
    changes: crate::changes::Changes,
    clones: crate::cloning::Clones,
    /// Other machines' files, as they are edited here.
    copies: crate::editing::Copies,
    blobs: Blobs,
    files: Arc<Files>,
    tickets: Arc<Tickets>,
    extensions: crate::extensions::Extensions,
    keep_settings: Option<Arc<dyn crate::settings::KeepSettings>>,
    profile_settings: Option<Arc<dyn crate::profiles::Store>>,
    places: Option<Arc<dyn crate::places::Source>>,
}

impl Shared {
    pub(super) async fn repository_id(&self, path: &str) -> Result<Option<String>, String> {
        self.extensions
            .machine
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
        // A socket's path appears when it is bound, before it listens, and a
        // client that connects in between is refused. So it is bound under a
        // name no client looks for, no longer than its own as a socket's path
        // is short, and moved into place once it listens; the move also
        // replaces a socket left behind by a server that is gone.
        let socket = state.join(name);
        let binding = socket.with_extension("bind");
        let _ = std::fs::remove_file(&binding);
        let listener = std::os::unix::net::UnixListener::bind(&binding)?;
        listener.set_nonblocking(true)?;
        std::fs::rename(&binding, &socket)?;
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
    let sites = config.sites.map(listener).transpose()?;
    let announces = match (config.announce, &tcp) {
        (Some(name), Some(tcp)) => Some(Announces {
            name,
            listens: tcp.local_addr()?,
            made: Mutex::default(),
        }),
        _ => None,
    };
    let sites_port = sites
        .as_ref()
        .map(|sites| sites.local_addr().map(|at| at.port()))
        .transpose()?;
    let served = Arc::new(Served {
        server: Server::new(identity, peers.clone()).with_limits(config.link),
        peers,
        announces,
        linked: Mutex::default(),
        environments: Arc::default(),
        store: config.environments,
        terminal_host: Arc::new(crate::terminals::HostProgram::new(
            terminals_in(&state),
            config.terminal_host,
        )),
        metrics: Arc::new(crate::metrics::Metrics::new(state.join("metrics"))),
        state: state.to_path_buf(),
        forgotten: tokio::sync::watch::Sender::new(()),
        service: config.service,
        installed: config.installed,
        restarting: tokio::sync::watch::Sender::new(false),
        closing: tokio::sync::watch::Sender::new(false),
        sites: sites_port,
        tailscale: crate::tailscale::Tailscale::new(config.tailscale, &state, sites_port),
        windows: Mutex::default(),
    });
    let listed = match &served.store {
        Some(store) => store.list().map_err(io::Error::other)?,
        None => Vec::new(),
    };
    let (default, others): (Vec<_>, Vec<_>) = listed.into_iter().partition(|one| one.id == DEFAULT);
    let default = default.into_iter().next().unwrap_or_else(|| Environment {
        id: DEFAULT.into(),
        name: "Default".into(),
        problem: None,
    });
    // A machine whose own settings do not open serves nothing, as before it
    // held others.
    let opened = open_shared(&served, DEFAULT, config.default).await?;
    served.environments.hold(Held::new(default, Ok(opened)));
    for listed in others {
        let held = open(&served, listed).await;
        served.environments.hold(held);
    }
    sweep_hosts(&served).await?;
    served.announce_as_set();
    let local = {
        let served = served.clone();
        async move {
            loop {
                let (stream, _) = unix.accept().await?;
                let Ok(origin) = local::origin_of(&stream) else {
                    continue;
                };
                let (read, write) = byte_stream(stream);
                tokio::spawn(admit(served.clone(), read, write, origin));
            }
        }
    };
    let remote = {
        let served = served.clone();
        async move {
            let Some(tcp) = tcp else {
                return std::future::pending().await;
            };
            loop {
                let (stream, _) = tcp.accept().await?;
                let (read, write) = byte_stream(stream);
                tokio::spawn(admit(served.clone(), read, write, Origin::Elsewhere));
            }
        }
    };
    let restart = {
        let mut asked = served.restarting.subscribe();
        async move {
            let _ = asked.wait_for(|restarting| *restarting).await;
            Ok(())
        }
    };
    let ending = served.clone();
    let agents = crate::mcp::serve(agent, served.clone());
    let page = Arc::new(config.page);
    let frames = {
        let served = served.clone();
        let page = page.clone();
        async move {
            let Some(sites) = sites else {
                return std::future::pending().await;
            };
            loop {
                let (mut stream, peer) = sites.accept().await?;
                let served = served.clone();
                let page = page.clone();
                tokio::spawn(async move {
                    let Ok(Ok(Some(head))) =
                        tokio::time::timeout(UPGRADE, crate::page::read_head(&mut stream)).await
                    else {
                        return;
                    };
                    let windows = served.windows.lock().unwrap().clone();
                    let page = page.as_ref().as_ref();
                    crate::page::answer_frame(stream, &head, page, &windows, peer.ip()).await;
                });
            }
        }
    };
    let browser = async move {
        let Some(web) = web else {
            return std::future::pending().await;
        };
        loop {
            let (mut stream, peer) = web.accept().await?;
            let served = served.clone();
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
                    let open = page.is_some_and(|page| served.opens(page));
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
                    admit(served, read, write, Origin::Elsewhere).await;
                }
            });
        }
    };
    tokio::select! {
        result = local => result,
        result = remote => result,
        result = browser => result,
        result = frames => result,
        result = agents => result,
        result = restart => result,
    }?;
    // The listeners went with the select above, so a client that relinks
    // on seeing its link close is refused and tries again, rather than
    // left in a listener's backlog to be reset when the listener goes.
    ending.withdraw();
    ending.closing.send_replace(true);
    // Each link gives its peer that long to take what it was sent.
    let _ = tokio::time::timeout(adroit_link::CLOSING * 2, ending.closing.closed()).await;
    Ok(())
}

/// Opens the environment `listed` with the settings its store keeps, or
/// holds why it cannot be.
pub(super) async fn open(served: &Arc<Served>, listed: Environment) -> Held {
    let opened = async {
        if let Some(problem) = &listed.problem {
            return Err(problem.clone());
        }
        let store = served
            .store
            .as_ref()
            .ok_or("this machine keeps no list of environments")?;
        let opening = store.open(
            &listed.id,
            &crate::environments::state_in(&served.state, &listed.id),
        )?;
        open_shared(served, &listed.id, opening)
            .await
            .map_err(|error| error.to_string())
    }
    .await;
    Held::new(listed, opened)
}

/// What the streams of the environment `id` are served with, and the tasks
/// that tend it until it is let go.
async fn open_shared(
    served: &Arc<Served>,
    id: &str,
    opening: Opening,
) -> io::Result<(Arc<Shared>, Vec<tokio::task::AbortHandle>)> {
    let state = crate::environments::state_in(&served.state, id);
    let sessions = crate::environments::sessions_in(&served.state, id);
    private_dir(&state)?;
    private_dir(&sessions)?;
    if let Some(source) = &opening.requests {
        source.activate(&state).map_err(io::Error::other)?;
    }
    let variables: Arc<dyn Variables> = Arc::new(Told::new(id, opening.variables));
    let env = variables.read().map_err(io::Error::other)?;
    let machine = Arc::new(adroit_extension_host::Host::start_on_machine(
        opening.extensions,
        Arc::new(crate::profiles::Told {
            source: opening.profile_source.clone(),
            fixed: opening.agents.clone(),
        }),
        env.clone(),
    ));
    let scratch = Arc::new(crate::scratch::Scratch::new(
        opening.scratch,
        opening.places.clone(),
    ));
    let terminals = Terminals::on(served.terminal_host.clone())
        .in_environment(id, variables.clone())
        .with_grouping(scratch.clone());
    let shared = Arc::new(Shared {
        requests: opening.requests,
        untold: Default::default(),
        unanswered: Default::default(),
        watches: Default::default(),
        scratch: scratch.clone(),
        correspondence: Arc::new(adroit_delegation::Store::open(&state.join("delegation"))?),
        sessions: Sessions {
            profile_source: opening.profile_source,
            default_profile: opening.default_profile,
            correspondence: Some(state.join("delegation")),
            grouping: Some(scratch),
            dir: sessions.clone(),
            host: opening.host,
            agents: opening.agents,
            max_entry: opening.max_entry,
            worktrees: Arc::new(crate::worktrees::Provided::new(machine.clone())),
            surroundings: Some(Arc::new(Around {
                id: id.into(),
                variables: variables.clone(),
                claims: served.state.join("claims"),
                environments: Arc::downgrade(&served.environments),
            })),
            asked: Default::default(),
            archive: Default::default(),
            plans: Default::default(),
        },
        terminals: match &opening.keep_settings {
            Some(settings) => terminals.with_settings(settings.clone()),
            None => terminals,
        },
        clones: crate::cloning::Clones::new(state.join("clones")).with_variables(variables),
        copies: crate::editing::Copies::open(state.join("edits"))?,
        changes: crate::changes::Changes::open(&state.join("changes.jsonl"))?,
        blobs: Blobs { dir: sessions },
        files: Arc::new(Files {
            home: std::env::home_dir(),
        }),
        tickets: Arc::default(),
        extensions: crate::extensions::Extensions::new(machine, env, opening.keep_extensions),
        keep_settings: opening.keep_settings,
        profile_settings: opening.profile_settings,
        places: opening.places,
    });
    // Before any is closed, which would otherwise find a session half moved.
    if let Err(error) = shared.sessions.finish_moves() {
        eprintln!("a workspace's move out of the environment {id} could not be finished: {error}");
    }
    let kept = opening.sessions_kept;
    close_idle(&shared.sessions, kept).await;
    let closing = tokio::spawn({
        let shared = shared.clone();
        async move {
            let mut every = tokio::time::interval(CLOSE_EVERY);
            every.tick().await;
            loop {
                every.tick().await;
                close_idle(&shared.sessions, kept).await;
            }
        }
    });
    // Polled as a watch is: a host can change how it stands with no word to
    // the server.
    let (listed, stands) = tokio::sync::watch::channel(Vec::new());
    // Apart from the look at the sessions, which telling a parent that has
    // to wake first must not hold up.
    let telling = tokio::spawn(crate::family::watch_over(shared.clone(), stands));
    let moving = tokio::spawn(crate::moves::watch_over(shared.clone(), listed.subscribe()));
    let terminals = tokio::spawn(crate::watches::watch_over(shared.clone()));
    let watching = tokio::spawn({
        let shared = shared.clone();
        async move {
            let mut every = tokio::time::interval(CHANGES_EVERY);
            loop {
                every.tick().await;
                if let SessionsReply::Sessions { sessions, .. } =
                    crate::family::answer(&shared, SessionsRequest::List).await
                {
                    let _ = shared.changes.observe(&sessions, crate::mcp::now_ms());
                    listed.send_replace(sessions);
                }
            }
        }
    });
    Ok((
        shared,
        vec![
            closing.abort_handle(),
            watching.abort_handle(),
            telling.abort_handle(),
            moving.abort_handle(),
            terminals.abort_handle(),
        ],
    ))
}

/// Copies no running host uses and that will start no new one go; the copy
/// of an updated program's predecessor stays while a session it hosts runs,
/// or while the terminal host it started runs.
async fn sweep_hosts(served: &Served) -> io::Result<()> {
    // The hosts of an environment that is not open cannot be asked what they
    // run from, so every copy stays while there may be one.
    let usable = served.environments.usable();
    let kept = match std::fs::read_dir(served.state.join("e")) {
        Ok(entries) => entries.count(),
        Err(error) if error.kind() == io::ErrorKind::NotFound => 0,
        Err(error) => return Err(error),
    };
    if !served.environments.all_usable() || kept >= usable.len() {
        return Ok(());
    }
    let mut keep = std::collections::BTreeSet::new();
    for shared in usable {
        keep.extend(shared.sessions.running_hosts().await?);
        keep.extend(shared.sessions.host.first().map(PathBuf::from));
        keep.extend(shared.terminals.running_host().await);
    }
    adroit_sessions::hosts::sweep(&hosts_in(&served.state), &keep)
}

fn listener(listener: std::net::TcpListener) -> io::Result<TcpListener> {
    listener.set_nonblocking(true)?;
    TcpListener::from_std(listener)
}

async fn admit<R: WireRead, W: WireWrite>(served: Arc<Served>, read: R, write: W, origin: Origin) {
    // A link that paired has done what it came for; the device links again
    // with its key.
    if let Ok(Accepted::Link(connection)) = served.server.accept(read, write, origin).await {
        let device = (origin != Origin::SameUser)
            .then(|| DeviceLink::hold(served.clone(), connection.remote()));
        route(connection, served, device.as_ref().map(|one| one.client)).await;
    }
}

/// Answers every stream the client opens on `connection`, until it closes
/// or its device is forgotten; `device` is the one it is of, unless it is of
/// the server's own user.
async fn route(mut connection: Connection, served: Arc<Served>, device: Option<Fingerprint>) {
    let mut forgotten = served.forgotten.subscribe();
    // A device forgotten since it was admitted is cut at once.
    forgotten.mark_changed();
    let mut closing = served.closing.subscribe();
    loop {
        tokio::select! {
            _ = async { closing.wait_for(|closing| *closing).await.is_ok() } => {
                // The answer to the restart is among what is sent first.
                connection.close().await;
                return;
            }
            stream = connection.accept() => {
                let Some(stream) = stream else { return };
                let served = served.clone();
                tokio::spawn(async move { answer(stream, &served, device).await });
            }
            Ok(()) = forgotten.changed() => {
                // Dropping the connection closes the link and every stream
                // on it.
                if device.is_some_and(|device| !served.peers.knows(&device)) {
                    return;
                }
            }
        }
    }
}

async fn answer(stream: Stream, served: &Arc<Served>, device: Option<Fingerprint>) {
    match stream.name() {
        "server" => answer_server(stream, served).await,
        // Only authenticated windows reach this router; agents have a separate entrance.
        "pairing" => {
            answer_once(stream, async |request| {
                let reply = crate::pairing::answer(
                    served.server.pairing(),
                    &served.peers,
                    device,
                    |client| served.linked.lock().unwrap().contains_key(client),
                    request,
                )
                .await;
                served.forgotten.send_replace(());
                reply
            })
            .await;
        }
        "metrics" => {
            answer_once(stream, async |asked: MetricsRequest| {
                let metrics = served.metrics.clone();
                tokio::task::spawn_blocking(move || metrics.answer(asked))
                    .await
                    .unwrap_or_else(|error| MetricsReply::Refused {
                        reason: error.to_string(),
                    })
            })
            .await;
        }
        "environments" => answer_environments(stream, served).await,
        // What a machine serves to itself is its own, whichever environment runs it.
        adroit_protocol::site::STREAM => crate::sites::answer(stream).await,
        opened => {
            let (id, name) = opened_in(opened);
            let name = name.to_string();
            match served.environments.get(id) {
                Ok((shared, mut open)) => tokio::select! {
                    () = answer_in(stream, &name, &shared, served) => {}
                    // Dropping the stream cuts it: what it was served with is gone.
                    _ = open.changed() => {}
                },
                Err(reason) => stream.reset(reason),
            }
        }
    }
}

async fn answer_server(stream: Stream, served: &Served) {
    let restarting = std::sync::atomic::AtomicBool::new(false);
    answer_once(stream, async |asked| match asked {
        ServerRequest::About => ServerReply::About {
            version: env!("CARGO_PKG_VERSION").into(),
            service: served.service,
            built: BUILT.and_then(|built| built.parse().ok()),
            replaced: served.installed.as_ref().and_then(Installed::replaced),
        },
        ServerRequest::Sites { origin } => match crate::page::window_origin(&origin) {
            Some(origin) => {
                served.windows.lock().unwrap().insert(origin);
                ServerReply::Sites {
                    port: served.sites,
                    address: served
                        .given_sites_address()
                        .or_else(|| served.tailscale.turned_on_at()),
                }
            }
            None => ServerReply::Refused {
                reason: format!("{origin} is no origin of a page"),
            },
        },
        ServerRequest::SitesAccess => {
            ServerReply::SitesAccess(served.tailscale.access(served.given_sites_address()).await)
        }
        ServerRequest::SetSitesAccess { on } => {
            ServerReply::SitesAccess(served.tailscale.set(on, served.given_sites_address()).await)
        }
        ServerRequest::Restart => {
            restarting.store(true, std::sync::atomic::Ordering::Relaxed);
            ServerReply::Restarting
        }
        ServerRequest::RestartTerminalHost => match served.terminal_host.restart().await {
            Ok(()) => ServerReply::TerminalHostRestarted,
            Err(reason) => ServerReply::Refused { reason },
        },
    })
    .await;
    // Once the answer is queued, so it leaves before the link closes.
    if restarting.into_inner() {
        served.restarting.send_replace(true);
    }
}

async fn answer_environments(mut stream: Stream, served: &Arc<Served>) {
    let Ok(Some(message)) = stream.recv().await else {
        return;
    };
    let Ok(request) = serde_json::from_slice::<EnvironmentsRequest>(&message) else {
        stream.reset("the request does not read");
        return;
    };
    if request == EnvironmentsRequest::Watch {
        watch(stream, || async { served.environments.listed() }).await;
        return;
    }
    send(&stream, &crate::environments::answer(served, request).await).await;
    stream.finish();
}

/// Answers a stream opened in an environment, named `name` there.
async fn answer_in(stream: Stream, name: &str, shared: &Arc<Shared>, served: &Served) {
    match name {
        "sessions" => answer_sessions(stream, shared, served).await,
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
        "blob" => answer_blob(stream, &shared.blobs, &shared.tickets).await,
        "file" => answer_file(stream, shared).await,
        "host" => answer_once(stream, crate::host::answer).await,
        "work" => adroit_work::serve(stream, &shared.extensions.machine).await,
        "terminals" => answer_terminals(stream, &shared.terminals).await,
        "editing" => answer_editing(stream, shared).await,
        "settings" => {
            answer_once(stream, async |asked| {
                let kept = shared.keep_settings.as_deref();
                let machine = matches!(asked, SettingsRequest::SetMachine { .. });
                let reply =
                    crate::settings::answer(asked, &shared.extensions, &shared.terminals, kept)
                        .await;
                if machine {
                    served.announce_as_set();
                }
                reply
            })
            .await;
        }
        "command" => {
            answer_once(stream, async |asked: CommandRequest| {
                let ran = shared.extensions.machine.command(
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
async fn answer_sessions(mut stream: Stream, shared: &Shared, served: &Served) {
    let sessions = &shared.sessions;
    let Ok(Some(message)) = stream.recv().await else {
        return;
    };
    let Ok(request) = serde_json::from_slice::<SessionsRequest>(&message) else {
        stream.reset("the request does not read");
        return;
    };
    if request == SessionsRequest::List {
        send(&stream, &crate::family::answer(shared, request).await).await;
        stream.finish();
        return;
    }
    if !matches!(request, SessionsRequest::Watch { .. }) {
        send(
            &stream,
            &answer_session_action(
                request,
                sessions,
                &shared.terminals,
                &shared.changes,
                served,
            )
            .await,
        )
        .await;
        stream.finish();
        return;
    }
    // Polled rather than told: whether a host waits, and whether it still
    // runs, is known only to the host, and a host can end with no word to
    // the server.
    watch(stream, || crate::family::answer(shared, request.clone())).await;
}

async fn answer_session_action(
    request: SessionsRequest,
    sessions: &Sessions,
    terminals: &Terminals,
    changes: &crate::changes::Changes,
    served: &Served,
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
        SessionsRequest::Launch(launch) => {
            match crate::launch::start(sessions, &launch, false).await {
                Ok(session) => crate::launch::settle(sessions, &session, &launch)
                    .await
                    .map(|()| SessionsReply::Started { session }),
                Err(reason) => Err(reason),
            }
        }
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
        SessionsRequest::DeleteWorktree { path } => {
            match crate::environments::unused(served, &path).await {
                Ok(()) => {
                    return sessions
                        .answer(SessionsRequest::DeleteWorktree { path })
                        .await;
                }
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
                .chain(crate::terminals::name_tag("Agent's own terminal"))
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
                Err(reason) => BlobReply::Refused { reason, kind: None },
            };
            send(&stream, &reply).await;
            stream.finish();
        }
        BlobRequest::Get { session, name } => {
            let (mime_type, size, file) = match blobs.get(&session, &name) {
                Ok(found) => found,
                Err(reason) => {
                    send(&stream, &BlobReply::Refused { reason, kind: None }).await;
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
                None => tickets.read(ticket, start, end).map_err(ReadRefused::from),
            })
            .await
            .unwrap_or_else(|error| Err(error.to_string().into()));
            let part = match part {
                Ok(part) => part,
                Err(ReadRefused { reason, kind }) => {
                    send(&stream, &BlobReply::Refused { reason, kind }).await;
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
    let extensions = shared.extensions.machine.as_ref();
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
                .filter_reply(crate::places::read(places.clone(), &shared.clones.env()).await);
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
        FileRequest::Send { paths, stage } => {
            let (put, mut messages) = tokio::sync::mpsc::channel(2);
            let reading = tokio::task::spawn_blocking(move || {
                let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
                adroit_files::send(&paths, stage.as_deref(), |message| {
                    put.blocking_send(message).is_ok()
                });
            });
            while let Some(message) = messages.recv().await {
                if stream.send(message).await.is_err() {
                    return;
                }
            }
            if let Err(error) = reading.await {
                stream.reset(error.to_string());
                return;
            }
        }
        FileRequest::Receive { folder, names } => {
            let reply = receive(&mut stream, folder, names)
                .await
                .unwrap_or_else(|reason| FileReply::Refused { reason });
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
        FileRequest::ReadText { path } => {
            let reply =
                tokio::task::spawn_blocking(move || adroit_files::read_text(Path::new(&path)))
                    .await
                    .unwrap_or_else(|error| FileReply::Refused {
                        reason: error.to_string(),
                    });
            send(&stream, &reply).await;
        }
        FileRequest::WriteText { path, text, over } => {
            let reply = tokio::task::spawn_blocking(move || {
                adroit_files::write_text(Path::new(&path), &text, &over)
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
            let paths = shared
                .clones
                .repositories()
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

/// Takes into `folder` the files the client passes on until it ends its side.
async fn receive(
    stream: &mut Stream,
    folder: String,
    names: Vec<String>,
) -> Result<FileReply, String> {
    let (receiver, taken) = tokio::task::spawn_blocking(move || {
        adroit_files::Receiver::begin(Path::new(&folder), &names)
    })
    .await
    .map_err(|e| e.to_string())??;
    let stage = receiver.stage();
    let (put, mut messages) = tokio::sync::mpsc::channel::<Vec<u8>>(2);
    let writing = tokio::task::spawn_blocking(move || {
        let mut receiver = receiver;
        while let Some(message) = messages.blocking_recv() {
            receiver.take(&message)?;
        }
        Ok::<_, String>(receiver.finish())
    });
    if !send(stream, &FileReply::Receiving { taken, stage }).await {
        return Err("the client left".into());
    }
    loop {
        match stream.recv().await {
            Ok(Some(message)) => {
                if put.send(message).await.is_err() {
                    break;
                }
            }
            Ok(None) => break,
            Err(e) => return Err(format!("the files did not all arrive: {e}")),
        }
    }
    drop(put);
    writing.await.map_err(|e| e.to_string())?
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

/// Answers an `editing` stream as [`answer_terminals`] answers a `terminals`
/// one.
async fn answer_editing(mut stream: Stream, shared: &Shared) {
    let Ok(Some(message)) = stream.recv().await else {
        return;
    };
    let Ok(request) = serde_json::from_slice::<EditingRequest>(&message) else {
        stream.reset("the request does not read");
        return;
    };
    if request == EditingRequest::Watch {
        watch(stream, || shared.copies.listed(&shared.terminals)).await;
        return;
    }
    let reply = match shared.extensions.window().await {
        Ok(window) => {
            crate::editing::answer(request, &shared.copies, window, &shared.terminals).await
        }
        Err(reason) => EditingReply::Refused { reason },
    };
    send(&stream, &reply).await;
    stream.finish();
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

/// How long the lock of a server that is gone may outlive it: a process it
/// was starting holds a copy of every open file until it runs its program,
/// and the lock with it.
const LET_GO: std::time::Duration = std::time::Duration::from_secs(2);

/// Holds the state folder `state` for this server while the file returned
/// is open; an error when another server holds it.
fn lock(state: &Path) -> io::Result<std::fs::File> {
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(state.join("server.lock"))?;
    let deadline = std::time::Instant::now() + LET_GO;
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(file),
            Err(std::fs::TryLockError::WouldBlock) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Err(std::fs::TryLockError::WouldBlock) => {
                return Err(io::Error::other(format!(
                    "another server already serves {}",
                    state.display()
                )));
            }
            Err(std::fs::TryLockError::Error(e)) => return Err(e),
        }
    }
}

/// Makes `dir`, readable by this user alone: it holds the server's key and
/// the sockets that admit this user's clients with no pairing.
pub(super) fn private_dir(dir: &Path) -> io::Result<()> {
    std::fs::create_dir_all(dir)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))?;
    }
    Ok(())
}
