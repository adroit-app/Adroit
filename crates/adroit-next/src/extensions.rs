//! The extensions a machine has: Adroit's own, built into this program and
//! on unless the settings turn one off, and those the settings name.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Arc;
use std::time::{Duration, Instant};

use adroit_extension::{Entry, Manifest, Runs};
use adroit_extension_host::Extension;
use adroit_server::extensions::{KeepExtensions, Known};
use adroit_server::settings::KeepSettings;
use serde_json::{Map, Value};

use crate::kept_settings::SettingsFile;

/// Adroit's own extensions: each id, its manifest, and the subcommand of
/// `extension` that runs it.
pub const BUNDLED: &[(&str, &str, &str)] = &[
    ("adroit.resources", adroit_resources::MANIFEST, "resources"),
    ("adroit.git", adroit_vcs_provider::GIT_MANIFEST, "git"),
    ("adroit.jj", adroit_vcs_provider::JJ_MANIFEST, "jj"),
    ("adroit.github", adroit_github::MANIFEST, "github"),
    (
        "adroit.usage-limits",
        adroit_usage_limits::MANIFEST,
        "usage-limits",
    ),
    ("adroit.neovim", adroit_editors::NEOVIM_MANIFEST, "neovim"),
    ("adroit.helix", adroit_editors::HELIX_MANIFEST, "helix"),
    ("adroit.emacs", adroit_editors::EMACS_MANIFEST, "emacs"),
    (
        "adroit.other-editor",
        adroit_editors::OTHER_MANIFEST,
        "other-editor",
    ),
];

/// The extensions to run beside the work, from `tables`, the `extensions`
/// tables of the settings file in `folder`; Adroit's own run from `program`.
/// One whose manifest cannot be used is left out, as what it names may have
/// been taken away; a setting it does not take is the user's to put right.
pub fn turned_on(
    tables: &BTreeMap<String, toml::Table>,
    folder: &Path,
    program: &Path,
) -> Result<Vec<Extension>, String> {
    let mut on = Vec::new();
    for read in read(tables, folder, program) {
        if let (true, Some(problem)) = (read.unset, &read.known.problem) {
            return Err(problem.clone());
        }
        if let Some(problem) = read.known.problem.as_ref().filter(|_| read.known.enabled) {
            eprintln!("adroit-next: {problem}");
        }
        on.extend(read.known.on(Runs::Machine).cloned());
    }
    Ok(on)
}

/// An extension as its table has it.
struct Read {
    known: Known,
    /// Whether its problem is in the settings given to it.
    unset: bool,
}

/// Every extension there is: Adroit's own, then those `tables` name.
fn read(tables: &BTreeMap<String, toml::Table>, folder: &Path, program: &Path) -> Vec<Read> {
    let own = BUNDLED.iter().map(|(id, manifest, subcommand)| {
        let manifest = Manifest::parse(manifest, true)
            .map(|mut manifest| {
                manifest.entry = Entry {
                    command: vec![
                        program.display().to_string(),
                        "extension".into(),
                        (*subcommand).into(),
                    ],
                    on: BTreeMap::new(),
                };
                manifest
            })
            .map_err(|error| error.to_string());
        with_table(
            id,
            tables.get(*id).cloned().unwrap_or_default(),
            None,
            |_| manifest,
        )
    });
    let others = tables
        .iter()
        .filter(|(id, _)| !BUNDLED.iter().any(|(own, ..)| own == id))
        .map(|(id, table)| {
            let mut table = table.clone();
            let path = match table.remove("manifest") {
                Some(toml::Value::String(path)) => Some(folder.join(path)),
                _ => None,
            };
            let from = match table.remove("from") {
                Some(toml::Value::String(from)) => from,
                _ => path
                    .as_deref()
                    .and_then(Path::parent)
                    .map(|folder| folder.display().to_string())
                    .unwrap_or_default(),
            };
            with_table(id, table, Some(from), |id| {
                let path = path
                    .ok_or("it is no extension of Adroit's own, and its manifest is not named")?;
                let manifest = manifest_at(&path)?;
                if manifest.id != id {
                    return Err(format!(
                        "{} is the manifest of {}",
                        path.display(),
                        manifest.id
                    ));
                }
                Ok(manifest)
            })
        });
    own.chain(others).collect()
}

/// The extension `id`, with the settings its `table` gives it.
fn with_table(
    id: &str,
    mut table: toml::Table,
    from: Option<String>,
    manifest: impl FnOnce(&str) -> Result<Manifest, String>,
) -> Read {
    let on = enabled(&mut table);
    let mut read = Read {
        known: Known {
            id: id.into(),
            extension: None,
            enabled: *on.as_ref().unwrap_or(&true),
            from,
            problem: None,
        },
        unset: false,
    };
    let manifest = match manifest(id) {
        Ok(manifest) => manifest,
        Err(problem) => {
            read.known.problem = Some(format!("extensions.{id}: {problem}"));
            return read;
        }
    };
    let given = on.map(|_| ()).and_then(|()| given(&manifest, &table));
    let settings = match given {
        Ok(settings) => settings,
        Err(problem) => {
            read.unset = read.known.enabled;
            read.known.problem = Some(format!("extensions.{id}: {problem}"));
            manifest.settings(&Map::new()).unwrap_or_default()
        }
    };
    read.known.extension = Some(Extension { manifest, settings });
    read
}

/// The manifest at `path`, the programs it names by relative paths taken from
/// beside it.
fn manifest_at(path: &Path) -> Result<Manifest, String> {
    let text =
        std::fs::read_to_string(path).map_err(|error| format!("{}: {error}", path.display()))?;
    let mut manifest =
        Manifest::parse(&text, false).map_err(|error| format!("{}: {error}", path.display()))?;
    let beside = path.parent().unwrap_or(Path::new("/"));
    resolve(&mut manifest.entry.command, beside);
    for on in manifest.entry.on.values_mut() {
        resolve(&mut on.command, beside);
    }
    Ok(manifest)
}

/// Whether the extension is on, taking `enabled` out of its table.
fn enabled(table: &mut toml::Table) -> Result<bool, String> {
    match table.remove("enabled") {
        None => Ok(true),
        Some(toml::Value::Boolean(enabled)) => Ok(enabled),
        Some(_) => Err("enabled is true or false".into()),
    }
}

/// The settings `table` gives, as `manifest` takes them.
fn given(manifest: &Manifest, table: &toml::Table) -> Result<Map<String, Value>, String> {
    match serde_json::to_value(table) {
        Ok(Value::Object(given)) => manifest.settings(&given).map_err(|error| error.to_string()),
        _ => Err("the settings do not read".into()),
    }
}

/// Takes a program named by a relative path, such as `bin/load`, from the
/// manifest's folder; a bare name is looked up on `PATH` as it is.
fn resolve(command: &mut [String], beside: &Path) {
    if let Some(program) = command.first_mut()
        && program.contains('/')
        && Path::new(program).is_relative()
    {
        *program = beside.join(&*program).display().to_string();
    }
}

/// Keeps the extensions in the settings file, and those installed from a
/// repository in a folder of the server's own.
pub struct Installed {
    pub file: Arc<SettingsFile>,
    /// The folder of the settings file.
    pub folder: PathBuf,
    /// What runs Adroit's own.
    pub program: PathBuf,
    /// Where repositories are cloned to, each in a folder named by its id.
    pub dir: PathBuf,
}

const MANIFEST: &str = "extension.toml";
/// How long a repository has to be cloned.
const CLONED_WITHIN: Duration = Duration::from_secs(120);

/// Where an extension is, found from what the user typed.
enum Place {
    Folder(PathBuf),
    /// A repository, cloned into a folder that goes when this does.
    Cloned(tempfile::TempDir),
}

impl Place {
    fn folder(&self) -> &Path {
        match self {
            Place::Folder(folder) => folder,
            Place::Cloned(folder) => folder.path(),
        }
    }
}

impl Installed {
    fn find(&self, from: &str) -> Result<Place, String> {
        if let Some(folder) = folder_named(from, std::env::home_dir().as_deref()) {
            return if folder.join(MANIFEST).is_file() {
                Ok(Place::Folder(folder))
            } else {
                Err(format!("{} holds no {MANIFEST}", folder.display()))
            };
        }
        if !is_address(from) {
            return Err(format!(
                "{from} is neither a repository's address nor an absolute folder"
            ));
        }
        std::fs::create_dir_all(&self.dir)
            .map_err(|error| format!("cannot make {}: {error}", self.dir.display()))?;
        let cloned = tempfile::Builder::new()
            .prefix(".new-")
            .tempdir_in(&self.dir)
            .map_err(|error| format!("cannot write in {}: {error}", self.dir.display()))?;
        clone(from, cloned.path())?;
        if cloned.path().join(MANIFEST).is_file() {
            Ok(Place::Cloned(cloned))
        } else {
            Err(format!("{from} holds no {MANIFEST}"))
        }
    }

    /// The extension in `place`, with the settings kept for one by its id.
    fn at(&self, place: &Place, from: &str) -> Result<(Known, toml::Table), String> {
        let manifest = manifest_at(&place.folder().join(MANIFEST))?;
        let id = manifest.id.clone();
        let mut table = self
            .file
            .load()?
            .extensions
            .get(&id)
            .cloned()
            .unwrap_or_default();
        for own in ["enabled", "manifest", "from"] {
            table.remove(own);
        }
        let settings = given(&manifest, &table)?;
        let known = Known {
            id,
            extension: Some(Extension { manifest, settings }),
            enabled: true,
            from: Some(from.into()),
            problem: None,
        };
        Ok((known, table))
    }
}

impl KeepExtensions for Installed {
    fn known(&self) -> Result<Vec<Known>, String> {
        let tables = self.file.load()?.extensions;
        Ok(read(&tables, &self.folder, &self.program)
            .into_iter()
            .map(|read| read.known)
            .collect())
    }

    fn turn(&self, extension: &str, on: bool) -> Result<(), String> {
        self.file.keep(extension, "enabled", &Value::Bool(on))
    }

    fn inspect(&self, from: &str) -> Result<Known, String> {
        let from = from.trim();
        let place = self.find(from)?;
        self.at(&place, from).map(|(known, _)| known)
    }

    fn install(&self, from: &str) -> Result<Known, String> {
        let from = from.trim();
        let place = self.find(from)?;
        let (known, mut table) = self.at(&place, from)?;
        if matches!(place, Place::Cloned(_)) {
            table.insert("from".into(), from.into());
        }
        let mut keep = |folder: &Path| {
            let manifest = folder.join(MANIFEST).display().to_string();
            table.insert("manifest".into(), manifest.into());
            self.file.keep_extension(&known.id, &table)
        };
        match place {
            Place::Folder(folder) => keep(&folder)?,
            Place::Cloned(cloned) => {
                let folder = self.dir.join(&known.id);
                let replaced = replace(cloned, &folder)
                    .map_err(|error| format!("cannot write {}: {error}", folder.display()))?;
                if let Err(reason) = keep(&folder) {
                    replaced.undo();
                    return Err(reason);
                }
                replaced.done();
            }
        }
        Ok(known)
    }

    fn uninstall(&self, extension: &str) -> Result<(), String> {
        if BUNDLED.iter().any(|(own, ..)| *own == extension) {
            return Err(format!(
                "{extension} comes with Adroit; it can be turned off, not uninstalled"
            ));
        }
        if !self.file.load()?.extensions.contains_key(extension) {
            return Err(format!("this machine has no extension {extension}"));
        }
        self.file.forget_extension(extension)?;
        let folder = self.dir.join(extension);
        match std::fs::remove_dir_all(&folder) {
            Err(error) if error.kind() != std::io::ErrorKind::NotFound => Err(format!(
                "it is uninstalled, but {} could not be deleted: {error}",
                folder.display()
            )),
            _ => Ok(()),
        }
    }
}

/// The folder `typed` names, when it names one: `~` is `home`.
fn folder_named(typed: &str, home: Option<&Path>) -> Option<PathBuf> {
    match typed.strip_prefix('~') {
        Some(rest) if rest.is_empty() || rest.starts_with('/') => {
            Some(home?.join(rest.trim_start_matches('/')))
        }
        _ => Some(PathBuf::from(typed)).filter(|path| path.is_absolute()),
    }
}

/// Whether `typed` is an address `git` clones from: a URL, or `host:path`.
fn is_address(typed: &str) -> bool {
    !typed.starts_with('-')
        && !typed.contains(char::is_whitespace)
        && !typed.contains("::")
        && typed
            .split_once(':')
            .is_some_and(|(host, path)| !host.is_empty() && !path.is_empty())
}

/// Clones `from` into `folder`, asking the user nothing: no one is there to
/// answer.
fn clone(from: &str, folder: &Path) -> Result<(), String> {
    let failed = |error: std::io::Error| format!("git could not be run: {error}");
    let said = tempfile::tempfile().map_err(failed)?;
    let mut git = Command::new("git")
        .args(["clone", "--quiet", "--depth", "1", "--", from])
        .arg(folder)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_SSH_COMMAND", "ssh -o BatchMode=yes")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(said.try_clone().map_err(failed)?)
        .spawn()
        .map_err(failed)?;
    let deadline = Instant::now() + CLONED_WITHIN;
    let status = loop {
        if let Some(status) = git.try_wait().map_err(failed)? {
            break status;
        }
        if Instant::now() > deadline {
            let _ = git.kill();
            let _ = git.wait();
            return Err(format!("{from} was not cloned in time"));
        }
        std::thread::sleep(Duration::from_millis(50));
    };
    if status.success() {
        return Ok(());
    }
    let reason = {
        use std::io::{Read, Seek};
        let mut said = said;
        let mut text = String::new();
        let _ = said.rewind();
        let _ = said.read_to_string(&mut text);
        text.trim().to_string()
    };
    Err(format!("{from} could not be cloned: {reason}"))
}

/// A folder put in place of another, which is kept until it is settled.
struct Replaced {
    folder: PathBuf,
    old: Option<PathBuf>,
}

impl Replaced {
    fn done(self) {
        if let Some(old) = self.old {
            let _ = std::fs::remove_dir_all(old);
        }
    }

    fn undo(self) {
        let _ = std::fs::remove_dir_all(&self.folder);
        if let Some(old) = self.old {
            let _ = std::fs::rename(old, &self.folder);
        }
    }
}

/// Puts `new` at `folder`, keeping what was there until it is settled.
fn replace(new: tempfile::TempDir, folder: &Path) -> std::io::Result<Replaced> {
    let old = new.path().with_extension("old");
    let replaced = match std::fs::rename(folder, &old) {
        Ok(()) => true,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => return Err(error),
    };
    if let Err(error) = std::fs::rename(new.path(), folder) {
        if replaced {
            let _ = std::fs::rename(&old, folder);
        }
        return Err(error);
    }
    // Renamed away, there is nothing left for it to delete.
    let _ = new.keep();
    Ok(Replaced {
        folder: folder.into(),
        old: replaced.then_some(old),
    })
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn tables(text: &str) -> BTreeMap<String, toml::Table> {
        toml::from_str(text).unwrap()
    }

    const LOAD: &str = r#"
id = "me.load"
version = "1.0.0"
runs = "machine"

[engines]
adroit = "^0.1"

[entry]
command = ["bin/load", "--serve"]

[[contributes.settings]]
key = "every"
title = "Every"
type = "number"
default = 5
"#;

    #[test]
    fn adroit_s_own_run_from_this_program_unless_turned_off() {
        let on = turned_on(
            &BTreeMap::new(),
            Path::new("/c"),
            Path::new("/p/adroit-next"),
        )
        .unwrap();

        assert_eq!(on[0].manifest.id, "adroit.resources");
        assert_eq!(
            on[0].manifest.entry.command,
            ["/p/adroit-next", "extension", "resources"]
        );
        assert_eq!(
            on[0].settings,
            json!({"every": 5.0}).as_object().unwrap().clone()
        );

        let off = tables("[\"adroit.resources\"]\nenabled = false\n");
        let before = on.len();
        let on = turned_on(&off, Path::new("/c"), Path::new("/p")).unwrap();
        assert_eq!(on.len(), before - 1);
        assert!(on.iter().all(|one| one.manifest.id != "adroit.resources"));
    }

    #[test]
    fn the_settings_of_one_are_handed_to_it() {
        let given = tables("[\"adroit.resources\"]\nevery = 30\n");

        let on = turned_on(&given, Path::new("/c"), Path::new("/p")).unwrap();

        assert_eq!(on[0].settings["every"], json!(30));
    }

    #[test]
    fn a_setting_it_does_not_declare_or_of_the_wrong_type_is_refused() {
        for text in [
            "[\"adroit.resources\"]\ncolour = \"red\"\n",
            "[\"adroit.resources\"]\nevery = \"often\"\n",
            "[\"adroit.resources\"]\nenabled = \"yes\"\n",
        ] {
            let refused = turned_on(&tables(text), Path::new("/c"), Path::new("/p"));
            assert!(refused.is_err(), "{text}");
        }
    }

    #[test]
    fn another_runs_from_its_manifest_its_program_beside_it() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("load")).unwrap();
        std::fs::write(dir.path().join("load/extension.toml"), LOAD).unwrap();
        let given = tables("[\"me.load\"]\nmanifest = \"load/extension.toml\"\nevery = 2\n");

        let on = turned_on(&given, dir.path(), Path::new("/p")).unwrap();
        let on: Vec<_> = on
            .into_iter()
            .filter(|one| one.manifest.id == "me.load")
            .collect();

        assert_eq!(on.len(), 1);
        assert_eq!(
            on[0].manifest.entry.command,
            [
                dir.path().join("load/bin/load").display().to_string(),
                "--serve".into()
            ]
        );
        assert_eq!(on[0].settings["every"], json!(2));
    }

    #[test]
    fn the_desktop_app_s_are_known_and_not_run_beside_the_work() {
        let on = turned_on(&BTreeMap::new(), Path::new("/c"), Path::new("/p")).unwrap();
        let known = read(&BTreeMap::new(), Path::new("/c"), Path::new("/p"));

        let helix = known.iter().find(|one| one.known.id == "adroit.helix");
        assert!(helix.unwrap().known.on(Runs::Window).is_some());
        assert!(on.iter().all(|one| one.manifest.id != "adroit.helix"));
        assert!(on.iter().any(|one| one.manifest.id == "adroit.git"));
    }

    #[test]
    fn one_whose_manifest_cannot_be_used_is_known_with_why_and_keeps_no_other_from_running() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("extension.toml"), LOAD).unwrap();

        for (table, why) in [
            ("[\"me.load\"]\nevery = 2\n", "manifest is not named"),
            (
                "[\"me.other\"]\nmanifest = \"extension.toml\"\n",
                "is the manifest of me.load",
            ),
            (
                "[\"me.load\"]\nmanifest = \"gone/extension.toml\"\n",
                "gone",
            ),
        ] {
            let tables = tables(table);
            let on = turned_on(&tables, dir.path(), Path::new("/p")).unwrap();
            let known = read(&tables, dir.path(), Path::new("/p"));
            let problem = known.last().unwrap().known.problem.clone().unwrap();

            assert!(on.iter().any(|one| one.manifest.id == "adroit.git"));
            assert!(on.iter().all(|one| !one.manifest.id.starts_with("me.")));
            assert!(problem.contains(why), "{problem}");
        }
    }

    fn installed(dir: &Path) -> Installed {
        Installed {
            file: Arc::new(SettingsFile::new(dir.join("settings.toml"))),
            folder: dir.into(),
            program: "/p/adroit-next".into(),
            dir: dir.join("state/extensions"),
        }
    }

    fn named(store: &Installed, id: &str) -> Option<Known> {
        let known = store.known().unwrap();
        known.into_iter().find(|one| one.id == id)
    }

    #[test]
    fn one_installed_from_a_folder_stays_there_and_is_left_when_uninstalled() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("load");
        std::fs::create_dir(&folder).unwrap();
        std::fs::write(folder.join(MANIFEST), LOAD).unwrap();
        let store = installed(dir.path());
        let from = folder.display().to_string();

        assert_eq!(store.inspect(&from).unwrap().id, "me.load");
        assert!(named(&store, "me.load").is_none());

        store.install(&from).unwrap();
        let known = named(&store, "me.load").unwrap();
        assert!(known.on(Runs::Machine).is_some(), "{known:?}");
        assert_eq!(known.from, Some(from));

        store.uninstall("me.load").unwrap();
        assert!(named(&store, "me.load").is_none());
        assert!(folder.join(MANIFEST).is_file());
    }

    fn git(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@t"])
            .args(["-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(dir)
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    #[test]
    fn one_installed_again_from_its_repository_is_replaced_and_keeps_its_settings() {
        let dir = tempfile::tempdir().unwrap();
        let repository = dir.path().join("repository");
        std::fs::create_dir(&repository).unwrap();
        git(&repository, &["init", "-q"]);
        let commit = |version: &str| {
            let manifest = LOAD.replace("1.0.0", version);
            std::fs::write(repository.join(MANIFEST), manifest).unwrap();
            git(&repository, &["add", "."]);
            git(&repository, &["commit", "-qm", version]);
        };
        let version = |known: &Known| {
            let extension = known.extension.as_ref().unwrap();
            extension.manifest.version.to_string()
        };
        let store = installed(dir.path());
        let from = format!("file://{}", repository.display());

        commit("1.0.0");
        store.install(&from).unwrap();
        store.file.keep("me.load", "every", &json!(9)).unwrap();
        store.turn("me.load", false).unwrap();
        assert!(!named(&store, "me.load").unwrap().enabled);
        commit("1.1.0");
        store.install(&from).unwrap();

        let known = named(&store, "me.load").unwrap();
        assert_eq!(version(&known), "1.1.0");
        assert_eq!(known.from.as_deref(), Some(from.as_str()));
        assert!(known.enabled);
        assert_eq!(known.extension.unwrap().settings["every"], json!(9));
        let kept = || std::fs::read_dir(&store.dir).unwrap().count();
        assert_eq!(kept(), 1);

        // The settings file is written beside itself first, where a folder is now.
        let blocked = dir.path().join("settings.toml.new");
        std::fs::create_dir(&blocked).unwrap();
        commit("1.2.0");
        assert!(store.install(&from).is_err());
        assert_eq!(version(&named(&store, "me.load").unwrap()), "1.1.0");
        assert_eq!(kept(), 1);
        std::fs::remove_dir(&blocked).unwrap();

        store.uninstall("me.load").unwrap();
        assert_eq!(kept(), 0);
    }

    #[test]
    fn what_holds_no_extension_is_refused_with_why_and_leaves_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let store = installed(dir.path());
        let empty = dir.path().display().to_string();

        for (from, why) in [
            (empty.as_str(), "holds no extension.toml"),
            ("me/load", "neither"),
            ("--upload-pack=x:y", "neither"),
            ("ext::sh -c x", "neither"),
            ("file:///nowhere/at/all", "could not be cloned"),
        ] {
            let refused = store.install(from).unwrap_err();
            assert!(refused.contains(why), "{refused}");
        }

        assert!(!dir.path().join("settings.toml").exists());
        let left = std::fs::read_dir(&store.dir).unwrap().count();
        assert_eq!(left, 0);
    }

    #[test]
    fn one_that_comes_with_adroit_is_turned_off_and_never_uninstalled() {
        let dir = tempfile::tempdir().unwrap();
        let store = installed(dir.path());

        let refused = store.uninstall("adroit.git").unwrap_err();
        store.turn("adroit.git", false).unwrap();

        assert!(refused.contains("comes with Adroit"), "{refused}");
        let git = named(&store, "adroit.git").unwrap();
        assert!(!git.enabled && git.from.is_none() && git.on(Runs::Machine).is_none());
    }

    #[test]
    fn a_folder_is_named_absolutely_or_from_home() {
        let home = Some(Path::new("/h"));

        assert_eq!(folder_named("~/load", home), Some("/h/load".into()));
        assert_eq!(folder_named("/load", home), Some("/load".into()));
        assert_eq!(folder_named("~else/load", home), None);
        assert_eq!(folder_named("git@example.com:me/load", home), None);
    }
}
