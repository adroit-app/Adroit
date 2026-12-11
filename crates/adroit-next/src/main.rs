//! The adroit-next program.
//!
//! Named apart from the current Adroit's `adroit`, with its state under
//! `adroit-next` and its own port, so the two run side by side on one
//! machine.

use std::ffi::OsString;
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use adroit_protocol::session::AcpRevision;
use adroit_protocol::terminals::TerminalsRequest;
use adroit_session_host::run::Agent;
use adroit_vcs_provider::Vcs;
use clap::{Args, Parser, Subcommand};

mod extensions;
mod history_import;
mod kept_settings;
mod machines;
mod mcp;
mod operator;
mod questions;
mod service;
mod session_cli;
mod settings;
mod settings_import;
mod terminal_cli;

#[derive(Parser)]
#[command(name = "adroit-next", version, about)]
struct Cli {
    /// Run a `session` or `terminal` command on the machine of this name,
    /// as `machine list` lists them, rather than on this one.
    #[arg(long, value_name = "NAME")]
    machine: Option<String>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Args, Clone)]
struct State {
    /// The server's state folder [default: $XDG_STATE_HOME/adroit-next,
    /// else ~/.local/state/adroit-next].
    #[arg(long)]
    state: Option<PathBuf>,
}

impl State {
    /// The state folder, absolute: the server names paths in it to session
    /// hosts and to clients, and keeps the host copies it names there.
    fn resolve(self) -> Result<PathBuf, String> {
        let state = self
            .state
            .or_else(|| default_state(std::env::var_os("XDG_STATE_HOME"), std::env::var_os("HOME")))
            .ok_or("no state folder: set HOME or pass --state")?;
        std::path::absolute(&state).map_err(|e| format!("{}: {e}", state.display()))
    }
}

#[derive(Clone, Copy, clap::ValueEnum)]
enum AdapterArg {
    Claude,
    Codex,
    Pi,
    Opencode,
}

impl AdapterArg {
    /// The agent acp-adapter serves, with Claude Code asking permission
    /// through this program.
    fn agent(self, run_as: RunAs) -> Result<Agent, String> {
        if matches!(self, Self::Pi | Self::Opencode) && run_as.agent_home.is_some() {
            return Err("--agent-home is unavailable for this adapter".into());
        }
        if matches!(self, Self::Opencode) && run_as.model.is_some() {
            return Err("choose OpenCode's model through its ACP startup options".into());
        }
        if !matches!(self, Self::Claude) && run_as.permission_mode.is_some() {
            return Err("--permission-mode is Claude Code's alone".into());
        }
        if run_as
            .agent_home
            .as_ref()
            .is_some_and(|home| !home.is_absolute())
        {
            return Err("--agent-home must be an absolute directory".into());
        }
        let args = run_as.agent_arg.into_iter().map(OsString::from).collect();
        Ok(match self {
            Self::Claude => {
                let this = std::env::current_exe()
                    .map_err(|e| format!("this program could not be found: {e}"))?;
                let mut config =
                    acp_adapter::ClaudeConfig::new(vec![this.into(), "acp-permission-tool".into()]);
                if let Some(program) = run_as.program {
                    config.program = program;
                }
                config.model = run_as.model;
                config.config_dir = run_as.agent_home;
                config.permission_mode = run_as.permission_mode;
                config.args = args;
                Agent::Claude(config)
            }
            Self::Codex => {
                let mut config = acp_adapter::CodexConfig::new();
                if let Some(program) = run_as.program {
                    config.program = program;
                }
                config.model = run_as.model;
                config.home = run_as.agent_home;
                config.args = args;
                Agent::Codex(config)
            }
            Self::Pi => {
                let mut config = acp_adapter::PiConfig::new();
                if let Some(program) = run_as.program {
                    config.program = program;
                }
                config.model = run_as.model;
                config.args = args;
                Agent::Pi(config)
            }
            Self::Opencode => {
                let mut config = acp_adapter::OpenCodeConfig::default();
                if let Some(program) = run_as.program {
                    config.program = program;
                }
                config.args = args;
                Agent::Opencode(config)
            }
        })
    }
}

/// How a session host runs the agent acp-adapter serves.
#[derive(Debug, clap::Args)]
struct RunAs {
    /// The native account's configuration and history directory.
    #[arg(long, requires = "adapter")]
    agent_home: Option<PathBuf>,
    /// The agent's program [default: the one on PATH].
    #[arg(long, requires = "adapter")]
    program: Option<PathBuf>,
    /// The model the agent starts with.
    #[arg(long, requires = "adapter")]
    model: Option<String>,
    /// Claude Code's permission mode, such as `plan`.
    #[arg(long, requires = "adapter")]
    permission_mode: Option<String>,
    /// One more argument for the agent's program; given once for each.
    #[arg(long, requires = "adapter", allow_hyphen_values = true)]
    agent_arg: Vec<String>,
}

/// The ACP a session host running acp-adapter speaks: v2, through the SDK
/// release this program is built with.
fn adapter_revision() -> AcpRevision {
    AcpRevision {
        protocol: 2,
        sdk: acp_adapter::revision::SDK_VERSION.into(),
    }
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
    /// Tell whether the service is written and whether it runs.
    Status {
        #[command(flatten)]
        state: State,
    },
}

#[derive(Subcommand)]
enum Command {
    /// Write the old Adroit's settings and profiles as this one's settings,
    /// where none are yet, and name what they had that these cannot hold.
    ImportSettings {
        /// The old Adroit's settings [default: ~/.config/adroit/settings.toml].
        #[arg(long)]
        from: Option<PathBuf>,
        /// The settings file to write [default: this program's settings file].
        #[arg(long)]
        settings: Option<PathBuf>,
    },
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
        /// The settings file [default: $XDG_CONFIG_HOME/adroit-next/settings.toml,
        /// else ~/.config/adroit-next/settings.toml].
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
        /// The folder of the browser page, served where browsers link.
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
    /// List the devices paired with this machine.
    Devices {
        #[command(flatten)]
        state: State,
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
        #[arg(long, required_unless_present_any = ["list", "options", "account_status", "account_login"])]
        socket: Option<PathBuf>,
        /// The session's log.
        #[arg(long, required_unless_present_any = ["list", "options", "account_status", "account_login"])]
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
        /// Print the sessions the agent kept in the directory, as JSON, instead
        /// of running one.
        #[arg(long, conflicts_with_all = ["socket", "log", "resume"])]
        list: bool,
        /// Print the agent's opaque startup options, without opening a session.
        #[arg(long, conflicts_with_all = ["list", "socket", "log", "checkpoint", "config_options"])]
        options: bool,
        /// Print the configured native account's sign-in state without a session.
        #[arg(long, requires = "adapter", conflicts_with_all = ["account_login", "list", "options", "socket", "log", "cwd", "resume", "checkpoint", "config_options", "startup_meta_stdin"])]
        account_status: bool,
        /// Sign in interactively using this terminal and the configured native account.
        #[arg(long, requires = "adapter", conflicts_with_all = ["account_status", "list", "options", "socket", "log", "cwd", "resume", "checkpoint", "config_options", "startup_meta_stdin"])]
        account_login: bool,
        /// Initial ACP option entries as a JSON array.
        #[arg(long, conflicts_with_all = ["list", "options", "checkpoint"])]
        config_options: Option<String>,
        /// Read private opaque ACP setup metadata once from standard input.
        #[arg(long, conflicts_with = "list")]
        startup_meta_stdin: bool,
        /// The agent acp-adapter serves, run inside the session host.
        #[arg(long, value_enum, conflicts_with_all = ["acp_sdk", "agent"])]
        adapter: Option<AdapterArg>,
        #[command(flatten)]
        run_as: Box<RunAs>,
        /// The revision of ACP the agent program speaks.
        #[arg(long, default_value_t = 2)]
        acp_protocol: u32,
        /// The ACP SDK release the agent program is built with.
        #[arg(long, required_unless_present = "adapter")]
        acp_sdk: Option<String>,
        /// The agent program, speaking ACP on its standard input and output,
        /// and its arguments.
        #[arg(last = true, required_unless_present = "adapter")]
        agent: Vec<String>,
    },
    /// Serve a session's agent the tools that reach the machine's other
    /// sessions, over MCP; the session host names it to the agent.
    #[command(hide = true)]
    Mcp {
        #[command(flatten)]
        state: State,
    },
    /// Serve Claude Code the tool it asks permission through; Claude Code
    /// starts this itself, for a session acp-adapter runs.
    #[command(hide = true)]
    AcpPermissionTool {
        /// Where the session's acp-adapter listens for the questions.
        address: String,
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
enum MachineCommand {
    /// Pair with the machine at an address, and keep it under a name. Run
    /// `adroit-next pair` there and type the code this prints.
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
    /// Let an ended session go: listed no longer, and its log gone.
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
    if !matches!(command, Command::Session { .. } | Command::Terminal { .. }) {
        return Err("--machine runs only `session` and `terminal` commands".into());
    }
    machines::reach(name);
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
/// where the server keeps its sessions, `<state>/sessions/<id>.sock`; none
/// for a host run on its own, which has no server to reach.
fn served(socket: &std::path::Path) -> Option<(&std::path::Path, &str)> {
    let sessions = socket.parent()?;
    if sessions.file_name()? != "sessions" || socket.extension()? != "sock" {
        return None;
    }
    Some((sessions.parent()?, socket.file_stem()?.to_str()?))
}

fn main() -> ExitCode {
    let Cli { machine, command } = Cli::parse();
    if let Some(name) = machine
        && let Err(e) = reach(&name, &command)
    {
        eprintln!("adroit-next: {e}");
        return ExitCode::FAILURE;
    }
    if let Command::Session { command } = command {
        return match session(command) {
            Ok(()) => ExitCode::SUCCESS,
            Err(failure) => {
                eprintln!("adroit-next: {}", failure.message);
                ExitCode::from(failure.code)
            }
        };
    }
    match run(command) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("adroit-next: {e}");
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
                    println!(
                        "Run `adroit-next pair` on {address} and type this code there: {code}"
                    );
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
        ServiceCommand::Restart => service::restart(platform, &service::System),
        ServiceCommand::Status { state } => {
            let unit = service_unit(state, Vec::new())?;
            let (written, running) = service::status(&unit, platform, &service::System);
            println!(
                "{}: {}",
                unit.file.display(),
                match (written, running) {
                    (true, true) => "runs",
                    (true, false) => "written, not running",
                    (false, true) => "runs, but its file is gone",
                    (false, false) => "not written",
                }
            );
            Ok(())
        }
    }
}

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
            let folder = settings
                .parent()
                .map(std::path::Path::to_path_buf)
                .unwrap_or_default();
            let keep_settings = std::sync::Arc::new(kept_settings::SettingsFile::new(&settings));
            let settings = settings::load(&settings)?;
            // Session hosts are this same program, so a host always speaks
            // the envelope of the server that started it. The terminal host
            // is too: felis's daemon is built into it, rather than run as
            // felis's own binary, so the felis it speaks is the felis the
            // server attaches with, and nothing else needs installing.
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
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
            // Hosts run from a copy kept per version, so updating this
            // program leaves the hosts that run untouched.
            let program =
                adroit_sessions::hosts::install(&exe, &adroit_server::serve::hosts_in(&state))
                    .map_err(|e| format!("cannot copy {} for session hosts: {e}", exe.display()))?;
            let mut host = vec![
                program.display().to_string(),
                "session-host".into(),
                "--request-settings-source".into(),
                settings::request_source(&state).display().to_string(),
            ];
            if settings.keep_awake {
                host.push("--keep-awake".into());
            }
            if settings.sessions.idle_seconds > 0 {
                host.push(format!(
                    "--checkpoint-after-seconds={}",
                    settings.sessions.idle_seconds
                ));
                host.push("--hibernate".into());
            }
            runtime
                .block_on(adroit_server::serve::serve(adroit_server::serve::Config {
                    profile_source: Some(keep_settings.clone()),
                    profile_settings: Some(keep_settings.clone()),
                    default_profile: settings.default_profile.clone(),
                    scratch: default_scratch(
                        std::env::var_os("XDG_DATA_HOME"),
                        std::env::var_os("HOME"),
                    ),
                    state,
                    host,
                    terminal_host: vec![program.display().to_string(), "terminal-host".into()],
                    agents: settings.agents,
                    max_entry: settings.sessions.max_entry,
                    sessions_kept: std::time::Duration::from_secs(
                        settings.sessions.kept_days.saturating_mul(24 * 60 * 60),
                    ),
                    link: adroit_link::Limits {
                        queued: settings.link.max_queued,
                    },
                    tcp,
                    web,
                    page,
                    extensions: extensions::turned_on(&settings.extensions, &folder, &program)?,
                    places: Some(keep_settings.clone()),
                    service,
                    requests: Some(keep_settings.clone()),
                    keep_settings: Some(keep_settings),
                }))
                .map_err(|e| e.to_string())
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
        Command::ImportSettings { from, settings } => {
            let config = || {
                settings::base(
                    std::env::var_os("XDG_CONFIG_HOME"),
                    std::env::var_os("HOME"),
                    ".config",
                )
            };
            let from = from
                .or_else(|| Some(config()?.join("adroit").join("settings.toml")))
                .ok_or("no old settings: set HOME or pass --from")?;
            let settings = settings
                .or_else(|| Some(config()?.join("adroit-next").join("settings.toml")))
                .ok_or("no settings file: set HOME or pass --settings")?;
            let dropped = settings_import::import(&from, &settings)?;
            println!("wrote {}", settings.display());
            for key in dropped {
                println!("not carried: {key}");
            }
            Ok(())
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
        Command::Machine { command } => machine(command, &runtime),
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
            socket,
            log,
            cap,
            max_entry,
            cwd,
            resume,
            list,
            options,
            account_status,
            account_login,
            config_options,
            startup_meta_stdin,
            adapter,
            run_as,
            acp_protocol,
            acp_sdk,
            agent,
        } => {
            let startup_meta = if startup_meta_stdin {
                use std::io::Read;
                let mut bytes = Vec::new();
                std::io::stdin()
                    .lock()
                    .take((adroit_sessions::startup::MAX_META_BYTES + 1) as u64)
                    .read_to_end(&mut bytes)
                    .map_err(|_| "the private startup context could not be read")?;
                if bytes.len() > adroit_sessions::startup::MAX_META_BYTES {
                    return Err("initial ACP metadata is too large".into());
                }
                let meta: serde_json::Value =
                    serde_json::from_slice(&bytes).map_err(|_| "invalid initial ACP metadata")?;
                if !meta.is_object() {
                    return Err("initial ACP metadata must be an object".into());
                }
                Some(meta)
            } else {
                None
            };
            if hibernate
                && !list
                && !account_status
                && !account_login
                && !adroit_sessions::sessions::owns_host_group()
            {
                return Err("a hibernating host must lead its own process group".into());
            }
            let (agent, acp) = match adapter {
                Some(adapter) => (adapter.agent(*run_as)?, adapter_revision()),
                None => (
                    Agent::Program(agent),
                    AcpRevision {
                        protocol: acp_protocol,
                        sdk: acp_sdk.unwrap_or_default(),
                    },
                ),
            };
            if account_status {
                let status = runtime.block_on(async {
                    match &agent {
                        Agent::Claude(config) => Ok(config.auth_status().await),
                        Agent::Codex(config) => Ok(config.auth_status().await),
                        _ => Err("this profile has no native account status"),
                    }
                })?;
                println!(
                    "{}",
                    serde_json::to_string(&status).map_err(|error| error.to_string())?
                );
                return Ok(());
            }
            if account_login {
                use std::os::unix::process::CommandExt;
                let login = match &agent {
                    Agent::Claude(config) => config.configured_login_command(false),
                    Agent::Codex(config) => config.configured_login_command(false),
                    _ => return Err("this profile has no native sign-in command".into()),
                }
                .map_err(|_| "the configured native sign-in command is unavailable")?;
                let error = login.command().exec();
                return Err(format!("native sign-in could not start: {error}"));
            }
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
                        socket,
                        log,
                        cap,
                        max_entry,
                        agent,
                        cwd,
                        resume,
                        config_options,
                        startup_meta,
                        acp,
                        mcp_servers,
                    },
                ))
                .map_err(|e| e.to_string())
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
                    Bundled::Nvim => adroit_nvim::run().await,
                    Bundled::Git => adroit_vcs_provider::run(Vcs::Git).await,
                    Bundled::Jj => adroit_vcs_provider::run(Vcs::Jj).await,
                }
            })
            .map_err(|e| e.to_string()),
        Command::AcpPermissionTool { address } => runtime
            .block_on(acp_adapter::claude::permission::serve(
                &address,
                tokio::io::stdin(),
                tokio::io::stdout(),
            ))
            .map_err(|e| e.to_string()),
        Command::Terminal { command } => match command {
            TerminalCommand::List { state } => {
                let state = state.resolve()?;
                runtime.block_on(operator::terminals(&state))
            }
            TerminalCommand::Start {
                state,
                cwd,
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
    Some(settings::base(xdg_state_home, home, ".local/state")?.join("adroit-next"))
}

fn default_scratch(xdg_data_home: Option<OsString>, home: Option<OsString>) -> Option<PathBuf> {
    Some(settings::base(xdg_data_home, home, ".local/share")?.join("adroit-next/scratch"))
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
    /// adroit.nvim: prompts written in an embedded Neovim, beside the desktop app.
    Nvim,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn account_operations_ignore_the_normal_session_hosts_idle_and_sleep_settings() {
        for operation in ["--account-status", "--account-login"] {
            assert!(
                Cli::try_parse_from([
                    "adroit-next",
                    "session-host",
                    operation,
                    "--adapter",
                    "claude",
                    "--request-settings-source=/machine/settings-source.json",
                    "--keep-awake",
                    "--checkpoint-after-seconds=10",
                    "--hibernate"
                ])
                .is_ok()
            );
        }
    }

    #[test]
    fn account_operations_use_native_configuration_without_session_files_or_private_input() {
        for operation in ["--account-status", "--account-login"] {
            for provider in ["claude", "codex"] {
                let base = [
                    "adroit-next",
                    "session-host",
                    operation,
                    "--adapter",
                    provider,
                    "--agent-home=/profiles/account with spaces",
                    "--program=/program with spaces",
                    "--agent-arg=--native-setting",
                    "--agent-arg=one value",
                ];
                let parsed = Cli::try_parse_from(base);
                assert!(parsed.is_ok(), "{operation}: {}", parsed.err().unwrap());
                let Command::SessionHost {
                    adapter: Some(adapter),
                    run_as,
                    ..
                } = parsed.unwrap().command
                else {
                    panic!("expected native account configuration");
                };
                let (home, program, args) = match adapter.agent(*run_as).unwrap() {
                    Agent::Claude(config) => (config.config_dir, config.program, config.args),
                    Agent::Codex(config) => (config.home, config.program, config.args),
                    _ => panic!("expected native account configuration"),
                };
                assert_eq!(home, Some(PathBuf::from("/profiles/account with spaces")));
                assert_eq!(program, PathBuf::from("/program with spaces"));
                assert_eq!(
                    args,
                    [
                        OsString::from("--native-setting"),
                        OsString::from("one value")
                    ]
                );
                for incompatible in [
                    "--startup-meta-stdin",
                    "--options",
                    "--list",
                    "--account-status",
                    "--account-login",
                ] {
                    if incompatible != operation {
                        assert!(
                            Cli::try_parse_from(base.into_iter().chain([incompatible])).is_err(),
                            "{operation} accepted {incompatible}"
                        );
                    }
                }
            }
            assert!(Cli::try_parse_from(["adroit-next", "session-host", operation]).is_err());
        }
    }

    #[test]
    fn a_profile_home_reaches_each_published_native_backend_configuration() {
        for provider in ["claude", "codex"] {
            let cli = Cli::try_parse_from([
                "adroit-next",
                "session-host",
                "--options",
                "--adapter",
                provider,
                "--agent-home=/profiles/work",
            ])
            .unwrap();
            let Command::SessionHost {
                adapter: Some(adapter),
                run_as,
                ..
            } = cli.command
            else {
                panic!("expected an adapter host")
            };
            let home = match adapter.agent(*run_as).unwrap() {
                Agent::Claude(config) => config.config_dir,
                Agent::Codex(config) => config.home,
                _ => panic!("expected a built-in native backend"),
            };
            assert_eq!(home, Some(PathBuf::from("/profiles/work")));
        }
    }

    #[test]
    fn scratch_work_lives_in_data_home_without_colliding_with_classic_adroit() {
        assert_eq!(
            default_scratch(Some("/x/data".into()), Some("/home/me".into())),
            Some(PathBuf::from("/x/data/adroit-next/scratch"))
        );
        assert_eq!(
            default_scratch(Some("relative".into()), Some("/home/me".into())),
            Some(PathBuf::from("/home/me/.local/share/adroit-next/scratch"))
        );
        assert_eq!(default_scratch(None, None), None);
    }

    #[test]
    fn the_state_folder_is_under_xdg_state_home_when_it_is_absolute() {
        assert_eq!(
            default_state(Some("/x/state".into()), Some("/home/me".into())),
            Some(PathBuf::from("/x/state/adroit-next"))
        );
    }

    #[test]
    fn a_relative_or_missing_xdg_state_home_falls_back_to_the_home_folder() {
        for xdg in [None, Some("relative".into()), Some("".into())] {
            assert_eq!(
                default_state(xdg, Some("/home/me".into())),
                Some(PathBuf::from("/home/me/.local/state/adroit-next"))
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
    fn a_session_host_runs_the_agent_acp_adapter_serves_as_told() {
        let cli = Cli::try_parse_from([
            "adroit-next",
            "session-host",
            "--list",
            "--adapter",
            "claude",
            "--program",
            "/opt/claude",
            "--model",
            "opus",
            "--permission-mode",
            "plan",
            "--agent-arg=--verbose",
        ])
        .unwrap();
        let Command::SessionHost {
            adapter: Some(adapter),
            run_as,
            ..
        } = cli.command
        else {
            panic!("expected a session host of an adapter");
        };

        let Agent::Claude(config) = adapter.agent(*run_as).unwrap() else {
            panic!("expected Claude Code");
        };

        assert_eq!(config.program, PathBuf::from("/opt/claude"));
        assert_eq!(config.model.as_deref(), Some("opus"));
        assert_eq!(config.permission_mode.as_deref(), Some("plan"));
        assert_eq!(config.args, [OsString::from("--verbose")]);
    }

    #[test]
    fn pi_and_opencode_have_managed_adapter_launches() {
        for name in ["pi", "opencode"] {
            let cli = Cli::try_parse_from([
                "adroit-next",
                "session-host",
                "--list",
                "--adapter",
                name,
                "--program=/native program",
                "--agent-arg=one value",
                "--agent-arg=$HOME; literal",
            ])
            .unwrap();
            let Command::SessionHost {
                adapter: Some(adapter),
                run_as,
                ..
            } = cli.command
            else {
                panic!("expected an adapter host");
            };
            let (program, args) = match (name, adapter.agent(*run_as).unwrap()) {
                ("pi", Agent::Pi(config)) => (config.program, config.args),
                ("opencode", Agent::Opencode(config)) => (config.program, config.args),
                _ => panic!("the selected native adapter must not change"),
            };
            assert_eq!(program, PathBuf::from("/native program"));
            assert_eq!(
                args,
                [
                    OsString::from("one value"),
                    OsString::from("$HOME; literal")
                ]
            );
        }
    }

    #[test]
    fn the_command_line_is_well_formed() {
        use clap::CommandFactory;
        Cli::command().debug_assert();
    }
}
