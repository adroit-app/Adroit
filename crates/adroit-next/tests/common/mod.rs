//! What the command-line tests share.

use std::path::{Path, PathBuf};
use std::process::Command;

/// A state folder in `dir` holding, already, the copy of this program the
/// session hosts and the terminal host run from. The copy is linked from one
/// made once for every test: the system checks a program the first time it
/// runs from a new file, which for this one takes seconds, one file after
/// another, and tests starting servers at once would wait on each other past
/// the time a host has to start.
pub fn seeded(dir: &Path) -> PathBuf {
    static SHARED: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();
    let shared = SHARED.get_or_init(|| {
        let hosts = tempfile::tempdir().unwrap().keep();
        let copy =
            adroit_sessions::hosts::install(Path::new(env!("CARGO_BIN_EXE_adroit-next")), &hosts)
                .unwrap();
        Command::new(&copy).arg("--version").output().unwrap();
        copy
    });
    let state = dir.join("state");
    let version = shared.parent().unwrap().file_name().unwrap();
    let folder = state.join("hosts").join(version);
    std::fs::create_dir_all(&folder).unwrap();
    std::fs::hard_link(shared, folder.join(shared.file_name().unwrap())).unwrap();
    state
}
