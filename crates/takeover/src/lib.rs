//! Taking the name Adroit over on a machine: the folders of the Adroit this
//! one replaces are set aside, and those this one kept while it was being
//! built under a name of its own become its own.

use std::ffi::OsString;
use std::io;
use std::path::{Path, PathBuf};

const NAME: &str = "adroit";
/// The name this Adroit's folders had while it was built beside the old one.
const BUILT_AS: &str = "adroit-next";
/// The name the replaced Adroit's folders are kept under.
const ASIDE: &str = "adroit-cui";

/// What the replaced Adroit keeps in its state folder, and this one does not.
const OLD: [&str; 6] = [
    "adroit.sock",
    "felis",
    "host",
    "instances",
    "windows",
    "workspaces.json",
];
/// What this Adroit keeps there. The old one, started again, leaves its own
/// files beside them, and the folder is this one's all the same.
const OWN: [&str; 4] = ["device.key", "key", "server.lock", "sessions"];

/// The webview's folder is named by the app's identifier.
const APP: &str = "app.adroit.adroit";
const APP_BUILT_AS: &str = "app.adroit.next";
const APP_ASIDE: &str = "app.adroit.cui";

/// The folders programs keep theirs in.
#[derive(Clone, Debug)]
pub struct Places {
    pub config: PathBuf,
    pub state: PathBuf,
    pub data: PathBuf,
    /// Where the system's webview keeps what the desktop app's page stored.
    pub webview: PathBuf,
}

impl Places {
    /// Those of this user, or nothing without a home folder.
    pub fn find() -> Option<Self> {
        let var = |name| std::env::var_os(name);
        Self::of(
            var("HOME"),
            var("XDG_CONFIG_HOME"),
            var("XDG_STATE_HOME"),
            var("XDG_DATA_HOME"),
        )
    }

    fn of(
        home: Option<OsString>,
        config: Option<OsString>,
        state: Option<OsString>,
        data: Option<OsString>,
    ) -> Option<Self> {
        let home = PathBuf::from(home.filter(|home| !home.is_empty())?);
        let base = |given: Option<OsString>, otherwise: &str| {
            given
                .map(PathBuf::from)
                .filter(|path| path.is_absolute())
                .unwrap_or_else(|| home.join(otherwise))
        };
        let data = base(data, ".local/share");
        Some(Self {
            config: base(config, ".config"),
            state: base(state, ".local/state"),
            webview: if cfg!(target_os = "macos") {
                home.join("Library/WebKit")
            } else {
                data.clone()
            },
            data,
        })
    }

    /// The state folder last: it tells whose the folders are, so one cut off
    /// midway is taken up again.
    fn folders(&self) -> [&Path; 3] {
        [&self.config, &self.data, &self.state]
    }
}

/// Makes the folders named `adroit` in `places` this Adroit's, and does
/// nothing where they are. Nothing is deleted, and nothing written over.
pub fn take_over(places: &Places) -> Result<(), String> {
    if !old(&places.state.join(NAME)) && !places.folders().into_iter().any(built) {
        return Ok(());
    }
    std::fs::create_dir_all(&places.state)
        .map_err(|e| format!("{}: {e}", places.state.display()))?;
    // Programs started at once, as the app and the server are, take turns.
    let path = places.state.join(".adroit-takeover.lock");
    let failed = |e: io::Error| format!("{}: {e}", path.display());
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .write(true)
        .open(&path)
        .map_err(failed)?;
    lock.lock().map_err(failed)?;

    if old(&places.state.join(NAME)) {
        for place in places.folders() {
            if there(&place.join(NAME)) && there(&place.join(ASIDE)) {
                return Err(format!(
                    "the previous Adroit's {} cannot be kept as {}: that is there already",
                    place.join(NAME).display(),
                    place.join(ASIDE).display()
                ));
            }
        }
        for place in places.folders() {
            if there(&place.join(NAME)) {
                rename(place, NAME, ASIDE)?;
            }
        }
    }
    if there(&places.webview.join(APP_BUILT_AS)) {
        let (app, aside) = (places.webview.join(APP), places.webview.join(APP_ASIDE));
        if there(&app) && !there(&aside) {
            rename(&places.webview, APP, APP_ASIDE)?;
        }
        if !there(&app) {
            rename(&places.webview, APP_BUILT_AS, APP)?;
        }
    }
    for place in places.folders() {
        if built(place) && !there(&place.join(NAME)) {
            rename(place, BUILT_AS, NAME)?;
            // Sessions that run, and records of them, name files by the path
            // they had.
            std::os::unix::fs::symlink(NAME, place.join(BUILT_AS))
                .map_err(|e| format!("{}: {e}", place.join(BUILT_AS).display()))?;
        }
    }
    Ok(())
}

/// Whether the state folder `state` is the replaced Adroit's.
fn old(state: &Path) -> bool {
    let holds = |names: &[&str]| names.iter().any(|name| there(&state.join(name)));
    holds(&OLD) && !holds(&OWN)
}

/// Whether `place` holds a folder this Adroit kept under its earlier name;
/// the link left in its stead is none.
fn built(place: &Path) -> bool {
    std::fs::symlink_metadata(place.join(BUILT_AS)).is_ok_and(|found| found.is_dir())
}

fn there(path: &Path) -> bool {
    std::fs::symlink_metadata(path).is_ok()
}

fn rename(place: &Path, from: &str, to: &str) -> Result<(), String> {
    let (from, to) = (place.join(from), place.join(to));
    std::fs::rename(&from, &to)
        .map_err(|e| format!("cannot rename {} to {}: {e}", from.display(), to.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn places(home: &Path) -> Places {
        let places = Places::of(Some(home.into()), None, None, None).unwrap();
        for place in [&places.config, &places.state, &places.data, &places.webview] {
            std::fs::create_dir_all(place).unwrap();
        }
        places
    }

    fn write(path: PathBuf, text: &str) {
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(path, text).unwrap();
    }

    fn read(path: PathBuf) -> String {
        std::fs::read_to_string(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()))
    }

    fn old_adroit(places: &Places) {
        write(places.config.join("adroit/settings.toml"), "old");
        write(places.state.join("adroit/workspaces.json"), "old");
        write(places.data.join("adroit/scratch/note"), "old");
    }

    fn built_beside(places: &Places) {
        write(places.config.join("adroit-next/settings.toml"), "new");
        write(places.state.join("adroit-next/key"), "new");
        write(places.data.join("adroit-next/scratch/note"), "new");
    }

    #[test]
    fn the_old_adroit_s_folders_are_kept_aside() {
        let home = tempfile::tempdir().unwrap();
        let places = places(home.path());
        old_adroit(&places);

        take_over(&places).unwrap();

        assert_eq!(read(places.config.join("adroit-cui/settings.toml")), "old");
        assert_eq!(read(places.state.join("adroit-cui/workspaces.json")), "old");
        assert_eq!(read(places.data.join("adroit-cui/scratch/note")), "old");
        for place in places.folders() {
            assert!(!there(&place.join("adroit")), "{}", place.display());
        }
    }

    #[test]
    fn the_folders_built_beside_the_old_adroit_take_its_place() {
        let home = tempfile::tempdir().unwrap();
        let places = places(home.path());
        old_adroit(&places);
        built_beside(&places);

        take_over(&places).unwrap();

        assert_eq!(read(places.config.join("adroit/settings.toml")), "new");
        assert_eq!(read(places.state.join("adroit/key")), "new");
        assert_eq!(read(places.data.join("adroit/scratch/note")), "new");
        assert_eq!(read(places.config.join("adroit-cui/settings.toml")), "old");
    }

    #[test]
    fn a_path_under_the_earlier_name_still_reaches_its_file() {
        let home = tempfile::tempdir().unwrap();
        let places = places(home.path());
        built_beside(&places);

        take_over(&places).unwrap();
        write(places.state.join("adroit-next/sessions/one.jsonl"), "turn");

        assert_eq!(read(places.state.join("adroit/sessions/one.jsonl")), "turn");
    }

    #[test]
    fn a_folder_taken_over_stays_as_it_is_even_once_the_old_adroit_ran_in_it() {
        let home = tempfile::tempdir().unwrap();
        let places = places(home.path());
        old_adroit(&places);
        built_beside(&places);
        take_over(&places).unwrap();
        write(places.state.join("adroit/felis/daemon.sock"), "");

        take_over(&places).unwrap();

        assert_eq!(read(places.state.join("adroit/key")), "new");
        assert_eq!(read(places.config.join("adroit/settings.toml")), "new");
    }

    #[test]
    fn settings_written_before_the_first_start_are_this_adroit_s() {
        let home = tempfile::tempdir().unwrap();
        let places = places(home.path());
        write(places.config.join("adroit/settings.toml"), "mine");

        take_over(&places).unwrap();

        assert_eq!(read(places.config.join("adroit/settings.toml")), "mine");
    }

    #[test]
    fn nothing_is_moved_when_a_folder_kept_aside_would_be_written_over() {
        let home = tempfile::tempdir().unwrap();
        let places = places(home.path());
        old_adroit(&places);
        built_beside(&places);
        write(places.data.join("adroit-cui/mine"), "mine");

        let refused = take_over(&places).unwrap_err();

        assert!(refused.contains("adroit-cui"), "{refused}");
        assert_eq!(read(places.config.join("adroit/settings.toml")), "old");
        assert_eq!(read(places.state.join("adroit-next/key")), "new");
        assert_eq!(read(places.data.join("adroit-cui/mine")), "mine");
    }

    #[test]
    fn one_cut_off_midway_is_taken_up_again() {
        let home = tempfile::tempdir().unwrap();
        let places = places(home.path());
        old_adroit(&places);
        built_beside(&places);
        rename(&places.config, NAME, ASIDE).unwrap();

        take_over(&places).unwrap();

        assert_eq!(read(places.config.join("adroit-cui/settings.toml")), "old");
        assert_eq!(read(places.config.join("adroit/settings.toml")), "new");
        assert_eq!(read(places.state.join("adroit/key")), "new");
    }

    #[test]
    fn what_the_desktop_app_s_page_stored_goes_with_it() {
        let home = tempfile::tempdir().unwrap();
        let places = places(home.path());
        built_beside(&places);
        write(places.webview.join("app.adroit.adroit/store"), "old");
        write(places.webview.join("app.adroit.next/store"), "new");

        take_over(&places).unwrap();

        assert_eq!(read(places.webview.join("app.adroit.adroit/store")), "new");
        assert_eq!(read(places.webview.join("app.adroit.cui/store")), "old");
    }

    #[test]
    fn a_base_folder_counts_only_when_it_is_named_whole() {
        let found = Places::of(
            Some("/home/me".into()),
            Some("/x/config".into()),
            Some("relative".into()),
            None,
        )
        .unwrap();

        assert_eq!(found.config, Path::new("/x/config"));
        assert_eq!(found.state, Path::new("/home/me/.local/state"));
        assert_eq!(found.data, Path::new("/home/me/.local/share"));
        assert!(Places::of(None, None, None, None).is_none());
    }
}
