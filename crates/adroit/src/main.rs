//! The adroit program.

use std::ffi::OsString;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use adroit_chat::{AgentSpec, Kind};
use adroit_editors::Editor;
use adroit_protocol::session::AcpRevision;
use adroit_protocol::terminals::TerminalsRequest;
use adroit_server::page::Page;
use adroit_vcs_provider::Vcs;
use clap::{Args, Parser, Subcommand};

mod environment_cli;
mod environments;
mod extensions;
mod history_import;
mod kept_settings;
mod machines;
mod mcp;
mod metrics_cli;
mod operator;
mod questions;
mod service;
mod session_cli;
mod settings;
mod terminal_cli;
mod themes;

/// The browser page built into this program; empty when none was built before it.
const PAGE: &[(&str, &[u8])] = include!(concat!(env!("OUT_DIR"), "/page.rs"));

#[derive(Parser)]
#[command(name = "adroit", version, about)]
struct Cli {
    /// Run a `session`, `terminal` or `environment` command on the machine
    /// of this name, as `machine list` lists them, rather than on this one.
    #[arg(long, value_name = "NAME")]
    machine: Option<String>,
    /// Run a `session` or `terminal` command in the machine's environment of
    /// this id, as `environment list` lists them [default: the one it is
    /// typed in, else the default one].
    #[arg(long, value_name = "ID")]
    environment: Option<String>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Args, Clone)]
struct State {
    /// The server's state folder [default: $XDG_STATE_HOME/adroit,
    /// else ~/.local/state/adroit].
    #[arg(long)]
    state: Option<PathBuf>,
}

impl State {
    /// The state folder, absolute: the server names paths in it to session
    /// hosts and to clients, and keeps the host copies it names there.
    fn resolve(self) -> Result<PathBuf, String> {
        let state = match self.state {
            Some(state) => state,
            None => {
                if let Some(places) = adroit_takeover::Places::find() {
                    adroit_takeover::take_over(&places)?;
                }
                default_state(std::env::var_os("XDG_STATE_HOME"), std::env::var_os("HOME"))
                    .ok_or("no state folder: set HOME or pass --state")?
            }
        };
        std::path::absolute(&state).map_err(|e| format!("{}: {e}", state.display()))
    }
}

/// The agent a session host runs, as the server set it up, with Claude Code
/// asking permission through this program.
fn host_agent(agent: adroit_chat::Agent) -> Result<AgentSpec, String> {
    let claude = matches!(agent.kind, Kind::Claude { .. });
    let mut spec = AgentSpec::new(agent);
    if claude {
        spec.permission_helper = adroit_chat::permission_helper()
            .map_err(|e| format!("this program could not be found: {e}"))?;
    }
    Ok(spec)
}

/// The ACP a session host speaks to its clients: v2, through the SDK
/// release this program is built with.
fn host_revision() -> AcpRevision {
    AcpRevision {
        protocol: 2,
        sdk: acp_adapter::revision::SDK_VERSION.into(),
    }
}

#[derive(Clone, Copy, PartialEq, Eq, clap::ValueEnum)]
enum Switch {
    On,
    Off,
}

#[derive(Subcommand)]
enum ServiceCommand {
    /// Write the service and start it, or restart it with what it now runs.
    Enable {
        #[command(flatten)]
        state: State,
        /// The options `serve` runs with, such as --listen or --page.
        #[arg(last = true)]
        serve: Vec<String>,
    },
    /// Stop the service and remove it; the sessions it ran go on.
    Disable {
        #[command(flatten)]
        state: State,
    },
    /// Restart the service, as after its program was updated.
    Restart,
    /// Set whether the service starts at login; the server running goes on.
    Login {
        #[command(flatten)]
        state: State,
        start: Switch,
    },
    /// Tell whether the service is written, runs, and starts at login.
    Status {
        #[command(flatten)]
        state: State,
        /// Print it as a JSON object.
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum Command {
    /// Import explicitly mapped old correspondence as inactive history.
    ImportCorrespondence {
        #[command(flatten)]
        state: State,
        /// The old Adroit schema-12 delegation database, read without changing it.
        #[arg(long)]
        from: PathBuf,
        /// JSON with a stable source name and old-code to current-session mappings.
        #[arg(long)]
        map: PathBuf,
    },
    /// Serve this machine's sessions to this user's clients and paired
    /// devices.
    Serve {
        #[command(flatten)]
        state: State,
        /// The settings file [default: $XDG_CONFIG_HOME/adroit/settings.toml,
        /// else ~/.config/adroit/settings.toml].
        #[arg(long)]
        settings: Option<PathBuf>,
        /// Where paired devices link.
        #[arg(long, default_value = "0.0.0.0:7413")]
        listen: SocketAddr,
        /// Admit only this user's clients on the local socket.
        #[arg(long, conflicts_with = "listen")]
        no_listen: bool,
        /// Where paired browsers link over WebSocket. On this machine only by
        /// default: a browser elsewhere reaches it through `tailscale serve`,
        /// which gives the page the HTTPS it needs.
        #[arg(long, default_value = "127.0.0.1:7414")]
        listen_web: SocketAddr,
        /// Admit no browser.
        #[arg(long, conflicts_with = "listen_web")]
        no_listen_web: bool,
        /// Where the files that run the frame of a web page tab are served, on
        /// this machine only, for a browser elsewhere to reach through an
        /// HTTPS address of its own [default: 127.0.0.1:7415, when free].
        #[arg(long, conflicts_with = "no_listen_web")]
        listen_sites: Option<SocketAddr>,
        /// The folder of a browser page to serve where browsers link, whatever
        /// the settings say, instead of the one built into this program, which
        /// the `serve_page` setting turns on.
        #[arg(long, conflicts_with = "no_listen_web")]
        page: Option<PathBuf>,
        /// Run by the user's service, which starts it again once it ends.
        #[arg(long, hide = true)]
        service: bool,
    },
    /// List this machine's sessions, and whether each runs and waits on you.
    Sessions {
        #[command(flatten)]
        state: State,
    },
    /// Stop a session so another client can continue it, and print what
    /// that client resumes it by: the agent, its folder and the agent's own
    /// id of the session, as JSON.
    Release {
        #[command(flatten)]
        state: State,
        /// The session's id, as `sessions` lists it.
        id: String,
    },
    /// Pair a device: accept its request and type the code it shows.
    Pair {
        #[command(flatten)]
        state: State,
        /// How long to accept requests.
        #[arg(long, default_value_t = 5)]
        minutes: u64,
    },
    /// Open this machine's page in its browser, pairing that browser with no
    /// code to type.
    Open {
        #[command(flatten)]
        state: State,
        /// The page's address, where `serve` serves it.
        #[arg(long, default_value = "http://127.0.0.1:7414/")]
        page: String,
        /// How long to wait for the browser to ask to pair.
        #[arg(long, default_value_t = 2)]
        minutes: u64,
    },
    /// Run the server as this user's service: from login, without a
    /// terminal, and again when it stops.
    Service {
        #[command(subcommand)]
        command: ServiceCommand,
    },
    /// Pair with other machines, and list, rename and forget them, so that
    /// `--machine` runs commands there.
    Machine {
        #[command(subcommand)]
        command: MachineCommand,
    },
    /// List, add, rename and delete the machine's environments, each with
    /// sessions, terminals and settings of its own.
    Environment {
        #[command(subcommand)]
        command: EnvironmentCommand,
    },
    /// List the devices paired with this machine.
    Devices {
        #[command(flatten)]
        state: State,
    },
    /// Show how fast this machine's windows reacted, for work on Adroit's speed
    Metrics {
        #[command(flatten)]
        state: State,
        /// How many days to take together, today included.
        #[arg(long, default_value_t = 14)]
        days: u32,
        /// Print every reaction as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Forget a paired device; it must pair again to link.
    Forget {
        #[command(flatten)]
        state: State,
        /// The device's fingerprint, as `devices` lists it.
        client: String,
    },
    /// Run one session: its agent, its log, and every client that watches it.
    SessionHost {
        /// The machine's live work-request settings source.
        #[arg(long)]
        request_settings_source: Option<PathBuf>,
        /// Inhibit idle system sleep while the session runs.
        #[arg(long)]
        keep_awake: bool,
        /// Retain private adapter state after this many seconds of idle time.
        #[arg(long)]
        checkpoint_after_seconds: Option<u64>,
        /// Sleep after checkpointing and draining handoff-capable relays.
        #[arg(long, requires = "checkpoint_after_seconds")]
        hibernate: bool,
        /// Where clients connect.
        #[arg(long, required_unless_present_any = ["list", "options"])]
        socket: Option<PathBuf>,
        /// The session's log.
        #[arg(long, required_unless_present_any = ["list", "options"])]
        log: Option<PathBuf>,
        /// About how many bytes the log keeps.
        #[arg(long, default_value_t = 64 << 20)]
        cap: u64,
        /// The most bytes one message may hold, from a client or from the
        /// agent.
        #[arg(long, default_value_t = adroit_session_host::run::MAX_ENTRY)]
        max_entry: u64,
        /// The directory the agent runs in [default: this one].
        #[arg(long)]
        cwd: Option<PathBuf>,
        /// The session the agent kept to continue, instead of a new one.
        #[arg(long)]
        resume: Option<String>,
        /// Restore private adapter state before admitting clients.
        #[arg(long, requires = "resume", conflicts_with = "list")]
        checkpoint: Option<PathBuf>,
        /// The directory the checkpoint was taken in, when the session has
        /// moved to `--cwd` since.
        #[arg(long, requires = "checkpoint")]
        checkpoint_cwd: Option<PathBuf>,
        /// Print the sessions the agent kept in the directory, as JSON, instead
        /// of running one.
        #[arg(long, conflicts_with_all = ["socket", "log", "resume"])]
        list: bool,
        /// Print the agent's opaque startup options, without opening a session.
        #[arg(long, conflicts_with_all = ["list", "socket", "log", "checkpoint", "config_options"])]
        options: bool,
        /// Initial ACP option entries as a JSON array.
        #[arg(long, conflicts_with_all = ["list", "options", "checkpoint"])]
        config_options: Option<String>,
        /// Read the agent, as adroit-chat describes it, and any private ACP
        /// setup metadata once from standard input, as JSON.
        #[arg(long, required = true)]
        startup_stdin: bool,
    },
    /// Serve a session's agent the tools that reach the machine's other
    /// sessions, over MCP; the session host names it to the agent.
    #[command(hide = true)]
    Mcp {
        #[command(flatten)]
        state: State,
    },
    /// Run one of Adroit's own extensions; the server starts it itself.
    #[command(hide = true)]
    Extension {
        #[command(subcommand)]
        which: Bundled,
    },
    /// List, read, prompt, wait on, end, rename and resume this machine's
    /// sessions.
    Session {
        #[command(subcommand)]
        command: SessionCommand,
    },
    /// List, start, stop, type into, read and wait on this machine's
    /// terminals.
    Terminal {
        #[command(subcommand)]
        command: TerminalCommand,
    },
    /// Keep this machine's terminals, apart from the server that starts it.
    TerminalHost {
        /// Where the server connects.
        #[arg(long)]
        socket: PathBuf,
    },
    /// Run a generation-bound native continuation in its terminal.
    #[command(hide = true)]
    NativeTui {
        #[arg(long)]
        request: PathBuf,
    },
}

#[derive(Subcommand)]
enum EnvironmentCommand {
    /// List the machine's environments.
    List {
        #[command(flatten)]
        state: State,
        /// Print them as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Add an environment, with sessions and settings of its own.
    Add {
        #[command(flatten)]
        state: State,
        /// Up to 16 lower-case letters, digits and `-`; it never changes.
        id: String,
        /// What it is called [default: its id].
        #[arg(long)]
        name: Option<String>,
    },
    /// Call an environment by another name.
    Rename {
        #[command(flatten)]
        state: State,
        id: String,
        name: String,
    },
    /// Delete an environment with its sessions' history and its settings.
    /// Nothing may run in it.
    Delete {
        #[command(flatten)]
        state: State,
        id: String,
    },
}

#[derive(Subcommand)]
enum MachineCommand {
    /// Pair with the machine at an address, and keep it under a name. Run
    /// `adroit pair` there and type the code this prints.
    Add {
        #[command(flatten)]
        state: State,
        /// Where its server links paired devices: a host, with a port unless
        /// it is 7413.
        address: String,
        /// What to call it [default: its host name].
        #[arg(long)]
        name: Option<String>,
    },
    /// List the machines paired with.
    List {
        #[command(flatten)]
        state: State,
        /// Print them as JSON.
        #[arg(long)]
        json: bool,
    },
    /// Call a machine by another name.
    Rename {
        #[command(flatten)]
        state: State,
        name: String,
        to: String,
    },
    /// Forget a machine; it must be added again to be reached.
    Remove {
        #[command(flatten)]
        state: State,
        name: String,
    },
}

#[derive(Subcommand)]
enum TerminalCommand {
    /// List this machine's terminals, and whether each still runs.
    List {
        #[command(flatten)]
        state: State,
    },
    /// Start a terminal, and print its id.
    Start {
        #[command(flatten)]
        state: State,
        /// The directory it runs in [default: this one].
        #[arg(long)]
        cwd: Option<PathBuf>,
        /// What it is for, as Adroit lists it [default: what runs in it].
        #[arg(long)]
        name: Option<String>,
        /// How many columns wide it starts; a window resizes it.
        #[arg(long, default_value_t = 80)]
        cols: u16,
        /// How many rows high it starts; a window resizes it.
        #[arg(long, default_value_t = 24)]
        rows: u16,
        /// The program it runs, and its arguments [default: your shell].
        #[arg(last = true)]
        command: Vec<String>,
    },
    /// Stop a terminal, hanging up its program.
    Stop {
        #[command(flatten)]
        state: State,
        /// The terminal's id, as `terminal list` lists it.
        id: String,
    },
    /// Type, paste and press keys into a terminal, in the order given, and
    /// return once it has taken them.
    Input {
        #[command(flatten)]
        state: State,
        /// The terminal's id, as `terminal list` lists it.
        id: String,
        /// Typed as it is: a newline is Enter.
        #[arg(long)]
        text: Vec<String>,
        /// Pasted, bracketed when the program asks for it.
        #[arg(long)]
        paste: Vec<String>,
        /// Keys pressed, as the keys file writes them: Tab, Shift+Tab, Ctrl+g.
        #[arg(long, num_args = 1..)]
        keys: Vec<String>,
        #[arg(long)]
        json: bool,
    },
    /// Print a terminal's screen as it is, without waiting.
    Screen {
        #[command(flatten)]
        state: State,
        /// The terminal's id, as `terminal list` lists it.
        id: String,
        #[arg(long)]
        json: bool,
    },
    /// Wait for a line of a terminal's output, on its screen or scrolled off
    /// it, and print it.
    Wait {
        #[command(flatten)]
        state: State,
        /// The terminal's id, as `terminal list` lists it.
        id: String,
        /// A line holding this, as it is written.
        #[arg(long, required_unless_present = "regex", conflicts_with = "regex")]
        text: Option<String>,
        /// A line this regular expression matches.
        #[arg(long)]
        regex: Option<String>,
        /// Only a line written or changed after the wait began.
        #[arg(long)]
        new: bool,
        /// How many seconds to wait.
        #[arg(long, default_value_t = 60)]
        timeout: u64,
        #[arg(long)]
        json: bool,
    },
}

#[derive(Subcommand)]
enum SessionCommand {
    /// Start a session, and print its name.
    Start {
        #[command(flatten)]
        state: State,
        /// Where it works [default: this folder].
        #[arg(long)]
        dir: Option<PathBuf>,
        /// Work in a new worktree of that folder, named so or after the
        /// prompt.
        #[arg(long, num_args = 0..=1, default_missing_value = "")]
        worktree: Option<String>,
        /// The revision the new worktree starts from.
        #[arg(long, requires = "worktree")]
        base: Option<String>,
        /// Its name.
        #[arg(long)]
        name: Option<String>,
        /// The profile it starts from.
        #[arg(long)]
        profile: Option<String>,
        /// The agent it runs, from that agent's default profile.
        #[arg(long)]
        agent: Option<String>,
        /// The model, for this launch only.
        #[arg(long)]
        model: Option<String>,
        /// The launch's permissions: default or read_only.
        #[arg(long, conflicts_with = "permissions_file")]
        permissions: Option<String>,
        /// Custom permissions, as the agent's own JSON.
        #[arg(long)]
        permissions_file: Option<PathBuf>,
        /// Accepted as Adroit's was: a start never moves a window.
        #[arg(long)]
        background: bool,
        #[arg(long)]
        json: bool,
        /// Its first prompt [default: read from standard input, if not a
        /// terminal].
        #[arg(last = true)]
        prompt: Vec<String>,
    },
    /// List the sessions that run.
    List {
        #[command(flatten)]
        state: State,
        /// Only those working in this folder or below it.
        #[arg(long)]
        dir: Option<PathBuf>,
        /// Those that have ended too.
        #[arg(long)]
        ended: bool,
        #[arg(long)]
        json: bool,
    },
    /// Show a session, running or ended, with its last turns.
    Show {
        #[command(flatten)]
        state: State,
        /// Its id, its code, or while it runs its name.
        session: String,
        /// How many of its last turns.
        #[arg(long, default_value_t = 1)]
        turns: usize,
        #[arg(long)]
        json: bool,
    },
    /// Ask a running session to go on, and return once it has the prompt.
    Send {
        #[command(flatten)]
        state: State,
        /// Its id, its code, or while it runs its name.
        session: String,
        /// The name of the program asking, which heads the prompt.
        #[arg(long)]
        from: Option<String>,
        #[arg(long)]
        json: bool,
        /// The prompt [default: read from standard input].
        #[arg(last = true)]
        prompt: Vec<String>,
    },
    /// Wait until the session's turn ends, it waits on you or it ends, and
    /// print it as it then stands; exit with 3 when the time runs out.
    Wait {
        #[command(flatten)]
        state: State,
        /// Its id, its code, or while it runs its name.
        session: String,
        /// How many seconds to wait.
        #[arg(long, default_value_t = 60)]
        timeout: u64,
        #[arg(long)]
        json: bool,
    },
    /// Print each change of how a session stands as it comes, one JSON
    /// object on a line.
    Watch {
        #[command(flatten)]
        state: State,
        /// Start after this change, as `seq` or `next` numbers it.
        #[arg(long)]
        since: Option<u64>,
        /// Wait a while for a change, print what there is, and stop.
        #[arg(long)]
        once: bool,
    },
    /// Answer what a session asks, in the user's stead.
    Answer {
        #[command(flatten)]
        state: State,
        session: String,
        /// What is answered, by the id `show` gives it [default: the one
        /// thing it asks].
        #[arg(long)]
        question: Option<String>,
        #[arg(long, group = "given")]
        allow: bool,
        #[arg(long, group = "given")]
        deny: bool,
        /// One of its options, by its id.
        #[arg(long, group = "given")]
        option: Option<String>,
        /// An answer in words: `field=text`, or an option's name.
        #[arg(long, group = "given")]
        reply: Vec<String>,
        #[arg(long)]
        json: bool,
    },
    /// Stop a session's turn, as the user would.
    Interrupt {
        #[command(flatten)]
        state: State,
        session: String,
        #[arg(long)]
        json: bool,
    },
    /// Delete an ended or sleeping session: listed no longer, and its log gone.
    Forget {
        #[command(flatten)]
        state: State,
        session: String,
        #[arg(long)]
        json: bool,
    },
    /// Print what a session logged, one JSON object on a line.
    Events {
        #[command(flatten)]
        state: State,
        session: String,
        /// The first entry to print, by its `seq`.
        #[arg(long, default_value_t = 1)]
        from: u64,
        /// Go on printing each entry as it is logged.
        #[arg(long)]
        follow: bool,
    },
    /// Continue a session in its agent's own interface, in a terminal the
    /// machine keeps, and print that terminal's id.
    Tui {
        #[command(flatten)]
        state: State,
        session: String,
        /// How many columns wide it starts; a window resizes it.
        #[arg(long, default_value_t = 80)]
        cols: u16,
        /// How many rows high it starts; a window resizes it.
        #[arg(long, default_value_t = 24)]
        rows: u16,
        #[arg(long)]
        json: bool,
    },
    /// Tell what the worktree a session works in changed over the branch
    /// it goes back to.
    Changes {
        #[command(flatten)]
        state: State,
        session: String,
        #[arg(long)]
        json: bool,
    },
    /// Put a running session to sleep, for its next prompt to wake.
    Sleep {
        #[command(flatten)]
        state: State,
        /// Its id, its code, or while it runs its name.
        session: String,
        #[arg(long)]
        json: bool,
    },
    /// End a session, keeping its conversation to resume.
    End {
        #[command(flatten)]
        state: State,
        /// Its id, its code, or while it runs its name.
        session: String,
        #[arg(long)]
        json: bool,
    },
    /// Name a session; an empty name lets its agent name it again.
    Rename {
        #[command(flatten)]
        state: State,
        /// Its id, its code, or while it runs its name.
        session: String,
        name: String,
        #[arg(long)]
        json: bool,
    },
    /// Run an ended session on, resuming its conversation.
    Resume {
        #[command(flatten)]
        state: State,
        /// Its id or its code.
        session: String,
        #[arg(long)]
        json: bool,
    },
}

/// Runs a `session` command, exiting with what it tells.
/// Makes the `session` or `terminal` command act on the machine called `name`.
fn reach(name: &str, command: &Command) -> Result<(), String> {
    if !matches!(
        command,
        Command::Session { .. } | Command::Terminal { .. } | Command::Environment { .. }
    ) {
        return Err("--machine runs only `session`, `terminal` and `environment` commands".into());
    }
    machines::reach(name);
    Ok(())
}

/// Makes the `session` or `terminal` command work in the environment `named`,
/// or else in the one it was typed in.
fn work_in(named: Option<String>, command: &Command) -> Result<(), String> {
    let works = matches!(command, Command::Session { .. } | Command::Terminal { .. });
    let id = match named {
        Some(_) if !works => {
            return Err("--environment runs only `session` and `terminal` commands".into());
        }
        Some(id) => id,
        // The one it was typed in is of this machine.
        None if !works || machines::elsewhere().is_some() => return Ok(()),
        None => match std::env::var(adroit_server::environments::VARIABLE) {
            Ok(id) => id,
            Err(_) => return Ok(()),
        },
    };
    adroit_protocol::environments::check_id(&id)?;
    environment_cli::work_in(&id);
    Ok(())
}

/// The folder a command was typed in, which names nothing on another machine.
fn here() -> Result<PathBuf, String> {
    if let Some(machine) = machines::elsewhere() {
        return Err(format!("name the folder on {machine} whole"));
    }
    std::env::current_dir().map_err(|e| e.to_string())
}

/// `path` made absolute against the folder the command was typed in; on
/// another machine only a path given whole names a folder there.
fn absolute(path: &Path) -> Result<PathBuf, String> {
    if path.is_absolute() {
        return Ok(path.to_path_buf());
    }
    std::path::absolute(here()?.join(path)).map_err(|e| e.to_string())
}

fn session(command: SessionCommand) -> Result<(), session_cli::Failure> {
    use std::io::Read;
    let runtime = tokio::runtime::Runtime::new().map_err(|e| e.to_string())?;
    match command {
        SessionCommand::Start {
            state,
            dir,
            worktree,
            base,
            name,
            profile,
            agent,
            model,
            permissions,
            permissions_file,
            background: _,
            json,
            prompt,
        } => {
            use std::io::IsTerminal;
            let state = state.resolve()?;
            let dir = match dir {
                Some(dir) => dir,
                None => here()?,
            };
            let dir = absolute(&dir)?;
            let permissions = match (permissions, permissions_file) {
                (Some(named), _) => Some(serde_json::Value::String(named)),
                (None, Some(file)) => {
                    let read =
                        std::fs::read(&file).map_err(|e| format!("{}: {e}", file.display()))?;
                    Some(
                        serde_json::from_slice(&read)
                            .map_err(|e| format!("{}: {e}", file.display()))?,
                    )
                }
                (None, None) => None,
            };
            let prompt = if !prompt.is_empty() {
                Some(prompt.join(" "))
            } else if std::io::stdin().is_terminal() {
                None
            } else {
                let mut read = String::new();
                std::io::stdin()
                    .read_to_string(&mut read)
                    .map_err(|e| e.to_string())?;
                Some(read)
            };
            let launch = adroit_protocol::sessions::Launch {
                cwd: dir.display().to_string(),
                profile,
                agent,
                model,
                permissions,
                worktree,
                base,
                name,
            };
            runtime.block_on(session_cli::start(&state, launch, prompt.as_deref(), json))
        }
        SessionCommand::List {
            state,
            dir,
            ended,
            json,
        } => {
            let state = state.resolve()?;
            let dir = dir.map(|dir| absolute(&dir)).transpose()?;
            runtime.block_on(session_cli::list(&state, dir.as_deref(), ended, json))
        }
        SessionCommand::Show {
            state,
            session,
            turns,
            json,
        } => {
            let state = state.resolve()?;
            runtime.block_on(session_cli::show(&state, &session, turns, json))
        }
        SessionCommand::Send {
            state,
            session,
            from,
            json,
            prompt,
        } => {
            let state = state.resolve()?;
            let prompt = if prompt.is_empty() {
                let mut read = String::new();
                std::io::stdin()
                    .read_to_string(&mut read)
                    .map_err(|e| e.to_string())?;
                read
            } else {
                prompt.join(" ")
            };
            runtime.block_on(session_cli::send(
                &state,
                &session,
                from.as_deref(),
                &prompt,
                json,
            ))
        }
        SessionCommand::Wait {
            state,
            session,
            timeout,
            json,
        } => {
            let state = state.resolve()?;
            runtime.block_on(session_cli::wait(
                &state,
                &session,
                std::time::Duration::from_secs(timeout),
                json,
            ))
        }
        SessionCommand::Watch { state, since, once } => {
            let state = state.resolve()?;
            runtime.block_on(session_cli::watch(&state, since, once))
        }
        SessionCommand::Answer {
            state,
            session,
            question,
            allow,
            deny,
            option,
            reply,
            json,
        } => {
            let state = state.resolve()?;
            let given = match (allow, deny, option) {
                (true, _, _) => questions::Given::Allow,
                (_, true, _) => questions::Given::Deny,
                (_, _, Some(option)) => questions::Given::Option(option),
                _ if !reply.is_empty() => questions::Given::Replies(reply),
                _ => {
                    return Err(session_cli::Failure {
                        code: 2,
                        message: "say the answer with --allow, --deny, --option or --reply".into(),
                    });
                }
            };
            runtime.block_on(session_cli::answer(
                &state,
                &session,
                question.as_deref(),
                &given,
                json,
            ))
        }
        SessionCommand::Interrupt {
            state,
            session,
            json,
        } => {
            let state = state.resolve()?;
            runtime.block_on(session_cli::interrupt(&state, &session, json))
        }
        SessionCommand::Forget {
            state,
            session,
            json,
        } => {
            let state = state.resolve()?;
            runtime.block_on(session_cli::forget(&state, &session, json))
        }
        SessionCommand::Events {
            state,
            session,
            from,
            follow,
        } => {
            let state = state.resolve()?;
            runtime.block_on(session_cli::events(&state, &session, from, follow))
        }
        SessionCommand::Tui {
            state,
            session,
            cols,
            rows,
            json,
        } => {
            let state = state.resolve()?;
            runtime.block_on(session_cli::tui(&state, &session, cols, rows, json))
        }
        SessionCommand::Changes {
            state,
            session,
            json,
        } => {
            let state = state.resolve()?;
            runtime.block_on(session_cli::changes(&state, &session, json))
        }
        SessionCommand::Sleep {
            state,
            session,
            json,
        } => {
            let state = state.resolve()?;
            runtime.block_on(session_cli::sleep(&state, &session, json))
        }
        SessionCommand::End {
            state,
            session,
            json,
        } => {
            let state = state.resolve()?;
            runtime.block_on(session_cli::end(&state, &session, json))
        }
        SessionCommand::Rename {
            state,
            session,
            name,
            json,
        } => {
            let state = state.resolve()?;
            runtime.block_on(session_cli::rename(&state, &session, &name, json))
        }
        SessionCommand::Resume {
            state,
            session,
            json,
        } => {
            let state = state.resolve()?;
            runtime.block_on(session_cli::resume(&state, &session, json))
        }
    }
}

/// The server's state folder and the session's id, for a host listening
/// where the server keeps the sessions of one of its environments; none
/// for a host run on its own, which has no server to reach.
fn served(socket: &std::path::Path) -> Option<(&std::path::Path, &str)> {
    let sessions = socket.parent()?;
    if socket.extension()? != "sock" {
        return None;
    }
    Some((
        adroit_server::environments::machine_of(sessions)?,
        socket.file_stem()?.to_str()?,
    ))
}

/// The agent set up under `id` in the settings the server of the state
/// folder the sign-in names runs with, as a sign-in adroit-chat starts from
/// a terminal names it. A sign-in the server started that cannot read its
/// agent ends there: adroit-chat would otherwise sign the kind's own account
/// in, which may not be the profile's.
fn set_up_agent(id: &str) -> Option<adroit_chat::Agent> {
    let state = std::env::var_os(adroit_sessions::sessions::SIGN_IN_STATE);
    match sign_in_agent(state.as_deref(), id) {
        Ok(agent) => agent,
        Err(error) => {
            eprintln!("adroit: the sign-in cannot start: {error}");
            std::process::exit(1);
        }
    }
}

/// The agent `id` names in the settings the server of `state` runs with;
/// none for a sign-in no server started.
fn sign_in_agent(
    state: Option<&std::ffi::OsStr>,
    id: &str,
) -> Result<Option<adroit_chat::Agent>, String> {
    let Some(state) = state else {
        return Ok(None);
    };
    let source = settings::request_source(Path::new(state));
    let path: PathBuf = std::fs::read(&source)
        .map_err(|error| format!("{}: {error}", source.display()))
        .and_then(|bytes| serde_json::from_slice(&bytes).map_err(|error| error.to_string()))?;
    if !path.is_absolute() {
        return Err(format!(
            "the settings are not named whole: {}",
            path.display()
        ));
    }
    settings::load_required(&path)?
        .agents
        .remove(id)
        .map(Some)
        .ok_or_else(|| format!("no agent named {id} is set up on this machine"))
}

/// Runs the sign-in adroit-chat starts from a terminal, when `args` name
/// one, and gives its exit code.
fn sign_in_from_terminal(args: &[OsString]) -> Result<Option<i32>, String> {
    let ran = || -> std::io::Result<Option<i32>> {
        if let Some(code) = adroit_chat::run_claude_login(args, set_up_agent)? {
            return Ok(Some(code));
        }
        if let Some(code) = adroit_chat::run_codex_login(args, set_up_agent)? {
            return Ok(Some(code));
        }
        if let Some(code) = adroit_chat::run_goose_login(args, set_up_agent)? {
            return Ok(Some(code));
        }
        if let Some(code) = adroit_chat::run_qwen_login(args, set_up_agent)? {
            return Ok(Some(code));
        }
        adroit_chat::run_antigravity_login(args, set_up_agent)
    };
    ran().map_err(|e| format!("native sign-in could not start: {e}"))
}

fn main() -> ExitCode {
    let args: Vec<OsString> = std::env::args_os().collect();
    match adroit_chat::serve_permission_tool(&args) {
        Ok(false) => {}
        Ok(true) => return ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("adroit: {e}");
            return ExitCode::FAILURE;
        }
    }
    match sign_in_from_terminal(&args) {
        Ok(None) => {}
        Ok(Some(code)) => return ExitCode::from(u8::try_from(code).unwrap_or(1)),
        Err(e) => {
            eprintln!("adroit: {e}");
            return ExitCode::FAILURE;
        }
    }
    let Cli {
        machine,
        environment,
        command,
    } = Cli::parse_from(args);
    if let Some(name) = machine
        && let Err(e) = reach(&name, &command)
    {
        eprintln!("adroit: {e}");
        return ExitCode::FAILURE;
    }
    if let Err(e) = work_in(environment, &command) {
        eprintln!("adroit: {e}");
        return ExitCode::FAILURE;
    }
    if let Command::Session { command } = command {
        return match session(command) {
            Ok(()) => ExitCode::SUCCESS,
            Err(failure) => {
                eprintln!("adroit: {}", failure.message);
                ExitCode::from(failure.code)
            }
        };
    }
    match run(command) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("adroit: {e}");
            ExitCode::FAILURE
        }
    }
}

/// This program as it was called: through the link a package manager keeps,
/// which an update moves to the new program, rather than the program the
/// link names now.
fn invoked() -> Result<PathBuf, String> {
    let called = std::env::args_os().next().map(PathBuf::from);
    let found = called.and_then(|called| {
        if called.components().count() > 1 {
            return std::path::absolute(called).ok();
        }
        std::env::split_paths(&std::env::var_os("PATH")?)
            .map(|dir| dir.join(&called))
            .find(|program| program.is_file())
    });
    match found {
        Some(program) => Ok(program),
        None => std::env::current_exe().map_err(|e| format!("cannot find this program: {e}")),
    }
}

/// Replaces this process with this program as it was called, given the
/// arguments it was given, so an updated program file is what runs; what it
/// says when it cannot.
fn run_again() -> String {
    use std::os::unix::process::CommandExt;
    let program = match invoked() {
        Ok(program) => program,
        Err(reason) => return reason,
    };
    let mut arguments = std::env::args_os();
    let mut again = std::process::Command::new(&program);
    if let Some(called) = arguments.next() {
        again.arg0(called);
    }
    let error = again.args(arguments).exec();
    format!("cannot run {} again: {error}", program.display())
}

/// The service of the server in `state` as this program would run it.
fn service_unit(state: State, serve: Vec<String>) -> Result<service::Unit, String> {
    let state = state.resolve()?;
    let home = std::env::home_dir().ok_or("no home folder")?;
    let plan = service::Plan {
        program: invoked()?,
        state,
        serve,
        environment: [("PATH", Some("/usr/bin:/bin")), ("XDG_CONFIG_HOME", None)]
            .into_iter()
            .filter_map(|(name, otherwise)| {
                let value = std::env::var(name).ok().or(otherwise.map(str::to_string))?;
                Some((name.to_string(), value))
            })
            .collect(),
        home: home.clone(),
        config: service::manager_config(&service::System, &home),
        dir: std::env::current_dir().map_err(|e| e.to_string())?,
    };
    Ok(service::unit(&plan, service::Platform::current()))
}

fn machine(command: MachineCommand, runtime: &tokio::runtime::Runtime) -> Result<(), String> {
    match command {
        MachineCommand::Add {
            state,
            address,
            name,
        } => {
            let state = state.resolve()?;
            let added =
                runtime.block_on(machines::add(&state, &address, name.as_deref(), |code| {
                    println!("Run `adroit pair` on {address} and type this code there: {code}");
                }))?;
            println!("Paired with {} at {}.", added.name, added.address);
            Ok(())
        }
        MachineCommand::List { state, json } => {
            let listed = machines::list(&state.resolve()?)?;
            if json {
                println!(
                    "{}",
                    serde_json::to_string(&listed).map_err(|e| e.to_string())?
                );
            } else {
                for machine in listed {
                    println!("{}\t{}\t{}", machine.name, machine.address, machine.server);
                }
            }
            Ok(())
        }
        MachineCommand::Rename { state, name, to } => {
            machines::rename(&state.resolve()?, &name, &to)
        }
        MachineCommand::Remove { state, name } => machines::remove(&state.resolve()?, &name),
    }
}

fn service(command: ServiceCommand) -> Result<(), String> {
    let platform = service::Platform::current();
    match command {
        ServiceCommand::Enable { state, serve } => {
            let home = std::env::home_dir().ok_or("no home folder")?;
            service::retire(&home, platform, &service::System)?;
            let folder = state.clone().resolve()?;
            // Where it writes what it reports, before it first runs.
            use std::os::unix::fs::DirBuilderExt;
            std::fs::DirBuilder::new()
                .recursive(true)
                .mode(0o700)
                .create(&folder)
                .map_err(|e| format!("{}: {e}", folder.display()))?;
            let unit = service_unit(state, serve)?;
            service::enable(&unit, platform, &service::System)?;
            println!("{}", unit.file.display());
            Ok(())
        }
        ServiceCommand::Disable { state } => service::disable(
            &service_unit(state, Vec::new())?,
            platform,
            &service::System,
        ),
        ServiceCommand::Restart => {
            let home = std::env::home_dir().ok_or("no home folder")?;
            service::restart(&home, platform, &service::System)
        }
        ServiceCommand::Login { state, start } => service::set_login(
            &service_unit(state, Vec::new())?,
            platform,
            start == Switch::On,
            &service::System,
        ),
        ServiceCommand::Status { state, json } => {
            let unit = service_unit(state, Vec::new())?;
            let status = service::status(&unit, platform, &service::System)?;
            if json {
                println!(
                    "{}",
                    serde_json::to_string(&status).map_err(|e| e.to_string())?
                );
                return Ok(());
            }
            println!(
                "{}: {}{}",
                unit.file.display(),
                match (status.written, status.running) {
                    (true, true) => "runs",
                    (true, false) => "written, not running",
                    (false, true) => "runs, but its file is gone",
                    (false, false) => "not written",
                },
                if status.written && !status.login {
                    ", not started at login"
                } else {
                    ""
                }
            );
            Ok(())
        }
    }
}

/// Where the frames of web page tabs are served unless told otherwise.
const SITES: SocketAddr =
    SocketAddr::new(std::net::IpAddr::V4(std::net::Ipv4Addr::LOCALHOST), 7415);

fn run(command: Command) -> Result<(), String> {
    // Run before any runtime of this program's: felis's daemon builds its
    // own, and sets up its own logging.
    if let Command::TerminalHost { socket } = &command {
        return adroit_term::serve(socket);
    }
    if let Command::NativeTui { request } = &command {
        return adroit_sessions::sessions::run_native_tui(request);
    }
    let runtime = tokio::runtime::Runtime::new().map_err(|e| e.to_string())?;
    match command {
        Command::Serve {
            state,
            settings,
            listen,
            no_listen,
            listen_web,
            no_listen_web,
            listen_sites,
            page,
            service,
        } => {
            let state = state.resolve()?;
            let settings = settings
                .or_else(|| {
                    settings::default_path(
                        std::env::var_os("XDG_CONFIG_HOME"),
                        std::env::var_os("HOME"),
                    )
                })
                .ok_or("no settings file: set HOME or pass --settings")?;
            let link = settings::load(&settings)?.link;
            // Session hosts are this same program, so a host always speaks
            // the envelope of the server that started it. The terminal host
            // is too: felis's daemon is built into it, rather than run as
            // felis's own binary, so the felis it speaks is the felis the
            // server attaches with, and nothing else needs installing.
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let installed = invoked()
                .ok()
                .and_then(adroit_server::serve::Installed::new);
            let bind = |address: SocketAddr, off: bool| {
                (!off)
                    .then(|| {
                        std::net::TcpListener::bind(address)
                            .map_err(|e| format!("cannot listen on {address}: {e}"))
                    })
                    .transpose()
            };
            let tcp = bind(listen, no_listen)?;
            let web = bind(listen_web, no_listen_web)?;
            let sites = match listen_sites {
                Some(address) => bind(address, false)?,
                // Web page tabs in a browser are not worth refusing everything else for.
                None => bind(SITES, no_listen_web).unwrap_or_else(|error| {
                    eprintln!("web pages open in no browser's tab: {error}");
                    None
                }),
            };
            // Listening first: the copy below reads the whole program, which
            // takes seconds for a large one, and a client linking meanwhile
            // waits to be admitted rather than finding no server.
            let listening = adroit_server::serve::listen(&state).map_err(|e| e.to_string())?;
            // Hosts run from a copy kept per version, so updating this
            // program leaves the hosts that run untouched.
            let program =
                adroit_sessions::hosts::install(&exe, &adroit_server::serve::hosts_in(&state))
                    .map_err(|e| format!("cannot copy {} for session hosts: {e}", exe.display()))?;
            use adroit_server::environments::Store;
            let environments = std::sync::Arc::new(environments::EnvironmentFiles::new(
                std::sync::Arc::new(kept_settings::SettingsFile::new(&settings)),
                program.clone(),
                data_folder(std::env::var_os("XDG_DATA_HOME"), std::env::var_os("HOME")),
            ));
            let default = environments.open(adroit_protocol::environments::DEFAULT, &state)?;
            runtime
                .block_on(adroit_server::serve::serve_on(
                    listening,
                    adroit_server::serve::Config {
                        default,
                        environments: Some(environments),
                        state,
                        terminal_host: vec![program.display().to_string(), "terminal-host".into()],
                        link: adroit_link::Limits {
                            queued: link.max_queued,
                        },
                        tcp,
                        announce: Some(adroit_link::machine_name()),
                        web,
                        sites,
                        tailscale: adroit_server::tailscale::programs(),
                        page: page
                            .map(Page::Folder)
                            .or((!PAGE.is_empty()).then_some(Page::Built(PAGE))),
                        service,
                        installed,
                    },
                ))
                .map_err(|e| e.to_string())?;
            // Asked to restart. A service manager starts it again once it
            // ends; with none, it runs again in this same process.
            if service {
                return Ok(());
            }
            // Its tasks dropped first, so the extensions they hold end with them.
            runtime.shutdown_timeout(std::time::Duration::from_secs(1));
            Err(run_again())
        }
        Command::Pair { state, minutes } => {
            let state = state.resolve()?;
            runtime.block_on(operator::pair(&state, minutes))
        }
        Command::Open {
            state,
            page,
            minutes,
        } => {
            let state = state.resolve()?;
            runtime.block_on(operator::open(&state, &page, minutes))
        }
        Command::ImportCorrespondence { state, from, map } => {
            let report = history_import::import(&state.resolve()?, &from, &map)?;
            println!(
                "{}",
                serde_json::to_string(&report).map_err(|error| error.to_string())?
            );
            Ok(())
        }
        Command::Sessions { state } => {
            let state = state.resolve()?;
            runtime.block_on(operator::sessions(&state))
        }
        Command::Release { state, id } => {
            let state = state.resolve()?;
            runtime.block_on(operator::release(&state, id))
        }
        Command::Devices { state } => {
            let state = state.resolve()?;
            runtime.block_on(operator::devices(&state))
        }
        Command::Metrics { state, days, json } => {
            let state = state.resolve()?;
            runtime.block_on(metrics_cli::run(&state, days, json))
        }
        Command::Machine { command } => machine(command, &runtime),
        Command::Environment { command } => {
            use adroit_protocol::environments::EnvironmentsRequest;
            let (state, request, json) = match command {
                EnvironmentCommand::List { state, json } => {
                    (state, EnvironmentsRequest::List, json)
                }
                EnvironmentCommand::Add { state, id, name } => {
                    (state, EnvironmentsRequest::Add { id, name }, false)
                }
                EnvironmentCommand::Rename { state, id, name } => {
                    (state, EnvironmentsRequest::Rename { id, name }, false)
                }
                EnvironmentCommand::Delete { state, id } => {
                    (state, EnvironmentsRequest::Delete { id }, false)
                }
            };
            runtime.block_on(environment_cli::run(&state.resolve()?, request, json))
        }
        Command::Service { command } => service(command),
        Command::Forget { state, client } => {
            let state = state.resolve()?;
            runtime.block_on(operator::forget(&state, client))
        }
        Command::SessionHost {
            request_settings_source,
            keep_awake,
            checkpoint_after_seconds,
            hibernate,
            checkpoint,
            checkpoint_cwd,
            socket,
            log,
            cap,
            max_entry,
            cwd,
            resume,
            list,
            options,
            config_options,
            startup_stdin: _,
        } => {
            let startup = {
                use std::io::Read;
                let mut bytes = Vec::new();
                std::io::stdin()
                    .lock()
                    .take((adroit_sessions::startup::MAX_STARTUP_BYTES + 1) as u64)
                    .read_to_end(&mut bytes)
                    .map_err(|_| "the private startup context could not be read")?;
                adroit_sessions::startup::HostStartup::read(&bytes)?
            };
            let startup_meta = startup.meta;
            if hibernate && !list && !adroit_sessions::sessions::owns_host_group() {
                return Err("a hibernating host must lead its own process group".into());
            }
            let agent = host_agent(startup.agent)?;
            if options {
                let cwd = cwd
                    .as_deref()
                    .map(std::path::absolute)
                    .transpose()
                    .map_err(|error| error.to_string())?
                    .unwrap_or(std::env::current_dir().map_err(|error| error.to_string())?);
                let options = runtime
                    .block_on(adroit_session_host::run::options_with_meta(
                        agent,
                        &cwd,
                        resume.as_deref(),
                        startup_meta.as_ref(),
                    ))
                    .map_err(|error| error.to_string())?;
                println!(
                    "{}",
                    serde_json::to_string(&options).map_err(|error| error.to_string())?
                );
                return Ok(());
            }
            let config_options: Vec<serde_json::Value> = config_options
                .as_deref()
                .map(serde_json::from_str)
                .transpose()
                .map_err(|error| format!("invalid initial options: {error}"))?
                .unwrap_or_default();
            if list {
                let cwd = match cwd {
                    Some(cwd) => std::path::absolute(cwd).map_err(|e| e.to_string())?,
                    None => std::env::current_dir().map_err(|e| e.to_string())?,
                };
                let kept = runtime
                    .block_on(adroit_session_host::run::kept(agent, &cwd))
                    .map_err(|e| e.to_string())?;
                println!("{}", serde_json::Value::Array(kept));
                return Ok(());
            }
            if let Ok(path) = std::env::var("ADROIT_HOST_RECORD") {
                let instance = std::env::var("ADROIT_HOST_INSTANCE")
                    .map_err(|_| "a managed host needs its launch instance".to_string())?;
                runtime
                    .block_on(adroit_sessions::sessions::await_launch_record(
                        std::path::Path::new(&path),
                        &instance,
                    ))
                    .map_err(|error| error.to_string())?;
            }
            let (Some(socket), Some(log)) = (socket, log) else {
                return Err("a session host needs --socket and --log".into());
            };
            let mcp_servers = match (served(&socket), std::env::var(mcp::SECRET_VARIABLE).ok()) {
                (Some((state, _id)), Some(secret)) => {
                    let program = std::env::current_exe().map_err(|e| e.to_string())?;
                    vec![mcp::server_for(&program, state, &secret)]
                }
                _ => Vec::new(),
            };
            runtime
                .block_on(adroit_session_host::run::run(
                    adroit_session_host::run::Config {
                        requests: request_settings_source.map(|path| {
                            std::sync::Arc::new(move || settings::receives_requests(&path))
                                as std::sync::Arc<dyn Fn() -> bool + Send + Sync>
                        }),
                        correspondence: match (
                            std::env::var_os("ADROIT_CORRESPONDENCE_DIR"),
                            std::env::var("ADROIT_CONVERSATION_CODE").ok(),
                        ) {
                            (Some(dir), Some(code)) => {
                                Some(adroit_session_host::run::Correspondence {
                                    dir: dir.into(),
                                    code,
                                })
                            }
                            (None, None) => None,
                            _ => return Err(
                                "a managed inbox needs both its directory and conversation code"
                                    .into(),
                            ),
                        },
                        keep_awake,
                        hibernate,
                        instance: std::env::var("ADROIT_HOST_INSTANCE").ok(),
                        checkpoint_after: checkpoint_after_seconds
                            .map(std::time::Duration::from_secs),
                        checkpoint,
                        checkpoint_cwd,
                        socket,
                        log,
                        cap,
                        max_entry,
                        agent,
                        cwd,
                        resume,
                        config_options,
                        startup_meta,
                        acp: host_revision(),
                        mcp_servers,
                    },
                ))
                .map_err(|e| {
                    if adroit_session_host::handshake::needs_sign_in(&e) {
                        eprintln!("adroit: {e}");
                        std::process::exit(adroit_protocol::session::host::SIGN_IN_REQUIRED.into());
                    }
                    e.to_string()
                })
                .and_then(|end| match end {
                    adroit_session_host::run::End::Ended => Ok(()),
                    adroit_session_host::run::End::Sleeping => {
                        adroit_sessions::sessions::end_own_host_group()
                            .map_err(|error| error.to_string())
                    }
                })
        }
        Command::Mcp { state } => runtime.block_on(mcp::serve(state.resolve()?)),
        Command::Extension { which } => runtime
            .block_on(async {
                match which {
                    Bundled::Resources => adroit_resources::run().await,
                    Bundled::Github => adroit_github::run().await,
                    Bundled::UsageLimits => adroit_usage_limits::run().await,
                    Bundled::Git => adroit_vcs_provider::run(Vcs::Git).await,
                    Bundled::Jj => adroit_vcs_provider::run(Vcs::Jj).await,
                    Bundled::Neovim => adroit_editors::run(Editor::Neovim).await,
                    Bundled::Helix => adroit_editors::run(Editor::Helix).await,
                    Bundled::Emacs => adroit_editors::run(Editor::Emacs).await,
                    Bundled::OtherEditor => adroit_editors::run(Editor::Other).await,
                }
            })
            .map_err(|e| e.to_string()),
        Command::Terminal { command } => match command {
            TerminalCommand::List { state } => {
                let state = state.resolve()?;
                runtime.block_on(operator::terminals(&state))
            }
            TerminalCommand::Start {
                state,
                cwd,
                name,
                cols,
                rows,
                command,
            } => {
                let state = state.resolve()?;
                let cwd = match cwd {
                    Some(cwd) => cwd,
                    None => here()?,
                };
                // The server takes absolute paths only, and resolves none
                // against a folder of its own.
                let cwd = absolute(&cwd)?;
                runtime.block_on(operator::start_terminal(
                    &state,
                    TerminalsRequest::Start {
                        cwd: cwd.display().to_string(),
                        command,
                        cols,
                        rows,
                        session: None,
                        name,
                    },
                ))
            }
            TerminalCommand::Stop { state, id } => {
                let state = state.resolve()?;
                runtime.block_on(operator::stop_terminal(&state, id))
            }
            TerminalCommand::Input {
                state, id, json, ..
            } => {
                let state = state.resolve()?;
                let args: Vec<String> = std::env::args().skip_while(|arg| arg != "input").collect();
                let parts = terminal_cli::parts(&args);
                runtime.block_on(terminal_cli::input(&state, &id, &parts, json))
            }
            TerminalCommand::Screen { state, id, json } => {
                let state = state.resolve()?;
                runtime.block_on(terminal_cli::screen(&state, &id, json))
            }
            TerminalCommand::Wait {
                state,
                id,
                text,
                regex,
                new,
                timeout,
                json,
            } => {
                let state = state.resolve()?;
                let wanted = match (text, regex) {
                    (Some(text), _) => terminal_cli::Wanted::Text(text),
                    (None, Some(regex)) => terminal_cli::Wanted::Regex(
                        regex::Regex::new(&regex).map_err(|e| e.to_string())?,
                    ),
                    (None, None) => return Err("give --text or --regex".into()),
                };
                runtime.block_on(terminal_cli::wait(
                    &state,
                    &id,
                    &wanted,
                    new,
                    std::time::Duration::from_secs(timeout),
                    json,
                ))
            }
        },
        // Run above, apart from this runtime.
        Command::TerminalHost { .. } => unreachable!(),
        Command::Session { .. } => unreachable!(),
        Command::NativeTui { .. } => unreachable!(),
    }
}

/// The server's state folder when none is given: under `XDG_STATE_HOME` when
/// it is an absolute path, as the XDG base directory rules ask, else under
/// `~/.local/state`.
fn default_state(xdg_state_home: Option<OsString>, home: Option<OsString>) -> Option<PathBuf> {
    Some(settings::base(xdg_state_home, home, ".local/state")?.join("adroit"))
}

/// The folder the scratch folders of the machine's environments are in.
fn data_folder(xdg_data_home: Option<OsString>, home: Option<OsString>) -> Option<PathBuf> {
    Some(settings::base(xdg_data_home, home, ".local/share")?.join("adroit"))
}

#[derive(Subcommand)]
enum Bundled {
    /// adroit.resources: the machine's processor and memory.
    Resources,
    /// adroit.git: repositories read and worktrees made through git.
    Git,
    /// adroit.jj: repositories read and worktrees made through jj.
    Jj,
    /// adroit.github: the pull requests and issues open on GitHub.
    Github,
    /// adroit.usage-limits: how much of the agents' usage limits is used.
    UsageLimits,
    /// adroit.neovim: files edited in Neovim.
    Neovim,
    /// adroit.helix: files edited in Helix.
    Helix,
    /// adroit.emacs: files edited in Emacs.
    Emacs,
    /// adroit.other-editor: files edited in the editor the user names.
    OtherEditor,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn agent(value: serde_json::Value) -> adroit_chat::Agent {
        serde_json::from_value(value).unwrap()
    }

    #[test]
    fn a_sign_in_names_its_agent_from_the_server_s_settings_or_refuses() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        std::fs::create_dir(&state).unwrap();
        let file = dir.path().join("settings.toml");
        std::fs::write(
            settings::request_source(&state),
            serde_json::to_vec(&file).unwrap(),
        )
        .unwrap();
        std::fs::write(
            &file,
            "[[agents]]\nid = \"work\"\nkind = \"claude\"\nconfigDir = \"/accounts/work\"\n",
        )
        .unwrap();

        assert_eq!(sign_in_agent(None, "work"), Ok(None));
        assert!(matches!(
            sign_in_agent(Some(state.as_os_str()), "work"),
            Ok(Some(agent)) if agent.id == "work"
        ));
        assert!(sign_in_agent(Some(state.as_os_str()), "gone").is_err());
        std::fs::write(&file, "[[agents]\n").unwrap();
        assert!(sign_in_agent(Some(state.as_os_str()), "work").is_err());
        assert!(sign_in_agent(Some(dir.path().join("none").as_os_str()), "work").is_err());
    }

    #[test]
    fn a_session_host_is_told_its_agent_on_standard_input_alone() {
        assert!(
            Cli::try_parse_from(["adroit", "session-host", "--list"]).is_err(),
            "a host without its startup on standard input"
        );
        for flag in [
            "--adapter=claude",
            "--acp-sdk=1",
            "--agent-home=/a",
            "--program=/p",
            "--account-status",
        ] {
            assert!(
                Cli::try_parse_from(["adroit", "session-host", "--list", "--startup-stdin", flag,])
                    .is_err(),
                "a host took {flag} on its command line"
            );
        }
        assert!(
            Cli::try_parse_from(["adroit", "session-host", "--list", "--startup-stdin"]).is_ok()
        );
    }

    #[test]
    fn claude_code_asks_permission_through_this_program() {
        let spec = host_agent(agent(serde_json::json!({
            "id": "work",
            "kind": "claude",
            "configDir": "/profiles/work",
        })))
        .unwrap();

        assert_eq!(
            spec.permission_helper[1],
            adroit_chat::agent::PERMISSION_TOOL
        );
        assert!(matches!(spec.agent.kind, Kind::Claude { .. }));
    }

    #[test]
    fn an_agent_other_than_claude_code_is_run_as_it_is_set_up() {
        let set_up = agent(serde_json::json!({
            "id": "tool",
            "kind": "acp",
            "command": ["tool", "--acp"],
        }));

        let spec = host_agent(set_up.clone()).unwrap();

        assert_eq!(spec.agent, set_up);
        assert!(spec.permission_helper.is_empty());
    }

    #[test]
    fn a_session_host_speaks_acp_v2_through_the_sdk_it_is_built_with() {
        assert_eq!(
            host_revision(),
            AcpRevision {
                protocol: 2,
                sdk: acp_adapter::revision::SDK_VERSION.into(),
            }
        );
    }

    #[test]
    fn scratch_work_lives_in_data_home() {
        assert_eq!(
            data_folder(Some("/x/data".into()), Some("/home/me".into())),
            Some(PathBuf::from("/x/data/adroit"))
        );
        assert_eq!(
            data_folder(Some("relative".into()), Some("/home/me".into())),
            Some(PathBuf::from("/home/me/.local/share/adroit"))
        );
        assert_eq!(data_folder(None, None), None);
    }

    #[test]
    fn the_state_folder_is_under_xdg_state_home_when_it_is_absolute() {
        assert_eq!(
            default_state(Some("/x/state".into()), Some("/home/me".into())),
            Some(PathBuf::from("/x/state/adroit"))
        );
    }

    #[test]
    fn a_relative_or_missing_xdg_state_home_falls_back_to_the_home_folder() {
        for xdg in [None, Some("relative".into()), Some("".into())] {
            assert_eq!(
                default_state(xdg, Some("/home/me".into())),
                Some(PathBuf::from("/home/me/.local/state/adroit"))
            );
        }
    }

    #[test]
    fn with_no_home_and_no_xdg_state_home_there_is_no_state_folder() {
        assert_eq!(default_state(None, None), None);
    }

    #[test]
    fn a_relative_state_folder_is_taken_from_the_working_directory() {
        let state = State {
            state: Some("state".into()),
        };

        assert_eq!(
            state.resolve(),
            Ok(std::env::current_dir().unwrap().join("state"))
        );
    }

    #[test]
    fn the_command_line_is_well_formed() {
        use clap::CommandFactory;
        Cli::command().debug_assert();
    }
}
