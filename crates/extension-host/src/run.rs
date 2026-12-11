//! One extension's process, run again whenever it ends until it is asked to
//! end.

use std::collections::{BTreeSet, HashMap};
use std::io;
use std::process::Stdio;
use std::sync::Arc;
use std::time::Duration;

use adroit_extension::{
    ExtensionNotification, ExtensionRequest, HostNotification, HostRequest, Incoming, Manifest,
    PROTOCOL, RpcError, notification_line, read_line, request_line, response_line, vcs,
};
use adroit_protocol::extension::Subject;
use serde_json::{Map, Value};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, Lines};
use tokio::process::{Child, ChildStdin, ChildStdout, Command};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinSet;
use tokio::time::{Instant, sleep, timeout};

use crate::added::{accepted, cares_about};
use crate::host::{EditorNotice, Shared};

/// How long an extension has to answer `initialize` or `shutdown`, and to
/// end after `exit`.
/// The kind of provider whose editors draw in windows.
const EDITOR: &str = "editor";

const PATIENCE: Duration = Duration::from_secs(5);
/// How long what an extension said before it ended is read after it has.
const LAST_WORDS: Duration = Duration::from_millis(500);
/// The wait before running an extension again, doubled each time it ends
/// soon after it started.
const FIRST_WAIT: Duration = Duration::from_millis(200);
const LONGEST_WAIT: Duration = Duration::from_secs(30);
/// How long an extension must have run for its next end to be waited on as
/// if it were the first.
const STEADY: Duration = Duration::from_secs(60);

/// An answer the core waits on.
pub(crate) type Waiting = oneshot::Sender<Result<Value, RpcError>>;

#[derive(Debug)]
pub(crate) enum Told {
    Watch(Subject),
    Unwatch(Subject),
    /// A request the core waits on the answer to.
    Ask {
        request: HostRequest,
        answer: Waiting,
    },
    /// To be run again with these settings.
    Settings(Map<String, Value>),
    Shutdown,
}

pub(crate) async fn run(
    manifest: Arc<Manifest>,
    mut settings: Map<String, Value>,
    shared: Arc<Shared>,
    mut hears: mpsc::UnboundedReceiver<Told>,
) {
    let mut wait = FIRST_WAIT;
    loop {
        let started = Instant::now();
        let ended = match Process::start(&manifest, &settings).await {
            Ok(process) => process.serve(&manifest, &shared, &mut hears).await,
            Err(_) => Ended::Failed,
        };
        shared.clear(&manifest.id);
        match ended {
            Ended::Asked => return,
            Ended::Settled(new) => {
                settings = new;
                wait = FIRST_WAIT;
                continue;
            }
            Ended::Failed => {}
        }
        wait = if started.elapsed() >= STEADY {
            FIRST_WAIT
        } else {
            wait
        };
        // Told to end while waiting, it ends; what it was told to watch is
        // told afresh when it starts again.
        let deadline = sleep(wait);
        tokio::pin!(deadline);
        loop {
            tokio::select! {
                () = &mut deadline => break,
                told = hears.recv() => match told {
                    None | Some(Told::Shutdown) => return,
                    Some(Told::Settings(new)) => {
                        settings = new;
                        break;
                    }
                    Some(_) => {}
                },
            }
        }
        wait = (wait * 2).min(LONGEST_WAIT);
    }
}

enum Ended {
    /// It was asked to end.
    Asked,
    /// It was asked to end, to be run again with these settings.
    Settled(Map<String, Value>),
    /// It ended by itself, or could not be run.
    Failed,
}

struct Process {
    child: Child,
    stdin: ChildStdin,
    stdout: Lines<BufReader<ChildStdout>>,
    next_id: u64,
}

impl Process {
    async fn start(manifest: &Manifest, settings: &Map<String, Value>) -> io::Result<Self> {
        let command = manifest.entry.command_on(std::env::consts::OS);
        let mut child = Command::new(&command[0])
            .args(&command[1..])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true)
            .spawn()?;
        let stdin = child.stdin.take().expect("stdin is piped");
        let stdout = BufReader::new(child.stdout.take().expect("stdout is piped")).lines();
        let mut process = Self {
            child,
            stdin,
            stdout,
            next_id: 1,
        };
        let answer = process
            .ask(&HostRequest::Initialize {
                protocol: PROTOCOL.into(),
                settings: settings.clone(),
            })
            .await?;
        let speaks = answer
            .get("protocol")
            .and_then(Value::as_str)
            .and_then(|protocol| semver::Version::parse(protocol).ok());
        if !speaks.is_some_and(|speaks| manifest.engines.adroit.matches(&speaks)) {
            return Err(io::Error::other("it speaks no protocol it declares"));
        }
        Ok(process)
    }

    /// Sends `request` and waits for its answer, refusing what it asks
    /// meanwhile and setting aside what it tells.
    async fn ask(&mut self, request: &HostRequest) -> io::Result<Value> {
        let id = self.next_id;
        self.next_id += 1;
        self.write(&request_line(id, request)).await?;
        timeout(PATIENCE, async {
            loop {
                let Some(line) = self.stdout.next_line().await? else {
                    return Err(io::ErrorKind::UnexpectedEof.into());
                };
                match read_line::<HostRequest, ExtensionNotification>(line.as_bytes()) {
                    Some(Incoming::Response {
                        id: answered,
                        outcome,
                    }) if answered == id => return outcome.map_err(io::Error::other),
                    Some(Incoming::Request { id, .. } | Incoming::Refused { id, .. }) => {
                        self.write(&refusal(&id)).await?;
                    }
                    _ => {}
                }
            }
        })
        .await
        .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))?
    }

    /// Writes `line`, failing if it is not taken in time.
    async fn write(&mut self, line: &[u8]) -> io::Result<()> {
        timeout(PATIENCE, self.stdin.write_all(line))
            .await
            .map_err(|_| io::Error::from(io::ErrorKind::TimedOut))?
    }

    async fn serve(
        self,
        manifest: &Arc<Manifest>,
        shared: &Arc<Shared>,
        hears: &mut mpsc::UnboundedReceiver<Told>,
    ) -> Ended {
        let Self {
            mut child,
            stdin,
            mut stdout,
            mut next_id,
        } = self;
        let mut pending: HashMap<u64, Waiting> = HashMap::new();
        // Written from a task of its own, so that what it says is read while
        // what it is told waits to be taken in.
        let (queue, mut writer) = {
            let (queue, mut lines) = mpsc::unbounded_channel::<Vec<u8>>();
            let writer = tokio::spawn(async move {
                let mut stdin = stdin;
                while let Some(line) = lines.recv().await {
                    timeout(PATIENCE, stdin.write_all(&line)).await.ok()?.ok()?;
                }
                Some(stdin)
            });
            (queue, writer)
        };
        let mut settled = None;
        let mut watching = BTreeSet::new();
        // What it asked, being answered, by the id it asked with; refused
        // when it is asked to end.
        let mut answering = JoinSet::new();
        let mut asked: HashMap<tokio::task::Id, Value> = HashMap::new();
        for subject in shared.watched() {
            if cares_about(manifest, &subject) && watching.insert(subject.clone()) {
                let _ = queue.send(notification_line(&HostNotification::Watch { subject }));
            }
        }
        loop {
            tokio::select! {
                told = hears.recv() => {
                    let told = match told {
                        None | Some(Told::Shutdown) => break,
                        Some(Told::Settings(new)) => {
                            settled = Some(new);
                            break;
                        }
                        Some(Told::Watch(subject)) if watching.insert(subject.clone()) => {
                            HostNotification::Watch { subject }
                        }
                        Some(Told::Unwatch(subject)) if watching.remove(&subject) => {
                            HostNotification::Unwatch { subject }
                        }
                        Some(Told::Ask { request, answer }) => {
                            pending.retain(|_, waiting| !waiting.is_closed());
                            pending.insert(next_id, answer);
                            let _ = queue.send(request_line(next_id, &request));
                            next_id += 1;
                            continue;
                        }
                        Some(_) => continue,
                    };
                    let _ = queue.send(notification_line(&told));
                }
                Some(done) = answering.join_next_with_id(), if !answering.is_empty() => {
                    let (task, outcome) = match done {
                        Ok((task, outcome)) => (task, Some(outcome)),
                        Err(e) => (e.id(), None),
                    };
                    if let Some(id) = asked.remove(&task) {
                        let _ = queue.send(match outcome {
                            Some(outcome) => response_line(&id, outcome),
                            None => refusal(&id),
                        });
                    }
                }
                _ = &mut writer => {
                    last_words(manifest, shared, &watching, &mut pending, &mut stdout).await;
                    return Ended::Failed;
                }
                _ = child.wait() => {
                    last_words(manifest, shared, &watching, &mut pending, &mut stdout).await;
                    return Ended::Failed;
                }
                line = stdout.next_line() => {
                    let Ok(Some(line)) = line else {
                        return Ended::Failed;
                    };
                    if let Some((id, request)) = heard(manifest, shared, &watching, &mut pending, line.as_bytes()) {
                        let (manifest, shared) = (manifest.clone(), shared.clone());
                        let task = answering.spawn(async move {
                            answer(&manifest, &shared, request).await
                        });
                        asked.insert(task.id(), id);
                    }
                }
            }
        }
        drop(pending);
        drop(answering);
        for id in asked.values() {
            let _ = queue.send(refusal(id));
        }
        // Asked to end, it is still heard while it lets go, so it is never
        // left unable to write what it says before it answers.
        let _ = queue.send(request_line(next_id, &HostRequest::Shutdown));
        let answered = timeout(PATIENCE, async {
            while let Ok(Some(line)) = stdout.next_line().await {
                match read_line::<ExtensionRequest, ExtensionNotification>(line.as_bytes()) {
                    Some(Incoming::Response { id, .. }) if id == next_id => return true,
                    Some(Incoming::Request { id, .. } | Incoming::Refused { id, .. }) => {
                        let _ = queue.send(refusal(&id));
                    }
                    _ => {}
                }
            }
            false
        })
        .await;
        if answered == Ok(true) {
            let _ = queue.send(notification_line(&HostNotification::Exit));
            drop(queue);
            let ended = timeout(PATIENCE, async {
                loop {
                    tokio::select! {
                        _ = child.wait() => return,
                        line = stdout.next_line() => {
                            if !matches!(line, Ok(Some(_))) {
                                let _ = child.wait().await;
                                return;
                            }
                        }
                    }
                }
            });
            if ended.await.is_ok() {
                let _ = writer.await;
                return settled.map_or(Ended::Asked, Ended::Settled);
            }
        }
        writer.abort();
        let _ = child.kill().await;
        settled.map_or(Ended::Asked, Ended::Settled)
    }
}

/// Hears what an extension that has ended, or can no longer be told
/// anything, said before. Its output can stay open after it ends, held by a
/// process it started, so it is read to its end for a moment only: what it
/// said before it ended is already there.
async fn last_words(
    manifest: &Manifest,
    shared: &Shared,
    watching: &BTreeSet<Subject>,
    pending: &mut HashMap<u64, Waiting>,
    stdout: &mut Lines<BufReader<ChildStdout>>,
) {
    let _ = timeout(LAST_WORDS, async {
        while let Ok(Some(line)) = stdout.next_line().await {
            heard(manifest, shared, watching, pending, line.as_bytes());
        }
    })
    .await;
}

/// What `line` asks, to be answered with its id, if anything, having kept
/// what it tells.
fn heard(
    manifest: &Manifest,
    shared: &Shared,
    watching: &BTreeSet<Subject>,
    pending: &mut HashMap<u64, Waiting>,
    line: &[u8],
) -> Option<(Value, Result<ExtensionRequest, RpcError>)> {
    match read_line::<ExtensionRequest, ExtensionNotification>(line)? {
        Incoming::Notification(ExtensionNotification::Update {
            subject,
            contributions,
        }) => {
            if watching.contains(&subject) {
                let contributions = accepted(manifest, &subject, contributions);
                shared.update(&manifest.id, &subject, contributions);
            }
            None
        }
        Incoming::Notification(ExtensionNotification::Draw { editor, frame }) => {
            if manifest.provides(EDITOR).is_some() {
                let _ = shared.editors.send(EditorNotice::Draw {
                    extension: manifest.id.clone(),
                    editor,
                    frame,
                });
            }
            None
        }
        Incoming::Notification(ExtensionNotification::Act { editor, action }) => {
            if manifest.provides(EDITOR).is_some() {
                let _ = shared.editors.send(EditorNotice::Act {
                    extension: manifest.id.clone(),
                    editor,
                    action,
                });
            }
            None
        }
        Incoming::Notification(ExtensionNotification::Complete {
            editor,
            word,
            column,
        }) => {
            if manifest.provides(EDITOR).is_some() {
                let _ = shared.editors.send(EditorNotice::Complete {
                    extension: manifest.id.clone(),
                    editor,
                    word,
                    column,
                });
            }
            None
        }
        Incoming::Request { id, request } => Some((id, Ok(request))),
        Incoming::Refused { id, error } => Some((id, Err(error))),
        Incoming::Response { id, outcome } => {
            if let Some(waiting) = id.as_u64().and_then(|id| pending.remove(&id)) {
                let _ = waiting.send(outcome);
            }
            None
        }
    }
}

/// The answer to what the extension of `manifest` asked, or why there is
/// none.
async fn answer(
    manifest: &Manifest,
    shared: &Shared,
    asked: Result<ExtensionRequest, RpcError>,
) -> Result<Value, RpcError> {
    let refused = |message: String| RpcError {
        code: REFUSED,
        message,
    };
    match asked? {
        ExtensionRequest::Repository { path } => {
            if !manifest.permissions.contains(vcs::KIND) {
                return Err(refused(format!(
                    "{} is not permitted {}",
                    manifest.id,
                    vcs::KIND
                )));
            }
            let repository = shared
                .repository(&path)
                .await
                .map_err(|e| refused(e.to_string()))?;
            Ok(serde_json::to_value(repository).expect("a repository serializes"))
        }
    }
}

/// The code of a request the host understood and would not answer.
const REFUSED: i64 = -32000;

/// The refusal of the request `id`, asked while the extension is shutting
/// down.
fn refusal(id: &Value) -> Vec<u8> {
    let refused = RpcError {
        code: REFUSED,
        message: "the extension is shutting down".into(),
    };
    response_line(id, Err(refused))
}
