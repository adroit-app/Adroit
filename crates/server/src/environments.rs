//! The environments one server holds: each with state, settings and
//! extensions of its own, beside the machine's one key, peers and terminal
//! host.

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock, Weak};
use std::time::Duration;

use adroit_chat::Agent;
use adroit_link::Fingerprint;
use adroit_protocol::environments::{
    DEFAULT, Environment, EnvironmentsReply, EnvironmentsRequest, MovedSession, check_id,
};
use adroit_sessions::sessions::{Sessions, in_use, runs_in};
use adroit_sessions::surroundings::Surroundings;

use crate::serve::{Served, Shared};
use crate::terminals::Terminals;

/// The variable that tells a program Adroit runs which environment it is in.
pub const VARIABLE: &str = "ADROIT_ENVIRONMENT";

/// The variables set for all that runs in an environment.
pub trait Variables: Send + Sync {
    fn read(&self) -> Result<Vec<(String, String)>, String>;
}

/// Keeps the machine's list of environments, and the settings of each.
pub trait Store: Send + Sync {
    /// Every environment, the default one first. One whose entry cannot be
    /// used says why.
    fn list(&self) -> Result<Vec<Environment>, String>;

    /// What the environment `id`, whose state is in the folder `state`, is
    /// opened with.
    fn open(&self, id: &str, state: &Path) -> Result<Opening, String>;

    fn add(&self, id: &str, name: Option<&str>) -> Result<(), String>;

    fn rename(&self, id: &str, name: &str) -> Result<(), String>;

    /// Takes `id` off the list and deletes its settings.
    fn delete(&self, id: &str) -> Result<(), String>;
}

/// What one environment is opened with.
pub struct Opening {
    pub profile_settings: Option<Arc<dyn crate::profiles::Store>>,
    /// Supplies current account profiles for future launches and discovery.
    pub profile_source: Option<Arc<dyn adroit_sessions::profiles::Source>>,
    pub default_profile: Option<String>,
    pub requests: Option<Arc<dyn crate::requests::Preferences>>,
    /// The default scratch folder, unless the live setting overrides it.
    pub scratch: Option<PathBuf>,
    /// The program that runs one session host, and the arguments before its
    /// own.
    pub host: Vec<String>,
    /// The agents sessions can be started with, by name.
    pub agents: BTreeMap<String, Agent>,
    /// The most bytes one message of a session may hold.
    pub max_entry: u64,
    /// How long a stopped session is kept untouched before its record, log
    /// and images go: its conversation stays in the agent's own record.
    pub sessions_kept: Duration,
    /// The extensions the user turned on, run beside the server.
    pub extensions: Vec<adroit_extension_host::Extension>,
    /// What keeps which extensions there are, if anything does.
    pub keep_extensions: Option<Arc<dyn crate::extensions::KeepExtensions>>,
    /// What keeps the settings a window changes, if anything does.
    pub keep_settings: Option<Arc<dyn crate::settings::KeepSettings>>,
    /// Reads the configured directory sources each time they are requested.
    pub places: Option<Arc<dyn crate::places::Source>>,
    pub variables: Option<Arc<dyn Variables>>,
}

/// Where the environment `id` keeps its state, in the machine's `state`.
/// The default one's is the machine's own, as from before there were others.
/// The names of the others' are short, as their sessions' sockets are below
/// them.
pub fn state_in(state: &Path, id: &str) -> PathBuf {
    match id {
        DEFAULT => state.to_path_buf(),
        id => state.join("e").join(id),
    }
}

/// The folder that holds the session hosts' sockets and logs of the
/// environment `id`, in the machine's `state`.
pub fn sessions_in(state: &Path, id: &str) -> PathBuf {
    state_in(state, id).join(match id {
        DEFAULT => "sessions",
        _ => "s",
    })
}

/// The machine's state folder, for a session whose files are in `sessions`.
pub fn machine_of(sessions: &Path) -> Option<&Path> {
    let state = sessions.parent()?;
    match sessions.file_name()?.to_str()? {
        "sessions" => Some(state),
        "s" => {
            let environments = state.parent()?;
            (environments.file_name()? == "e")
                .then(|| environments.parent())
                .flatten()
        }
        _ => None,
    }
}

/// The variables of the environment `id`: those its settings name, and the
/// one that tells what runs there where it is.
pub(crate) struct Told {
    id: String,
    set: Option<Arc<dyn Variables>>,
}

impl Told {
    pub(crate) fn new(id: &str, set: Option<Arc<dyn Variables>>) -> Self {
        Self { id: id.into(), set }
    }
}

impl Variables for Told {
    fn read(&self) -> Result<Vec<(String, String)>, String> {
        let mut variables = match &self.set {
            Some(set) => set.read()?,
            None => Vec::new(),
        };
        variables.push((VARIABLE.into(), self.id.clone()));
        Ok(variables)
    }
}

/// What the sessions of one environment are told of the machine's others.
pub(crate) struct Around {
    pub(crate) id: String,
    pub(crate) variables: Arc<dyn Variables>,
    pub(crate) claims: PathBuf,
    pub(crate) environments: Weak<Environments>,
}

impl Surroundings for Around {
    fn variables(&self) -> Result<Vec<(String, String)>, String> {
        self.variables.read()
    }

    fn others(&self) -> Vec<(String, Sessions)> {
        let Some(environments) = self.environments.upgrade() else {
            return Vec::new();
        };
        let held = environments.held.read().expect("the environments");
        held.iter()
            .filter(|one| one.id != self.id)
            .filter_map(|one| Some((one.name.clone(), one.shared.as_ref().ok()?.sessions.clone())))
            .collect()
    }

    fn claims(&self) -> PathBuf {
        self.claims.clone()
    }
}

/// One environment while the server holds it.
pub(crate) struct Held {
    id: String,
    name: String,
    /// What its streams are served with, or why they are not.
    shared: Result<Arc<Shared>, String>,
    tending: Vec<tokio::task::AbortHandle>,
    /// Closed as it is let go, which cuts the streams still open in it.
    open: tokio::sync::watch::Sender<()>,
}

impl Held {
    pub(crate) fn new(
        listed: Environment,
        opened: Result<(Arc<Shared>, Vec<tokio::task::AbortHandle>), String>,
    ) -> Self {
        let (shared, tending) = match opened {
            Ok((shared, tending)) => (Ok(shared), tending),
            Err(problem) => (Err(problem), Vec::new()),
        };
        Self {
            id: listed.id,
            name: listed.name,
            shared,
            tending,
            open: tokio::sync::watch::Sender::new(()),
        }
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        for task in &self.tending {
            task.abort();
        }
    }
}

#[derive(Default)]
pub(crate) struct Environments {
    held: RwLock<Vec<Held>>,
    /// Held while the list is changed, so two changes at once do not cross.
    changing: tokio::sync::Mutex<()>,
}

impl Environments {
    pub(crate) fn hold(&self, held: Held) {
        self.held.write().expect("the environments").push(held);
    }

    /// What the streams of `id` are served with, and what is closed once it
    /// is let go; or why they are not.
    pub(crate) fn get(
        &self,
        id: &str,
    ) -> Result<(Arc<Shared>, tokio::sync::watch::Receiver<()>), String> {
        let held = self.held.read().expect("the environments");
        let one = held
            .iter()
            .find(|one| one.id == id)
            .ok_or_else(|| format!("this machine holds no environment {id}"))?;
        one.shared
            .as_ref()
            .map(|shared| (shared.clone(), one.open.subscribe()))
            .map_err(|problem| format!("the environment {id} cannot be used: {problem}"))
    }

    /// The session whose agent holds the key `client`, and its environment's.
    pub(crate) fn caller(&self, client: &Fingerprint) -> Option<(Arc<Shared>, String)> {
        self.usable().into_iter().find_map(|shared| {
            let id = shared.sessions.caller(client)?;
            Some((shared, id))
        })
    }

    /// Whether every environment could be opened.
    pub(crate) fn all_usable(&self) -> bool {
        let held = self.held.read().expect("the environments");
        held.iter().all(|one| one.shared.is_ok())
    }

    pub(crate) fn usable(&self) -> Vec<Arc<Shared>> {
        let held = self.held.read().expect("the environments");
        held.iter()
            .filter_map(|one| one.shared.as_ref().ok().cloned())
            .collect()
    }

    pub(crate) fn listed(&self) -> EnvironmentsReply {
        let held = self.held.read().expect("the environments");
        EnvironmentsReply::Environments {
            environments: held
                .iter()
                .map(|one| Environment {
                    id: one.id.clone(),
                    name: one.name.clone(),
                    problem: one.shared.as_ref().err().cloned(),
                })
                .collect(),
        }
    }

    fn name_of(&self, id: &str) -> Option<String> {
        let held = self.held.read().expect("the environments");
        held.iter()
            .find(|one| one.id == id)
            .map(|one| one.name.clone())
    }

    fn holds(&self, id: &str) -> bool {
        let held = self.held.read().expect("the environments");
        held.iter().any(|one| one.id == id)
    }

    fn take(&self, id: &str) -> Option<Held> {
        let mut held = self.held.write().expect("the environments");
        let at = held.iter().position(|one| one.id == id)?;
        Some(held.remove(at))
    }
}

/// Answers a request of the `environments` stream but for a watch, which is
/// answered as a list.
pub(crate) async fn answer(
    served: &Arc<Served>,
    request: EnvironmentsRequest,
) -> EnvironmentsReply {
    let changed = match request {
        EnvironmentsRequest::List | EnvironmentsRequest::Watch => Ok(()),
        EnvironmentsRequest::Add { id, name } => add(served, &id, name.as_deref()).await,
        EnvironmentsRequest::Rename { id, name } => rename(served, &id, &name).await,
        EnvironmentsRequest::Delete { id } => delete(served, &id).await,
        EnvironmentsRequest::MoveWorkspace { from, to, path } => {
            return match move_workspace(served, &from, &to, &path).await {
                Ok(sessions) => EnvironmentsReply::Moved { sessions },
                Err(reason) => EnvironmentsReply::Refused { reason },
            };
        }
    };
    match changed {
        Ok(()) => served.environments.listed(),
        Err(reason) => EnvironmentsReply::Refused { reason },
    }
}

fn store(served: &Served) -> Result<&Arc<dyn Store>, String> {
    served
        .store
        .as_ref()
        .ok_or_else(|| "this machine keeps no list of environments".into())
}

/// `name` as one is kept: on a line, and not blank.
fn named(name: &str) -> Result<&str, String> {
    let name = name.trim();
    if name.is_empty() || name.chars().any(char::is_control) {
        return Err("an environment's name is one line that is not blank".into());
    }
    Ok(name)
}

async fn add(served: &Arc<Served>, id: &str, name: Option<&str>) -> Result<(), String> {
    check_id(id)?;
    let name = name.map(named).transpose()?;
    let store = store(served)?;
    let _changing = served.environments.changing.lock().await;
    if store.list()?.iter().any(|one| one.id == id) {
        return Err(format!("this machine already has an environment {id}"));
    }
    // What one of this id taken off the list by hand left is not the new
    // one's to show.
    if state_in(&served.state, id).exists() {
        return Err(format!(
            "{} holds what an earlier environment {id} left; move it away or choose another id",
            state_in(&served.state, id).display()
        ));
    }
    store.add(id, name)?;
    let listed = Environment {
        id: id.into(),
        name: name.unwrap_or(id).into(),
        problem: None,
    };
    let held = crate::serve::open(served, listed).await;
    served.environments.hold(held);
    Ok(())
}

async fn rename(served: &Arc<Served>, id: &str, name: &str) -> Result<(), String> {
    let name = named(name)?;
    let store = store(served)?;
    let _changing = served.environments.changing.lock().await;
    store.rename(id, name)?;
    let mut held = served.environments.held.write().expect("the environments");
    if let Some(one) = held.iter_mut().find(|one| one.id == id) {
        one.name = name.into();
    }
    Ok(())
}

async fn delete(served: &Arc<Served>, id: &str) -> Result<(), String> {
    if id == DEFAULT {
        return Err("the default environment cannot be deleted".into());
    }
    check_id(id)?;
    let store = store(served)?;
    let _changing = served.environments.changing.lock().await;
    if !served.environments.holds(id) {
        return Err(format!("this machine holds no environment {id}"));
    }
    // Read from what the environment keeps rather than through its streams,
    // which one whose settings do not read has none of.
    let sessions = sessions_in(&served.state, id);
    let terminals = Terminals::on(served.terminal_host.clone())
        .in_environment(id, Arc::new(Told::new(id, None)));
    idle(&sessions, &terminals).await?;
    let held = served.environments.take(id).ok_or("it is already gone")?;
    // What was being started as it was let go shows itself now.
    if let Err(reason) = idle(&sessions, &terminals).await {
        served.environments.hold(held);
        return Err(reason);
    }
    if let Err(reason) = store.delete(id) {
        served.environments.hold(held);
        return Err(reason);
    }
    drop(held);
    terminals.end_all().await;
    let state = state_in(&served.state, id);
    tokio::task::spawn_blocking(move || match std::fs::remove_dir_all(state) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        removed => removed,
    })
    .await
    .map_err(io::Error::other)
    .flatten()
    .map_err(|error| {
        format!("the environment is off the list, but not all it kept could be deleted: {error}")
    })
}

/// Moves the workspace at `path` from the environment `from` to `to`, with
/// every session in it, and says what went along.
async fn move_workspace(
    served: &Arc<Served>,
    from: &str,
    to: &str,
    path: &str,
) -> Result<Vec<MovedSession>, String> {
    if from == to {
        return Err("the workspace is in that environment already".into());
    }
    // Held throughout, so that neither environment is deleted under the move.
    let _changing = served.environments.changing.lock().await;
    let (source, _) = served.environments.get(from)?;
    let (target, _) = served.environments.get(to)?;
    let name = served.environments.name_of(to).unwrap_or_else(|| to.into());
    source
        .sessions
        .move_workspace(&target.sessions, path, name)
        .await
}

/// Whether nothing runs in `folder`, which every environment reaches, or
/// what does. One whose settings do not read may have left sessions running,
/// so sessions are read from what each keeps.
pub(crate) async fn unused(served: &Served, folder: &str) -> Result<(), String> {
    let held: Vec<_> = {
        let held = served.environments.held.read().expect("the environments");
        held.iter()
            .map(|one| (one.id.clone(), one.shared.as_ref().ok().cloned()))
            .collect()
    };
    for (id, shared) in held {
        let running = runs_in(sessions_in(&served.state, &id), folder).await;
        if running.map_err(|error| error.to_string())? {
            return Err("a session still runs in it; stop it first".into());
        }
        let terminals = match shared {
            Some(shared) => shared.terminals.list().await?,
            None => {
                Terminals::on(served.terminal_host.clone())
                    .in_environment(&id, Arc::new(Told::new(&id, None)))
                    .list()
                    .await?
            }
        };
        if terminals.iter().any(|one| one.works_in(folder)) {
            return Err("a terminal still runs in it; close it first".into());
        }
    }
    Ok(())
}

/// Whether nothing runs in the environment, or what does.
async fn idle(sessions: &Path, terminals: &Terminals) -> Result<(), String> {
    if in_use(sessions).await.map_err(|error| error.to_string())? {
        return Err("a session still runs in the environment; end it first".into());
    }
    if terminals
        .list()
        .await?
        .iter()
        .any(|terminal| terminal.running)
    {
        return Err("a terminal still runs in the environment; end it first".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_session_s_machine_is_found_from_where_its_environment_keeps_it() {
        let state = Path::new("/state");
        for id in [DEFAULT, "work"] {
            assert_eq!(machine_of(&sessions_in(state, id)), Some(state), "{id}");
        }
        assert_eq!(machine_of(Path::new("/state/elsewhere")), None);
        assert_eq!(machine_of(Path::new("/state/s")), None);
    }

    #[test]
    fn the_default_environment_keeps_what_the_machine_had() {
        assert_eq!(
            sessions_in(Path::new("/state"), DEFAULT),
            Path::new("/state/sessions")
        );
    }
}
