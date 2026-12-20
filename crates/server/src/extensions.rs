//! The extensions of an environment: those it runs beside the work, those the
//! desktop app has run on this computer, and turning each on and off.

use std::sync::Arc;

use adroit_extension::editor::{self, Offered};
use adroit_extension::{Manifest, Runs, SettingValue, SubjectKind};
use adroit_extension_host::{Extension, Host};
use adroit_protocol::extension::{Configured, DeclaredSection, SettingKind, SettingShown};
use serde_json::{Map, Value};
use tokio::sync::{Mutex, OnceCell};

use crate::settings::KeepSettings;

/// An extension the settings name or that comes with Adroit, whether it runs
/// or not.
#[derive(Clone, Debug)]
pub struct Known {
    pub id: String,
    /// What runs it; none when its manifest does not read.
    pub extension: Option<Extension>,
    pub enabled: bool,
    /// Where it was installed from; none for one that comes with Adroit.
    pub from: Option<String>,
    /// Why it cannot be run.
    pub problem: Option<String>,
}

impl Known {
    /// What to run it with, when it is on and runs where `runs` says.
    pub fn on(&self, runs: Runs) -> Option<&Extension> {
        self.extension.as_ref().filter(|extension| {
            self.enabled && self.problem.is_none() && extension.manifest.runs == runs
        })
    }
}

/// Keeps which extensions a machine has, and which of them run.
pub trait KeepExtensions: Send + Sync {
    /// Every extension as the settings have it now.
    fn known(&self) -> Result<Vec<Known>, String>;

    /// Keeps whether `extension` runs.
    fn turn(&self, extension: &str, on: bool) -> Result<(), String>;

    /// Reads the extension at `from`, leaving nothing of it here.
    fn inspect(&self, from: &str) -> Result<Known, String>;

    /// Keeps the extension at `from`, turned on, in place of one by its id.
    fn install(&self, from: &str) -> Result<Known, String>;

    /// Forgets `extension` and its settings.
    fn uninstall(&self, extension: &str) -> Result<(), String>;
}

pub(crate) struct Extensions {
    /// Those beside the work.
    pub(crate) machine: Arc<Host>,
    /// Those of the desktop app, run from when it first asks for what they
    /// do: the server of a computer no app runs on starts none.
    window: OnceCell<Host>,
    env: Vec<(String, String)>,
    kept: Option<Arc<dyn KeepExtensions>>,
    /// Held while one is turned on or off, so that what runs ends up as what
    /// is kept.
    changing: Mutex<()>,
}

impl Extensions {
    pub(crate) fn new(
        machine: Arc<Host>,
        env: Vec<(String, String)>,
        kept: Option<Arc<dyn KeepExtensions>>,
    ) -> Self {
        Self {
            machine,
            window: OnceCell::new(),
            env,
            kept,
            changing: Mutex::default(),
        }
    }

    /// What runs the desktop app's, started when nothing runs them yet.
    pub(crate) async fn window(&self) -> Result<&Host, String> {
        if let Some(host) = self.window.get() {
            return Ok(host);
        }
        // Held until the host is in its place, so that a change made
        // meanwhile finds it there.
        let _changing = self.changing.lock().await;
        self.window
            .get_or_try_init(|| async {
                let known = self.known().await?;
                let on = known
                    .iter()
                    .filter_map(|one| one.on(Runs::Window).cloned())
                    .collect::<Vec<_>>();
                Ok(Host::start_for_window(on, self.env.clone()))
            })
            .await
    }

    /// What runs `extension` now, if anything does.
    fn running(&self, extension: &str) -> Option<&Host> {
        [Some(self.machine.as_ref()), self.window.get()]
            .into_iter()
            .flatten()
            .find(|host| host.runs(extension))
    }

    /// Asks the store, which may read files and run `git`, on a thread that
    /// may wait.
    async fn asked<T: Send + 'static>(
        &self,
        ask: impl FnOnce(&dyn KeepExtensions) -> Result<T, String> + Send + 'static,
    ) -> Result<T, String> {
        let kept = self
            .kept
            .clone()
            .ok_or("this machine keeps no list of extensions")?;
        tokio::task::spawn_blocking(move || ask(kept.as_ref()))
            .await
            .map_err(|error| error.to_string())?
    }

    async fn known(&self) -> Result<Vec<Known>, String> {
        if self.kept.is_some() {
            return self.asked(|kept| kept.known()).await;
        }
        let running = self.machine.configured().into_iter();
        Ok(running
            .map(|(manifest, settings)| Known {
                id: manifest.id.clone(),
                extension: Some(Extension {
                    manifest: (*manifest).clone(),
                    settings,
                }),
                enabled: true,
                from: None,
                problem: None,
            })
            .collect())
    }

    pub(crate) async fn listed(
        &self,
        finds: impl Fn(&str) -> bool,
    ) -> Result<Vec<Configured>, String> {
        let mut listed = Vec::new();
        for known in self.known().await? {
            let mut one = shown(&known);
            if known.enabled && one.problem.is_none() {
                one.problem = self.problem(&known.id, &finds).await;
            }
            listed.push(one);
        }
        Ok(listed)
    }

    /// Why `extension`, kept as one to run, does nothing.
    async fn problem(&self, extension: &str, finds: impl Fn(&str) -> bool) -> Option<String> {
        let host = self.running(extension)?;
        if let Some(problem) = host.problem(extension) {
            return Some(problem);
        }
        let (manifest, _) = host
            .configured()
            .into_iter()
            .find(|(manifest, _)| manifest.id == extension)?;
        manifest.provides(editor::KIND)?;
        let request = serde_json::to_value(editor::Request::Offer).ok()?;
        let offered = host.provide(extension, editor::KIND, request);
        let offered = tokio::time::timeout(OFFERED_WITHIN, offered)
            .await
            .ok()?
            .ok()?;
        let Offered { program, .. } = serde_json::from_value::<Option<Offered>>(offered).ok()??;
        (!finds(&program)).then(|| format!("{program} is not installed on this computer"))
    }

    pub(crate) async fn set(
        &self,
        extension: &str,
        key: &str,
        value: Value,
        settings: &dyn KeepSettings,
    ) -> Result<(), String> {
        let _changing = self.changing.lock().await;
        let keep = || settings.keep(extension, key, &value);
        if let Some(host) = self.running(extension) {
            return host
                .set(extension, key, value.clone(), keep)
                .map_err(|error| error.to_string());
        }
        let known = self.named(extension).await?;
        let Some(of) = known.extension else {
            return Err(known
                .problem
                .unwrap_or_else(|| format!("{extension} cannot be read")));
        };
        let mut given = of.settings;
        given.insert(key.into(), value.clone());
        of.manifest
            .settings(&given)
            .map_err(|error| error.to_string())?;
        keep()
    }

    async fn named(&self, extension: &str) -> Result<Known, String> {
        self.known()
            .await?
            .into_iter()
            .find(|known| known.id == extension)
            .ok_or_else(|| format!("this machine has no extension {extension}"))
    }

    /// Keeps whether `extension` runs, and has it run or end.
    pub(crate) async fn turn(&self, extension: &str, on: bool) -> Result<(), String> {
        let _changing = self.changing.lock().await;
        let known = self.named(extension).await?;
        if let (true, Some(problem)) = (on, known.problem) {
            return Err(problem);
        }
        let id = extension.to_string();
        self.asked(move |kept| kept.turn(&id, on)).await?;
        self.follow(extension).await
    }

    pub(crate) async fn inspect(&self, from: String) -> Result<Configured, String> {
        let known = self.asked(move |kept| kept.inspect(&from)).await?;
        Ok(shown(&known))
    }

    pub(crate) async fn install(&self, from: String) -> Result<(), String> {
        let _changing = self.changing.lock().await;
        let installed = self.asked(move |kept| kept.install(&from)).await?;
        self.follow(&installed.id).await
    }

    pub(crate) async fn uninstall(&self, extension: &str) -> Result<(), String> {
        let _changing = self.changing.lock().await;
        let id = extension.to_string();
        let uninstalled = self.asked(move |kept| kept.uninstall(&id)).await;
        // Forgotten, it ends even when what was cloned could not be deleted.
        self.follow(extension).await?;
        uninstalled
    }

    /// Has `extension` run as it is kept now, or end.
    async fn follow(&self, extension: &str) -> Result<(), String> {
        let known = self
            .known()
            .await?
            .into_iter()
            .find(|known| known.id == extension);
        for (runs, host) in [
            (Runs::Machine, Some(self.machine.as_ref())),
            (Runs::Window, self.window.get()),
        ] {
            let Some(host) = host else { continue };
            match known.as_ref().and_then(|known| known.on(runs)) {
                Some(on) => host.add(on.clone()).await,
                None => host.remove(extension).await,
            }
        }
        Ok(())
    }
}

/// How long an editor has to say what it runs while the extensions are
/// listed.
const OFFERED_WITHIN: std::time::Duration = std::time::Duration::from_secs(2);

/// `known` as a window is shown it.
fn shown(known: &Known) -> Configured {
    let without = Configured {
        id: known.id.clone(),
        enabled: known.enabled,
        builtin: known.from.is_none(),
        from: known.from.clone(),
        problem: known.problem.clone(),
        ..Configured::default()
    };
    let Some(Extension { manifest, settings }) = &known.extension else {
        return without;
    };
    Configured {
        name: manifest.name.clone(),
        about: manifest.about.clone(),
        version: Some(manifest.version.to_string()),
        runs: manifest.runs,
        permissions: manifest.permissions.iter().cloned().collect(),
        sections: sections(manifest),
        settings: settings_shown(manifest, settings),
        ..without
    }
}

fn sections(manifest: &Manifest) -> Vec<DeclaredSection> {
    manifest
        .contributes
        .details
        .iter()
        .filter(|declared| declared.subjects.contains(&SubjectKind::Worktree))
        .map(|declared| DeclaredSection {
            id: declared.id.clone(),
            title: declared.title.clone(),
        })
        .collect()
}

fn settings_shown(manifest: &Manifest, values: &Map<String, Value>) -> Vec<SettingShown> {
    manifest
        .contributes
        .settings
        .iter()
        .map(|setting| SettingShown {
            key: setting.key.clone(),
            title: setting.title.clone(),
            kind: match &setting.value {
                SettingValue::Boolean { .. } => SettingKind::Boolean,
                SettingValue::Number { .. } => SettingKind::Number,
                SettingValue::String { .. } => SettingKind::String,
                SettingValue::Choice { of, .. } => SettingKind::Choice { of: of.clone() },
            },
            value: values
                .get(&setting.key)
                .cloned()
                .unwrap_or_else(|| setting.value.default()),
        })
        .collect()
}
