//! The terminals a machine keeps, and carrying one to a client.
//!
//! Terminals live in the terminal host, a felis daemon this same program
//! runs. It is started when a terminal is first started, in a process group
//! of its own, so it and its terminals outlive the server that started it,
//! as a session host does. Its files are in the terminals folder: `host.sock`
//! is where it listens, `host.json` records the program it runs from, and
//! `host.err` holds what it wrote to standard error.

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::Ordering;
use std::time::Duration;

use adroit_link::Stream;
use adroit_protocol::environments::DEFAULT;
use adroit_protocol::extension::MachineSettings;
use adroit_protocol::terminals::{Editing, Row, Terminal, TerminalsReply, TerminalsRequest};
use adroit_term::{Attached, Host, Start, id_of, name_of};
use serde::{Deserialize, Serialize};
use tokio::process::Command;
use tokio::sync::Mutex;

use crate::environments::Variables;

/// How long a starting host has to answer before the start is given up.
const START: Duration = Duration::from_secs(10);

/// How long a detach may wait on a host that does not read it.
const DETACH: Duration = Duration::from_secs(5);

/// How much of a window's input may wait for its terminal before the window
/// is cut off.
const INPUT: usize = 1 << 20;

/// What a terminal asked to run `command` runs, and the variables set for
/// it: the machine's shell for none, its Neovim for `nvim`, each as
/// `settings` set it, or what was asked when they set none.
fn launched(
    command: Vec<String>,
    settings: Option<&MachineSettings>,
) -> (Vec<String>, Vec<(String, String)>) {
    let Some(settings) = settings else {
        return (command, Vec::new());
    };
    let (program, rest) = match command.split_first() {
        None => (&settings.shell, &[][..]),
        Some((first, rest)) if first == "nvim" => (&settings.neovim, rest),
        Some(_) => return (command, Vec::new()),
    };
    let env = program
        .env
        .iter()
        .map(|(name, value)| (name.clone(), value.clone()))
        .collect();
    if program.command.is_empty() {
        return (command, env);
    }
    (program.command.iter().chain(rest).cloned().collect(), env)
}

/// Whether `program` can be run: at its path, or in a folder of `path` when
/// it is a bare name.
fn found(program: &str, path: &std::ffi::OsStr) -> bool {
    use std::os::unix::fs::PermissionsExt;
    let runs = |file: &Path| {
        std::fs::metadata(file)
            .is_ok_and(|found| found.is_file() && found.permissions().mode() & 0o111 != 0)
    };
    if program.contains('/') {
        return runs(Path::new(program));
    }
    std::env::split_paths(path).any(|folder| runs(&folder.join(program)))
}

/// `frame` in messages the link carries: whole when it fits in one, else cut
/// in pieces the client joins back, as felis's frames carry their length.
fn pieces(frame: &[u8]) -> impl Iterator<Item = &[u8]> {
    frame.chunks(adroit_link::MAX_MESSAGE)
}

pub struct Terminals {
    grouping: Option<Arc<dyn adroit_files::scratch::Source>>,
    program: Arc<HostProgram>,
    /// The environment these are the terminals of.
    environment: String,
    variables: Option<Arc<dyn Variables>>,
    places: Mutex<HashMap<u128, Option<Origin>>>,
    /// Where the programs a shell and a Neovim terminal run are set.
    settings: Option<Arc<dyn crate::settings::KeepSettings>>,
}

#[derive(Clone)]
struct Origin {
    workspace: String,
    worktree: String,
}

/// The terminal host as `host.json` records it.
#[derive(Serialize, Deserialize)]
struct Record {
    /// The program it runs from.
    program: String,
}

/// The machine's terminal host, shared by its environments, and how one is
/// started.
pub(crate) struct HostProgram {
    /// The folder the terminal host's files live in.
    dir: PathBuf,
    /// The program that runs it, and the arguments before its own:
    /// `adroit terminal-host`.
    command: Vec<String>,
    /// Held while a host is being started, so two requests at once start one.
    starting: Mutex<()>,
}

impl HostProgram {
    pub(crate) fn new(dir: PathBuf, command: Vec<String>) -> Self {
        Self {
            dir,
            command,
            starting: Mutex::new(()),
        }
    }

    /// The terminal host, whether or not one runs.
    fn host(&self) -> Host {
        Host::new(self.dir.join("host.sock"))
    }

    /// The program the running host runs from, if one runs.
    async fn running(&self) -> Option<PathBuf> {
        if !self.host().answers().await {
            return None;
        }
        let record = std::fs::read(self.dir.join("host.json")).ok()?;
        let record: Record = serde_json::from_slice(&record).ok()?;
        Some(PathBuf::from(record.program))
    }

    /// Stops the host, ending every terminal it holds, and starts it again
    /// from the program this server runs; starts one when none runs.
    pub(crate) async fn restart(&self) -> Result<(), String> {
        let _starting = self.starting.lock().await;
        let host = self.host();
        if host.answers().await {
            host.stop()
                .await
                .map_err(|e| format!("the terminal host could not be stopped: {e}"))?;
            // A host that still answers would refuse the new one its socket.
            let deadline = tokio::time::Instant::now() + START;
            while host.answers().await {
                if tokio::time::Instant::now() >= deadline {
                    return Err("the terminal host did not stop in time".into());
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        }
        self.launch(&host).await
    }

    /// The running host, started first when none answers.
    async fn ensure(&self) -> Result<Host, String> {
        let _starting = self.starting.lock().await;
        let host = self.host();
        if host.answers().await {
            return Ok(host);
        }
        self.launch(&host).await?;
        Ok(host)
    }

    async fn launch(&self, host: &Host) -> Result<(), String> {
        let failed = |e: io::Error| format!("the terminal host could not be started: {e}");
        let Some((program, args)) = self.command.split_first() else {
            return Err("no program to run a terminal host with".into());
        };
        let record = Record {
            program: program.clone(),
        };
        std::fs::write(
            self.dir.join("host.json"),
            serde_json::to_vec(&record).map_err(|e| failed(e.into()))?,
        )
        .map_err(failed)?;
        let err_path = self.dir.join("host.err");
        let err = File::create(&err_path).map_err(failed)?;
        let mut command = Command::new(program);
        command
            .args(args)
            .arg("--socket")
            .arg(host.socket())
            // It runs for long and would log every connection; what is
            // worth keeping of it is what went wrong.
            .env("RUST_LOG", "warn")
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(err);
        #[cfg(unix)]
        command.process_group(0);
        let mut child = command.spawn().map_err(failed)?;

        let deadline = tokio::time::Instant::now() + START;
        loop {
            if host.answers().await {
                // Reaped when it ends, so it leaves no zombie behind while
                // this server runs.
                tokio::spawn(async move {
                    let _ = child.wait().await;
                });
                return Ok(());
            }
            if let Ok(Some(status)) = child.try_wait() {
                let said = std::fs::read_to_string(&err_path).unwrap_or_default();
                let said = said.trim();
                return Err(if said.is_empty() {
                    format!("the terminal host ended at once ({status})")
                } else {
                    format!("the terminal host ended at once: {said}")
                });
            }
            if tokio::time::Instant::now() >= deadline {
                let _ = child.kill().await;
                return Err("the terminal host did not start in time".into());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }
}

impl Terminals {
    pub fn new(dir: PathBuf, host: Vec<String>) -> Self {
        Self::on(Arc::new(HostProgram::new(dir, host)))
    }

    /// The default environment's terminals on the machine's host.
    pub(crate) fn on(program: Arc<HostProgram>) -> Self {
        Self {
            grouping: None,
            program,
            environment: DEFAULT.into(),
            variables: None,
            places: Mutex::new(HashMap::new()),
            settings: None,
        }
    }

    pub(crate) fn in_environment(mut self, id: &str, variables: Arc<dyn Variables>) -> Self {
        self.environment = id.into();
        self.variables = Some(variables);
        self
    }

    pub(crate) fn with_settings(
        mut self,
        settings: Arc<dyn crate::settings::KeepSettings>,
    ) -> Self {
        self.settings = Some(settings);
        self
    }

    pub(crate) fn with_grouping(
        mut self,
        grouping: Arc<dyn adroit_files::scratch::Source>,
    ) -> Self {
        self.grouping = Some(grouping);
        self
    }

    fn groups(&self) -> Option<adroit_files::scratch::Scratch> {
        self.grouping.as_ref()?.read().ok()
    }

    /// The terminal host, whether or not one runs.
    pub fn host(&self) -> Host {
        self.program.host()
    }

    /// The terminals of this environment the host keeps.
    async fn held(&self, host: &Host) -> Result<Vec<adroit_term::Terminal>, adroit_term::Error> {
        let mut terminals = host.terminals().await?;
        terminals.retain(|terminal| environment_of(&terminal.tags) == self.environment);
        Ok(terminals)
    }

    /// Ends every terminal the host keeps of this environment.
    pub(crate) async fn end_all(&self) {
        let host = self.host();
        if !host.answers().await {
            return;
        }
        for terminal in self.held(&host).await.unwrap_or_default() {
            let _ = host.end(terminal.id).await;
        }
    }

    /// Unlike the sidebar listing, an unavailable host cannot establish that
    /// a program has ended.
    pub(crate) async fn confirmed(&self, id: &str) -> Result<Option<Terminal>, String> {
        let listed = self
            .held(&self.host())
            .await
            .map_err(|error| error.to_string())?;
        match listed
            .into_iter()
            .find(|terminal| name_of(terminal.id) == id)
        {
            Some(terminal) => Ok(Some(self.listed(terminal).await)),
            None => Ok(None),
        }
    }

    pub async fn answer(&self, request: TerminalsRequest) -> TerminalsReply {
        match request {
            // A watch is answered first with the list; serve sends the rest.
            TerminalsRequest::List | TerminalsRequest::Watch => match self.list().await {
                Ok(terminals) => TerminalsReply::Terminals { terminals },
                Err(reason) => TerminalsReply::Refused { reason },
            },
            TerminalsRequest::Start {
                cwd,
                command,
                cols,
                rows,
                session,
                name,
            } => match self
                .start_from(
                    &cwd,
                    command,
                    cols,
                    rows,
                    session.as_deref(),
                    name.as_deref(),
                )
                .await
            {
                Ok(terminal) => TerminalsReply::Started {
                    terminal: Box::new(terminal),
                },
                Err(reason) => TerminalsReply::Refused { reason },
            },
            TerminalsRequest::Stop { id } => match self.stop(&id).await {
                Ok(()) => TerminalsReply::Stopped { id },
                Err(reason) => TerminalsReply::Refused { reason },
            },
            TerminalsRequest::StopIdle { id } => match self.stop_idle(&id).await {
                Ok(None) => TerminalsReply::Stopped { id },
                Ok(Some(Busy { program })) => TerminalsReply::Busy { id, program },
                Err(reason) => TerminalsReply::Refused { reason },
            },
            TerminalsRequest::Capture { id, history } => match self.capture(&id, history).await {
                Ok(rows) => TerminalsReply::Captured { id, rows },
                Err(reason) => TerminalsReply::Refused { reason },
            },
            TerminalsRequest::Input {
                id,
                text,
                pasted,
                keys,
            } => match self.input(&id, &text, pasted, &keys).await {
                Ok(()) => TerminalsReply::Sent { id },
                Err(reason) => TerminalsReply::Refused { reason },
            },
        }
    }

    /// Every terminal the host keeps, in the order they started; none when no
    /// host runs. One that runs but does not answer is an error, as its
    /// terminals still run.
    pub async fn list(&self) -> Result<Vec<Terminal>, String> {
        let host = self.host();
        if !host.answers().await {
            if host.listens().await {
                return Err("the terminal host does not answer".into());
            }
            self.places.lock().await.clear();
            return Ok(Vec::new());
        }
        let terminals = self
            .held(&host)
            .await
            .map_err(|e| format!("the terminals could not be read: {e}"))?;
        let ids: HashSet<_> = terminals.iter().map(|terminal| terminal.id).collect();
        self.places.lock().await.retain(|id, _| ids.contains(id));
        let mut listed = Vec::with_capacity(terminals.len());
        let grouping = self.groups();
        for terminal in terminals {
            listed.push(self.listed_in(terminal, grouping.as_ref()).await);
        }
        Ok(listed)
    }

    /// Starts a terminal running `command`, or the user's shell, in `cwd`,
    /// starting the host first when none runs. `name` says what it is for.
    pub async fn start(
        &self,
        cwd: &str,
        command: Vec<String>,
        cols: u16,
        rows: u16,
        name: &str,
    ) -> Result<Terminal, String> {
        self.start_from(cwd, command, cols, rows, None, Some(name))
            .await
    }

    /// Whether the program a terminal asked to run `program` would run is
    /// found where its terminals look for it.
    pub(crate) fn finds(&self, program: &str) -> bool {
        let settings = self
            .settings
            .as_ref()
            .and_then(|settings| settings.machine().ok());
        let (command, env) = launched(vec![program.into()], settings.as_ref());
        let mut variables = self
            .variables
            .as_ref()
            .and_then(|variables| variables.read().ok())
            .unwrap_or_default();
        variables.extend(env);
        let path = variables
            .into_iter()
            .rev()
            .find_map(|(name, value)| (name == "PATH").then(|| value.into()))
            .or_else(|| std::env::var_os("PATH"))
            .unwrap_or_default();
        command.first().is_some_and(|program| found(program, &path))
    }

    /// Starts a terminal opened from the conversation `session` names.
    pub(crate) async fn start_from(
        &self,
        cwd: &str,
        command: Vec<String>,
        cols: u16,
        rows: u16,
        session: Option<&str>,
        name: Option<&str>,
    ) -> Result<Terminal, String> {
        let tags = session
            .map(session_tag)
            .into_iter()
            .chain(name.and_then(name_tag))
            .collect();
        self.start_tagged(cwd, command, cols, rows, tags).await
    }

    pub(crate) async fn start_tagged(
        &self,
        cwd: &str,
        command: Vec<String>,
        cols: u16,
        rows: u16,
        mut tags: Vec<String>,
    ) -> Result<Terminal, String> {
        let path = Path::new(cwd);
        if !path.is_absolute() {
            return Err(format!("{cwd} is not an absolute path"));
        }
        if !path.is_dir() {
            return Err(format!("{cwd} is not a directory on this machine"));
        }
        let shell = command.is_empty();
        // Read at each start, so a change to the settings takes at once.
        let (command, env) = launched(
            command,
            self.settings
                .as_ref()
                .and_then(|settings| settings.machine().ok())
                .as_ref(),
        );
        if shell {
            tags.push(shell_tag(
                &command
                    .first()
                    .cloned()
                    .or_else(|| std::env::var("SHELL").ok())
                    .unwrap_or_else(|| "/bin/sh".into()),
                Path::new(SH_SELECTED),
            ));
        }
        let mut variables = match &self.variables {
            Some(variables) => variables.read()?,
            None => Vec::new(),
        };
        variables.extend(env);
        if self.environment != DEFAULT {
            tags.push(format!("{ENVIRONMENT_TAG}{}", self.environment));
        }
        let host = self.program.ensure().await?;
        let started = host
            .start(Start {
                command,
                env: variables,
                tags,
                cwd: path.to_path_buf(),
                cols,
                rows,
            })
            .await
            .map_err(|e| format!("the terminal could not be started: {e}"))?;
        Ok(self.listed(started).await)
    }

    async fn listed(&self, native: adroit_term::Terminal) -> Terminal {
        self.listed_in(native, self.groups().as_ref()).await
    }

    async fn listed_in(
        &self,
        native: adroit_term::Terminal,
        grouping: Option<&adroit_files::scratch::Scratch>,
    ) -> Terminal {
        let known = self.places.lock().await.get(&native.id).cloned();
        let origin = match known {
            Some(origin) => origin,
            None => {
                let origin = match native
                    .started_in
                    .as_deref()
                    .filter(|dir| Path::new(dir).is_absolute())
                {
                    Some(dir) => {
                        let found = adroit_vcs::inspect(dir).await;
                        Some(match found {
                            Some(found) => Origin {
                                workspace: found.repo.display().to_string(),
                                worktree: found.path.display().to_string(),
                            },
                            None => Origin {
                                workspace: dir.into(),
                                worktree: dir.into(),
                            },
                        })
                    }
                    None => None,
                };
                self.places.lock().await.insert(native.id, origin.clone());
                origin
            }
        };
        let scratch =
            grouping.and_then(|grouping| grouping.place(Path::new(native.started_in.as_deref()?)));
        let mut listed = terminal(native, origin);
        listed.scratch = scratch;
        listed
    }

    /// Ends the terminal `id`, hanging up its program.
    pub async fn stop(&self, id: &str) -> Result<(), String> {
        let missing = || format!("no terminal {id} runs on this machine");
        let (host, found) = self.kept(id, false).await?;
        match host.end(found).await {
            Ok(true) => Ok(()),
            Ok(false) => Err(missing()),
            Err(e) => Err(format!("the terminal could not be stopped: {e}")),
        }
    }

    /// Ends the terminal `id` if nothing but its shell runs in it; what does
    /// otherwise.
    async fn stop_idle(&self, id: &str) -> Result<Option<Busy>, String> {
        let (host, found) = self.kept(id, false).await?;
        let listed = self
            .held(&host)
            .await
            .map_err(|e| format!("the terminals could not be read: {e}"))?;
        if let Some(one) = listed.into_iter().find(|one| one.id == found)
            && !one.exited
            && !waits(&one.tags, one.foreground.as_deref())
        {
            return Ok(Some(Busy {
                program: one.foreground,
            }));
        }
        self.stop(id).await.map(|()| None)
    }

    /// Every row a terminal keeps, or those its screen shows.
    pub async fn capture(&self, id: &str, history: bool) -> Result<Vec<Row>, String> {
        let (host, found) = self.kept(id, false).await?;
        let capture = host
            .capture(found, u32::MAX, history)
            .await
            .map_err(|e| format!("the terminal could not be read: {e}"))?;
        Ok(capture
            .rows
            .into_iter()
            .map(|row| Row {
                text: row.text,
                continued: row.soft_wrap_continued,
            })
            .collect())
    }

    /// Sends a running terminal `text`, typed or pasted, then `keys`.
    pub async fn input(
        &self,
        id: &str,
        text: &str,
        pasted: bool,
        keys: &[String],
    ) -> Result<(), String> {
        let (host, found) = self.kept(id, true).await?;
        let sent = if pasted {
            host.input(found, text, keys, None).await.map(|_| ())
        } else {
            host.typed(found, text, keys).await
        };
        sent.map_err(|e| format!("the terminal could not be sent it: {e}"))
    }

    /// The host, and the terminal named `id` while the host keeps it, or
    /// with `runs` only while its program runs.
    pub(crate) async fn kept(&self, id: &str, runs: bool) -> Result<(Host, u128), String> {
        let missing = || format!("no terminal {id} runs on this machine");
        let found = id_of(id).ok_or_else(missing)?;
        let host = self.host();
        if !host.answers().await {
            return Err(missing());
        }
        let listed = self
            .held(&host)
            .await
            .map_err(|e| format!("the terminals could not be read: {e}"))?;
        if !listed
            .iter()
            .any(|one| one.id == found && !(runs && one.exited))
        {
            return Err(missing());
        }
        Ok((host, found))
    }

    /// The program the running host runs from, if one runs.
    pub async fn running_host(&self) -> Option<PathBuf> {
        self.program.running().await
    }

    /// Carries the terminal a `terminal/<id>` stream names to the client and
    /// back, until the client ends its side or the terminal goes; the
    /// terminal runs on either way. A terminal that does not run resets the
    /// stream.
    pub async fn carry(&self, stream: Stream, id: String) {
        let Some(id) = id_of(&id) else {
            stream.reset("no such terminal");
            return;
        };
        let host = self.host();
        if !host.answers().await {
            stream.reset("the terminal is not running");
            return;
        }
        match self.held(&host).await {
            Ok(held) if held.iter().any(|one| one.id == id) => {}
            Ok(_) => {
                stream.reset("no such terminal");
                return;
            }
            Err(e) => {
                stream.reset(format!("the terminals could not be read: {e}"));
                return;
            }
        }
        let Attached {
            mut screen,
            mut keys,
        } = match host.attach(id).await {
            Ok(attached) => attached,
            Err(e) => {
                stream.reset(format!("the terminal could not be attached: {e}"));
                return;
            }
        };
        let (to_client, mut from_client) = stream.split();
        // Set while an input frame is partly written to the host: a detach
        // written after it would be read as the rest of that frame.
        let writing = std::sync::atomic::AtomicBool::new(false);
        let down = async {
            loop {
                match screen.next().await {
                    Ok(Some(frame)) => {
                        for piece in pieces(&frame) {
                            if to_client.send(piece).await.is_err() {
                                return;
                            }
                        }
                    }
                    Ok(None) => {
                        to_client.finish();
                        return;
                    }
                    Err(e) => {
                        to_client.reset(e.to_string());
                        return;
                    }
                }
            }
        };
        // The window is read apart from writing its input to the host, so a
        // window that goes is noticed while its input waits for a program
        // that does not read it; and a frame, once begun, is written to the
        // end, as the host reads the next one from where it stops.
        let held = std::sync::atomic::AtomicUsize::new(0);
        let (queue, mut queued) = tokio::sync::mpsc::unbounded_channel::<Vec<u8>>();
        let up = async {
            loop {
                let Ok(Some(message)) = from_client.recv().await else {
                    // The window closed; the terminal stays for the next one.
                    to_client.finish();
                    return;
                };
                let len = message.len();
                if held.fetch_add(len, Ordering::Relaxed) + len > INPUT {
                    to_client.reset("the terminal takes no more input");
                    return;
                }
                let _ = queue.send(message);
            }
        };
        let write = async {
            while let Some(message) = queued.recv().await {
                writing.store(true, Ordering::Relaxed);
                let sent = keys.send(&message).await;
                writing.store(false, Ordering::Relaxed);
                held.fetch_sub(message.len(), Ordering::Relaxed);
                if let Err(e) = sent {
                    to_client.reset(e.to_string());
                    return;
                }
            }
            std::future::pending().await
        };
        {
            tokio::pin!(down, up, write);
            tokio::select! {
                () = &mut down => {}
                () = &mut up => {}
                () = &mut write => {}
            }
        }
        // A frame cut off halfway leaves the connection unreadable; dropping
        // it detaches the window all the same.
        if !writing.load(Ordering::Relaxed) {
            let _ = tokio::time::timeout(DETACH, keys.detach()).await;
        }
    }
}

/// What a terminal's tag names its environment after; one of the default
/// environment has none, as none had before there were others.
const ENVIRONMENT_TAG: &str = "adroit-environment=";

/// The environment a terminal the host lists with `tags` is in.
pub fn environment_of(tags: &[String]) -> &str {
    tags.iter()
        .find_map(|tag| tag.strip_prefix(ENVIRONMENT_TAG))
        .unwrap_or(DEFAULT)
}

/// The label a terminal opened from a conversation carries in the terminal
/// host, which keeps it while servers come and go.
const SESSION_TAG: &str = "adroit.session:";

pub(crate) fn session_tag(code: &str) -> String {
    format!("{SESSION_TAG}{code}")
}

/// The labels an editor's terminal carries, naming the file it was opened
/// for: the JSON of it in numbered pieces, as the host takes no long label.
const EDITING_TAG: &str = "adroit.editing:";

const EDITING_PIECE: usize = 100;

pub(crate) fn editing_tags(editing: &Editing) -> Vec<String> {
    let mut rest = serde_json::to_string(editing).expect("what is edited serializes");
    let mut tags = Vec::new();
    while !rest.is_empty() {
        let after = rest.split_off(rest.floor_char_boundary(EDITING_PIECE));
        tags.push(format!("{EDITING_TAG}{}:{rest}", tags.len()));
        rest = after;
    }
    tags
}

fn editing_of(tags: &[String]) -> Option<Editing> {
    let mut pieces: Vec<(usize, &str)> = tags
        .iter()
        .filter_map(|tag| {
            let (at, piece) = tag.strip_prefix(EDITING_TAG)?.split_once(':')?;
            Some((at.parse().ok()?, piece))
        })
        .collect();
    pieces.sort_unstable();
    let editing: String = pieces.into_iter().map(|(_, piece)| piece).collect();
    serde_json::from_str(&editing).ok()
}

fn session_of(tags: &[String]) -> Option<String> {
    tags.iter()
        .find_map(|tag| tag.strip_prefix(SESSION_TAG))
        .map(Into::into)
}

/// The label that keeps what a terminal was opened for, where its session's
/// is kept.
const NAME_TAG: &str = "adroit.name:";

/// The label for `name`, on one line and cut to what the terminal host keeps
/// of one, since it refuses to start a terminal with a longer label.
pub(crate) fn name_tag(name: &str) -> Option<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    if name.is_empty() {
        return None;
    }
    let most = adroit_term::MAX_TAG_BYTES - NAME_TAG.len();
    if name.len() <= most {
        return Some(format!("{NAME_TAG}{name}"));
    }
    let cut = name.floor_char_boundary(most - '…'.len_utf8());
    Some(format!("{NAME_TAG}{}…", name[..cut].trim_end()))
}

/// What keeps a terminal from being ended as an idle one.
struct Busy {
    program: Option<String>,
}

/// The label that keeps the name of the shell a terminal was opened for, which
/// one started to run a command has none of.
const SHELL_TAG: &str = "adroit.shell:";

/// The shell macOS's `/bin/sh` runs in its own place.
const SH_SELECTED: &str = "/private/var/select/sh";

fn shell_tag(program: &str, sh_selected: &Path) -> String {
    let selected = (program == "/bin/sh")
        .then(|| std::fs::read_link(sh_selected).ok())
        .flatten();
    let runs = selected.as_deref().unwrap_or(Path::new(program));
    let name = runs.file_name().unwrap_or(runs.as_os_str());
    format!("{SHELL_TAG}{}", name.to_string_lossy())
}

/// The most of a program's name Linux tells.
const TOLD_NAME: usize = 15;

/// Whether a terminal labelled `tags` is a shell with nothing in front of it.
/// Another shell in front counts as running, as a script looks the same.
fn waits(tags: &[String], foreground: Option<&str>) -> bool {
    let shell = tags.iter().find_map(|tag| tag.strip_prefix(SHELL_TAG));
    match (shell, foreground) {
        (Some(shell), Some(front)) => {
            shell == front || (front.len() == TOLD_NAME && shell.starts_with(front))
        }
        _ => false,
    }
}

fn purpose_of(tags: &[String]) -> Option<String> {
    tags.iter()
        .find_map(|tag| tag.strip_prefix(NAME_TAG))
        .map(Into::into)
}

fn terminal(terminal: adroit_term::Terminal, origin: Option<Origin>) -> Terminal {
    Terminal {
        scratch: None,
        id: name_of(terminal.id),
        cwd: terminal.cwd,
        workspace: origin.as_ref().map(|place| place.workspace.clone()),
        worktree: origin.map(|place| place.worktree),
        session: session_of(&terminal.tags),
        name: purpose_of(&terminal.tags),
        editing: editing_of(&terminal.tags).map(Box::new),
        title: terminal.title,
        program: terminal.foreground,
        running: !terminal.exited,
        cols: terminal.cols,
        rows: terminal.rows,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use adroit_protocol::extension::Program;

    fn terminals(host: Vec<String>) -> (Terminals, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let terminals = Terminals::new(dir.path().join("terminals"), host);
        std::fs::create_dir(&terminals.program.dir).unwrap();
        (terminals, dir)
    }

    fn program(command: &[&str], env: &[(&str, &str)]) -> Program {
        Program {
            command: command.iter().map(|part| part.to_string()).collect(),
            env: env
                .iter()
                .map(|(name, value)| (name.to_string(), value.to_string()))
                .collect(),
        }
    }

    #[test]
    fn a_shell_terminal_runs_the_machine_s_shell_and_a_neovim_one_its_neovim() {
        let settings = MachineSettings {
            keep_awake: true,
            scratch_dir: String::new(),
            picker: adroit_protocol::extension::PickerSettings {
                ghq: true,
                roots: Vec::new(),
            },
            shell: program(&["fish", "-l"], &[("LANG", "C.UTF-8")]),
            neovim: program(&["nvim", "--clean"], &[("NVIM_APPNAME", "work")]),
            serve_page: false,
            sites_address: String::new(),
            announce: false,
            delegation: Default::default(),
        };

        assert_eq!(
            launched(Vec::new(), Some(&settings)),
            (
                vec!["fish".to_string(), "-l".to_string()],
                vec![("LANG".to_string(), "C.UTF-8".to_string())]
            )
        );
        assert_eq!(
            launched(vec!["nvim".into(), "notes.md".into()], Some(&settings)).0,
            ["nvim", "--clean", "notes.md"]
        );
        assert_eq!(
            launched(vec!["htop".into()], Some(&settings)),
            (vec!["htop".to_string()], Vec::new())
        );
    }

    #[test]
    fn without_programs_set_a_terminal_runs_what_it_was_asked_to() {
        let unset = MachineSettings {
            keep_awake: true,
            scratch_dir: String::new(),
            picker: adroit_protocol::extension::PickerSettings {
                ghq: true,
                roots: Vec::new(),
            },
            shell: Program::default(),
            neovim: Program::default(),
            serve_page: false,
            sites_address: String::new(),
            announce: false,
            delegation: Default::default(),
        };

        assert_eq!(launched(Vec::new(), Some(&unset)), (Vec::new(), Vec::new()));
        assert_eq!(
            launched(vec!["nvim".into()], None),
            (vec!["nvim".to_string()], Vec::new())
        );
    }

    #[test]
    fn a_program_is_found_at_its_path_or_by_its_name_where_it_can_be_run() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let (runs, reads) = (dir.path().join("hx"), dir.path().join("notes"));
        std::fs::write(&runs, "").unwrap();
        std::fs::set_permissions(&runs, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(&reads, "").unwrap();
        std::fs::set_permissions(&reads, std::fs::Permissions::from_mode(0o644)).unwrap();

        assert!(found("hx", dir.path().as_os_str()));
        assert!(found(runs.to_str().unwrap(), "".as_ref()));
        assert!(!found("notes", dir.path().as_os_str()));
        assert!(!found("hx", "/nowhere".as_ref()));
    }

    #[test]
    fn an_editor_s_labels_give_back_the_file_it_was_opened_for() {
        let editing = Editing {
            editor: "Helix".into(),
            machine: Some("m1".into()),
            path: format!("/w/{}/a, b:c.rs", "フォルダー/".repeat(40)),
        };
        let mut tags = editing_tags(&editing);
        tags.push("other".into());
        tags.reverse();
        assert!(tags.iter().all(|tag| tag.len() <= 128));
        assert_eq!(editing_of(&tags), Some(editing));
        assert_eq!(editing_of(&tags[..1]), None);
    }

    #[test]
    fn a_frame_a_message_holds_goes_whole() {
        let frame = vec![7; adroit_link::MAX_MESSAGE];

        assert_eq!(pieces(&frame).collect::<Vec<_>>(), vec![&frame[..]]);
    }

    #[test]
    fn a_frame_larger_than_a_message_goes_in_pieces_that_join_back_into_it() {
        let frame: Vec<u8> = (0..adroit_link::MAX_MESSAGE * 2 + 3)
            .map(|i| i as u8)
            .collect();

        let pieces: Vec<&[u8]> = pieces(&frame).collect();

        assert!(pieces.iter().all(|p| p.len() <= adroit_link::MAX_MESSAGE));
        assert_eq!(pieces.len(), 3);
        assert_eq!(pieces.concat(), frame);
    }

    #[test]
    fn a_terminal_tells_the_conversation_it_was_opened_from_among_its_other_labels() {
        let tagged = |tags: &[&str]| {
            terminal(
                adroit_term::Terminal {
                    id: 1,
                    tags: tags.iter().map(|tag| tag.to_string()).collect(),
                    cwd: None,
                    started_in: None,
                    title: None,
                    foreground: None,
                    exited: false,
                    cols: 80,
                    rows: 24,
                },
                None,
            )
            .session
        };
        assert_eq!(
            tagged(&["handoff", "adroit.session:k7f3"]).as_deref(),
            Some("k7f3")
        );
        assert_eq!(tagged(&["handoff"]), None);
    }

    #[test]
    fn what_a_terminal_was_opened_for_is_read_back_from_its_label() {
        let read = |name: &str| name_tag(name).and_then(|tag| purpose_of(&["handoff".into(), tag]));
        assert_eq!(
            read("  Watch\nthe  tests ").as_deref(),
            Some("Watch the tests")
        );
        assert_eq!(read(" \n "), None);
        assert_eq!(purpose_of(&["handoff".into()]), None);
    }

    #[test]
    fn a_name_longer_than_a_label_holds_is_cut_between_characters() {
        let tag = name_tag(&"試験を見張る".repeat(20)).unwrap();
        assert!(tag.len() <= adroit_term::MAX_TAG_BYTES, "{}", tag.len());
        let read = purpose_of(&[tag]).unwrap();
        assert!(read.starts_with("試験を見張る試験を見張る"), "{read}");
        assert!(read.ends_with('…'), "{read}");
    }

    #[test]
    fn a_terminal_waits_only_while_the_shell_it_was_opened_for_is_in_front() {
        let nowhere = Path::new("/nowhere/sh");
        let opened = [shell_tag("/opt/homebrew/bin/fish", nowhere)];
        assert!(waits(&opened, Some("fish")));
        for running in [Some("make"), Some("bash"), Some("fis"), None] {
            assert!(!waits(&opened, running), "{running:?}");
        }
        assert!(!waits(&[], Some("fish")));
        let long = [shell_tag("a-shell-with-a-long-name", nowhere)];
        assert!(waits(&long, Some("a-shell-with-a-")));
    }

    #[test]
    fn a_terminal_of_sh_waits_while_the_shell_the_system_runs_as_sh_is_in_front() {
        let dir = tempfile::tempdir().unwrap();
        let selected = dir.path().join("sh");
        assert!(waits(&[shell_tag("/bin/sh", &selected)], Some("sh")));
        std::os::unix::fs::symlink("/bin/bash", &selected).unwrap();

        let opened = [shell_tag("/bin/sh", &selected)];

        assert!(waits(&opened, Some("bash")));
        assert!(!waits(&opened, Some("zsh")));
        assert!(waits(&[shell_tag("/bin/zsh", &selected)], Some("zsh")));
    }

    #[tokio::test]
    async fn with_no_host_running_there_are_no_terminals() {
        let (terminals, _dir) = terminals(vec![]);

        assert_eq!(terminals.list().await.unwrap(), vec![]);
        assert_eq!(terminals.running_host().await, None);
    }

    #[tokio::test]
    async fn a_host_that_does_not_answer_is_not_taken_for_one_without_terminals() {
        let (terminals, _dir) = terminals(vec![]);
        let _silent = tokio::net::UnixListener::bind(terminals.host().socket()).unwrap();

        let refusal = terminals.list().await.unwrap_err();

        assert!(refusal.contains("does not answer"), "{refusal}");
    }

    #[tokio::test]
    async fn a_workspace_that_is_relative_or_not_a_directory_is_refused_before_a_host_starts() {
        let (terminals, dir) = terminals(vec![]);
        let file = dir.path().join("file");
        std::fs::write(&file, "").unwrap();

        for cwd in [
            "relative".to_string(),
            dir.path().join("missing").display().to_string(),
            file.display().to_string(),
        ] {
            let refusal = terminals
                .start(&cwd, vec![], 80, 24, "Test")
                .await
                .unwrap_err();
            assert!(refusal.contains(&cwd), "{refusal}");
        }
        assert!(!terminals.program.dir.join("host.json").exists());
    }

    #[tokio::test]
    async fn a_host_that_fails_to_start_is_refused_with_what_it_said() {
        let failing = vec![
            "perl".into(),
            "-e".into(),
            "print STDERR qq(felis is broken\\n); exit 1".into(),
            "--".into(),
        ];
        let (terminals, dir) = terminals(failing);

        let refusal = terminals
            .start(&dir.path().display().to_string(), vec![], 80, 24, "Test")
            .await
            .unwrap_err();

        assert!(refusal.contains("felis is broken"), "{refusal}");
    }

    #[tokio::test]
    async fn stopping_a_terminal_that_does_not_run_is_refused() {
        let (terminals, _dir) = terminals(vec![]);

        for id in ["not-an-id", "0123456789abcdef0123456789abcdef"] {
            let refusal = terminals.stop(id).await.unwrap_err();
            assert!(refusal.contains(id), "{refusal}");
        }
    }
}
