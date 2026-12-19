//! The host: what windows watch, what the extensions add, and the extensions
//! it runs.

use std::collections::BTreeMap;
use std::sync::{Arc, Mutex, OnceLock};

use adroit_extension::{Commanded, HostRequest, Manifest, RpcError};
use adroit_protocol::extension::{ClientKind, Contribution, Subject};
use serde_json::{Map, Value};
use tokio::sync::{broadcast, mpsc, oneshot};
use tokio::task::JoinHandle;

use crate::added::{Added, cares_about, declared, for_client};
use crate::run::{Told, run};

/// An extension the user turned on, with the settings the user gave it.
#[derive(Clone, Debug)]
pub struct Extension {
    pub manifest: Manifest,
    pub settings: Map<String, Value>,
}

/// What a host beside a machine tells the extensions permitted
/// [`adroit_extension::agents::PERMISSION`]: the agents sessions start with
/// there, read again each time one asks.
pub trait Agents: Send + Sync {
    /// The agents now, each as the adroit-chat crate describes one.
    fn agents(&self) -> Result<Vec<Value>, String>;
}

impl<F: Fn() -> Result<Vec<Value>, String> + Send + Sync> Agents for F {
    fn agents(&self) -> Result<Vec<Value>, String> {
        self()
    }
}

/// Why an extension gave no answer.
#[derive(Clone, Debug, PartialEq, thiserror::Error)]
pub enum AskError {
    #[error("{extension} provides no {kind}")]
    NotProvided { extension: String, kind: String },
    #[error("{extension} has no command {command} about {subject}")]
    NotDeclared {
        extension: String,
        command: String,
        subject: String,
    },
    #[error("{0} ended before it answered")]
    Ended(String),
    #[error("{0} did not answer in time")]
    TimedOut(String),
    #[error("{extension} refused: {error}")]
    Refused { extension: String, error: RpcError },
    #[error("{extension} answered what does not read: {reason}")]
    Unreadable { extension: String, reason: String },
}

/// Why a setting cannot be set.
#[derive(Debug, PartialEq, thiserror::Error)]
pub enum SetError {
    #[error("no extension {0} runs")]
    NotRunning(String),
    #[error(transparent)]
    Manifest(#[from] adroit_extension::ManifestError),
    #[error("{0}")]
    NotKept(String),
}

/// How long an extension has to run a command.
const COMMAND_PATIENCE: std::time::Duration = std::time::Duration::from_secs(60);

/// Sends `request` to the extension `peer` runs, and waits for its answer.
async fn ask(peer: &Peer, request: HostRequest) -> Result<Value, AskError> {
    let extension = &peer.manifest.id;
    let ended = || AskError::Ended(extension.clone());
    let (answer, answered) = oneshot::channel();
    peer.told
        .send(Told::Ask { request, answer })
        .map_err(|_| ended())?;
    match answered.await {
        Ok(Ok(answer)) => Ok(answer),
        Ok(Err(error)) => Err(AskError::Refused {
            extension: extension.clone(),
            error,
        }),
        Err(_) => Err(ended()),
    }
}

/// The extensions a host runs, and what they add.
pub struct Host {
    pub(crate) shared: Arc<Shared>,
    running: Vec<Running>,
}

struct Running {
    peer: Peer,
    /// The settings it was last run with.
    settings: Mutex<Map<String, Value>>,
    task: JoinHandle<()>,
}

/// An extension a host runs, as the others' requests reach it.
#[derive(Clone)]
pub(crate) struct Peer {
    pub(crate) manifest: Arc<Manifest>,
    pub(crate) told: mpsc::UnboundedSender<Told>,
}

pub(crate) struct Shared {
    pub(crate) state: Mutex<State>,
    pub(crate) changes: broadcast::Sender<Added>,
    /// Every extension the host runs, once all are started.
    pub(crate) peers: OnceLock<Vec<Peer>>,
    /// The machine's agents, for a host beside one.
    pub(crate) agents: Option<Arc<dyn Agents>>,
    /// The variables every extension runs with, over the host's own.
    pub(crate) env: Vec<(String, String)>,
}

#[derive(Default)]
pub(crate) struct State {
    /// How many windows watch each subject.
    pub(crate) watched: BTreeMap<Subject, usize>,
    /// What each extension adds about each subject, never empty.
    pub(crate) added: BTreeMap<(String, Subject), Vec<Contribution>>,
}

impl Shared {
    /// Keeps `contributions` as what `extension` adds about `subject`, while
    /// a window watches it, and tells the subscribers.
    pub(crate) fn update(
        &self,
        extension: &str,
        subject: &Subject,
        contributions: Vec<Contribution>,
    ) {
        let mut state = self.state.lock().expect("the host's state is not poisoned");
        if !state.watched.contains_key(subject) {
            return;
        }
        Self::keep(&mut state, &self.changes, extension, subject, contributions);
    }

    /// Takes away what `extension` adds about `subject`.
    pub(crate) fn take_away(&self, extension: &str, subject: &Subject) {
        let mut state = self.state.lock().expect("the host's state is not poisoned");
        Self::keep(&mut state, &self.changes, extension, subject, Vec::new());
    }

    pub(crate) fn keep(
        state: &mut State,
        changes: &broadcast::Sender<Added>,
        extension: &str,
        subject: &Subject,
        contributions: Vec<Contribution>,
    ) {
        let key = (extension.to_string(), subject.clone());
        let unchanged = state
            .added
            .get(&key)
            .map_or(contributions.is_empty(), |kept| kept == &contributions);
        if unchanged {
            return;
        }
        if contributions.is_empty() {
            state.added.remove(&key);
        } else {
            state.added.insert(key, contributions.clone());
        }
        let _ = changes.send(Added {
            extension: extension.to_string(),
            subject: subject.clone(),
            contributions,
        });
    }

    /// Takes away everything `extension` adds.
    pub(crate) fn clear(&self, extension: &str) {
        let subjects: Vec<Subject> = {
            let state = self.state.lock().expect("the host's state is not poisoned");
            state
                .added
                .keys()
                .filter(|(of, _)| of == extension)
                .map(|(_, subject)| subject.clone())
                .collect()
        };
        for subject in subjects {
            self.take_away(extension, &subject);
        }
    }

    fn peers(&self) -> &[Peer] {
        self.peers.get().map_or(&[], Vec::as_slice)
    }

    /// The extensions that provide `kind`, of the highest rank first, and
    /// in the order they were started among those of one rank.
    pub(crate) fn providers(&self, kind: &str) -> Vec<String> {
        let mut providers: Vec<(i64, &str)> = self
            .peers()
            .iter()
            .filter_map(|peer| {
                let provides = peer.manifest.provides(kind)?;
                Some((provides.rank, peer.manifest.id.as_str()))
            })
            .collect();
        providers.sort_by_key(|(rank, _)| std::cmp::Reverse(*rank));
        providers
            .into_iter()
            .map(|(_, id)| id.to_string())
            .collect()
    }

    /// Asks `extension` for `request`, in the terms of a provider of `kind`,
    /// and waits for its answer as long as it runs.
    pub(crate) async fn provide(
        &self,
        extension: &str,
        kind: &str,
        request: Value,
    ) -> Result<Value, AskError> {
        let peer = self
            .peers()
            .iter()
            .find(|peer| peer.manifest.id == extension && peer.manifest.provides(kind).is_some())
            .ok_or_else(|| AskError::NotProvided {
                extension: extension.into(),
                kind: kind.into(),
            })?;
        let request = HostRequest::Provide {
            provider: kind.into(),
            request,
        };
        ask(peer, request).await
    }

    pub(crate) fn watched(&self) -> Vec<Subject> {
        let state = self.state.lock().expect("the host's state is not poisoned");
        state.watched.keys().cloned().collect()
    }
}

impl Host {
    /// Starts every extension in `extensions`, beside no machine.
    pub fn start(extensions: impl IntoIterator<Item = Extension>) -> Self {
        Self::started(extensions, None, Vec::new())
    }

    /// Starts every extension in `extensions`, with the variables `env` set,
    /// beside a machine whose agents `agents` reads.
    pub fn start_on_machine(
        extensions: impl IntoIterator<Item = Extension>,
        agents: Arc<dyn Agents>,
        env: Vec<(String, String)>,
    ) -> Self {
        Self::started(extensions, Some(agents), env)
    }

    fn started(
        extensions: impl IntoIterator<Item = Extension>,
        agents: Option<Arc<dyn Agents>>,
        env: Vec<(String, String)>,
    ) -> Self {
        let shared = Arc::new(Shared {
            state: Mutex::default(),
            changes: broadcast::channel(256).0,
            peers: OnceLock::new(),
            agents,
            env,
        });
        let starting: Vec<_> = extensions
            .into_iter()
            .map(|extension| {
                let manifest = Arc::new(extension.manifest);
                let (told, hears) = mpsc::unbounded_channel();
                (Peer { manifest, told }, extension.settings, hears)
            })
            .collect();
        // Every peer is known before any starts, so that what the first
        // asks reaches the last.
        let peers = starting.iter().map(|(peer, ..)| peer.clone()).collect();
        let _ = shared.peers.set(peers);
        let running = starting
            .into_iter()
            .map(|(peer, settings, hears)| {
                let task = tokio::spawn(run(
                    peer.manifest.clone(),
                    settings.clone(),
                    shared.clone(),
                    hears,
                ));
                Running {
                    peer,
                    settings: Mutex::new(settings),
                    task,
                }
            })
            .collect();
        Self { shared, running }
    }

    /// One more window looks at `subject`.
    pub fn watch(&self, subject: &Subject) {
        let mut state = self
            .shared
            .state
            .lock()
            .expect("the host's state is not poisoned");
        let windows = state.watched.entry(subject.clone()).or_default();
        *windows += 1;
        if *windows == 1 {
            self.tell(subject, || Told::Watch(subject.clone()));
        }
    }

    /// A window no longer looks at `subject`.
    pub fn unwatch(&self, subject: &Subject) {
        {
            let mut state = self
                .shared
                .state
                .lock()
                .expect("the host's state is not poisoned");
            let Some(windows) = state.watched.get_mut(subject) else {
                return;
            };
            *windows -= 1;
            if *windows > 0 {
                return;
            }
            state.watched.remove(subject);
            self.tell(subject, || Told::Unwatch(subject.clone()));
            for running in &self.running {
                Shared::keep(
                    &mut state,
                    &self.shared.changes,
                    &running.peer.manifest.id,
                    subject,
                    Vec::new(),
                );
            }
        }
    }

    fn tell(&self, subject: &Subject, told: impl Fn() -> Told) {
        for running in &self.running {
            if cares_about(&running.peer.manifest, subject) {
                let _ = running.peer.told.send(told());
            }
        }
    }

    /// The extensions that provide `kind`, of the highest rank first, and
    /// in the order they were started among those of one rank.
    pub fn providers(&self, kind: &str) -> Vec<String> {
        self.shared.providers(kind)
    }

    /// Asks `extension` for `request`, in the terms of a provider of `kind`,
    /// and waits for its answer as long as it runs.
    pub async fn provide(
        &self,
        extension: &str,
        kind: &str,
        request: Value,
    ) -> Result<Value, AskError> {
        self.shared.provide(extension, kind, request).await
    }

    /// Has `extension` run its command `id` about `subject` with `argument`,
    /// and gives what to tell and show the user. Only a command its manifest
    /// declares for that kind of subject is run.
    pub async fn command(
        &self,
        extension: &str,
        id: &str,
        subject: &Subject,
        argument: Value,
    ) -> Result<Commanded, AskError> {
        let offered = Contribution::Command {
            id: id.into(),
            title: None,
            icon: None,
        };
        let running = self
            .running
            .iter()
            .find(|running| {
                running.peer.manifest.id == extension
                    && declared(&running.peer.manifest, subject, &offered).is_some()
            })
            .ok_or_else(|| AskError::NotDeclared {
                extension: extension.into(),
                command: id.into(),
                subject: serde_json::to_string(subject).unwrap_or_default(),
            })?;
        let request = HostRequest::Command {
            id: id.into(),
            subject: subject.clone(),
            argument,
        };
        let answer = tokio::time::timeout(COMMAND_PATIENCE, ask(&running.peer, request))
            .await
            .map_err(|_| AskError::TimedOut(extension.into()))??;
        serde_json::from_value(answer).map_err(|e| AskError::Unreadable {
            extension: extension.into(),
            reason: e.to_string(),
        })
    }

    /// Each extension it runs, with the settings it was last run with.
    pub fn configured(&self) -> Vec<(Arc<Manifest>, Map<String, Value>)> {
        self.running
            .iter()
            .map(|running| {
                let settings = running.settings.lock().expect("settings").clone();
                (running.peer.manifest.clone(), settings)
            })
            .collect()
    }

    /// Sets `key` of `extension` to `value`, if its manifest declares `key`
    /// to take such a value and `keep` keeps it, and runs the extension
    /// again with it. One change to an extension's settings is made at a
    /// time, so two at once both hold.
    pub fn set(
        &self,
        extension: &str,
        key: &str,
        value: Value,
        keep: impl FnOnce() -> Result<(), String>,
    ) -> Result<(), SetError> {
        let running = self
            .running
            .iter()
            .find(|running| running.peer.manifest.id == extension)
            .ok_or_else(|| SetError::NotRunning(extension.into()))?;
        let mut settings = running.settings.lock().expect("settings");
        let mut given = settings.clone();
        given.insert(key.into(), value);
        let checked = running.peer.manifest.settings(&given)?;
        keep().map_err(SetError::NotKept)?;
        *settings = checked.clone();
        let _ = running.peer.told.send(Told::Settings(checked));
        Ok(())
    }

    /// What the extensions add now, and every change after it.
    pub fn subscribe(&self) -> (Vec<Added>, broadcast::Receiver<Added>) {
        let state = self
            .shared
            .state
            .lock()
            .expect("the host's state is not poisoned");
        let now = state
            .added
            .iter()
            .map(|((extension, subject), contributions)| Added {
                extension: extension.clone(),
                subject: subject.clone(),
                contributions: contributions.clone(),
            })
            .collect();
        (now, self.shared.changes.subscribe())
    }

    /// What of `added` a window of the kind `client` is shown.
    pub fn for_client(&self, added: &Added, client: Option<&ClientKind>) -> Added {
        let contributions = self
            .running
            .iter()
            .find(|running| running.peer.manifest.id == added.extension)
            .map(|running| {
                for_client(
                    &running.peer.manifest,
                    &added.subject,
                    &added.contributions,
                    client,
                )
            })
            .unwrap_or_default();
        Added {
            contributions,
            ..added.clone()
        }
    }

    /// Asks every extension to end, and waits until each has.
    pub async fn shutdown(mut self) {
        let running = std::mem::take(&mut self.running);
        for one in &running {
            let _ = one.peer.told.send(Told::Shutdown);
        }
        for running in running {
            let _ = running.task.await;
        }
    }
}

impl Drop for Host {
    fn drop(&mut self) {
        for running in &self.running {
            running.task.abort();
        }
    }
}
