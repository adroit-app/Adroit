//! The folders sessions worked in, kept beyond the sessions themselves: a
//! project is still where the user works once its last session is forgotten.

use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

use adroit_protocol::sessions::WorkedFolder;

/// The most folders kept, the latest started in first.
const MOST: usize = 100;
const KEPT: &str = ".folders.json";

/// Every folder kept, those gone from the disk too.
fn read(dir: &Path) -> io::Result<Vec<WorkedFolder>> {
    match std::fs::read(dir.join(KEPT)) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(io::Error::other),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error),
    }
}

/// Changes what is kept, one change at a time.
fn change(dir: &Path, change: impl FnOnce(&mut Vec<WorkedFolder>)) -> io::Result<()> {
    let lock = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(dir.join(".folders.lock"))?;
    lock.lock()?;
    let kept = read(dir)?;
    let mut next = kept.clone();
    change(&mut next);
    next.sort_by(|a, b| (b.started, &a.path).cmp(&(a.started, &b.path)));
    next.truncate(MOST);
    if next == kept {
        return Ok(());
    }
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut file, &next)?;
    file.as_file().sync_all()?;
    file.persist(dir.join(KEPT)).map_err(|error| error.error)?;
    Ok(())
}

/// Keeps the folder a session of `agent`, started at `started`, worked in as
/// `cwd`. Its workspace is in the tree again when it had been taken out and
/// the session `starts`; one forgotten leaves it where the user put it.
pub(crate) fn remember(
    dir: &Path,
    cwd: &str,
    agent: &str,
    started: u64,
    starts: bool,
) -> io::Result<()> {
    let place = crate::workspace::place(Path::new(cwd));
    let workspace = place.workspace.display().to_string();
    let path = if place.worktree == place.workspace {
        cwd.to_string()
    } else {
        workspace.clone()
    };
    change(dir, |folders| {
        let hidden = !starts
            && folders
                .iter()
                .any(|folder| folder.workspace == workspace && folder.hidden);
        for folder in folders.iter_mut() {
            if folder.workspace == workspace {
                folder.hidden = hidden;
            }
        }
        match folders.iter_mut().find(|folder| folder.path == path) {
            Some(folder) if folder.started > started => {}
            Some(folder) => {
                folder.workspace = workspace;
                folder.agent = agent.into();
                folder.started = started;
            }
            None => folders.push(WorkedFolder {
                path,
                workspace,
                agent: agent.into(),
                started,
                hidden,
            }),
        }
    })
}

/// Puts the workspace `cwd` belongs to in the tree, as a folder to start in
/// too, and gives its path.
pub(crate) fn add(dir: &Path, cwd: &Path, now: u64) -> io::Result<String> {
    let workspace = crate::workspace::place(cwd).workspace.display().to_string();
    change(dir, |folders| {
        let mut kept = false;
        for folder in folders.iter_mut() {
            if folder.workspace == workspace {
                folder.hidden = false;
                kept = true;
            }
        }
        if !kept {
            folders.push(WorkedFolder {
                path: workspace.clone(),
                workspace: workspace.clone(),
                agent: String::new(),
                started: now,
                hidden: false,
            });
        }
    })?;
    Ok(workspace)
}

/// Takes the workspace `workspace` out of the tree, and keeps it out while
/// the sessions there, those started before folders were kept too, are
/// forgotten.
pub(crate) fn hide(dir: &Path, workspace: &str, now: u64) -> io::Result<()> {
    change(dir, |folders| {
        let mut kept = false;
        for folder in folders.iter_mut() {
            if folder.workspace == workspace {
                folder.hidden = true;
                kept = true;
            }
        }
        if !kept {
            folders.push(WorkedFolder {
                path: workspace.into(),
                workspace: workspace.into(),
                agent: String::new(),
                started: now,
                hidden: true,
            });
        }
    })
}

/// The folders to offer. One that is gone stands for its workspace while that
/// is there, and stays kept, as a disk that is not mounted now may be again.
pub(crate) fn list(dir: &Path) -> io::Result<Vec<WorkedFolder>> {
    let mut offered: Vec<WorkedFolder> = Vec::new();
    for mut folder in read(dir)? {
        if !Path::new(&folder.path).is_dir() {
            folder.path = folder.workspace.clone();
        }
        if Path::new(&folder.path).is_dir() && offered.iter().all(|one| one.path != folder.path) {
            offered.push(folder);
        }
    }
    Ok(offered)
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Machine {
        _root: tempfile::TempDir,
        kept: std::path::PathBuf,
        repo: std::path::PathBuf,
    }

    fn machine() -> Machine {
        let root = tempfile::tempdir().unwrap();
        let (kept, repo) = (root.path().join("kept"), root.path().join("app"));
        std::fs::create_dir_all(&kept).unwrap();
        std::fs::create_dir_all(repo.join(".git/worktrees/fix")).unwrap();
        std::fs::create_dir_all(repo.join("api")).unwrap();
        Machine {
            _root: root,
            kept,
            repo,
        }
    }

    impl Machine {
        fn at(&self, path: &str) -> String {
            self.repo.join(path).display().to_string()
        }

        fn repo(&self) -> String {
            self.repo.display().to_string()
        }

        fn paths(&self) -> Vec<String> {
            let listed = list(&self.kept).unwrap();
            listed.into_iter().map(|folder| folder.path).collect()
        }
    }

    #[test]
    fn each_folder_is_kept_once_the_latest_started_in_first() {
        let machine = machine();
        remember(&machine.kept, &machine.repo(), "claude", 1, true).unwrap();
        remember(&machine.kept, &machine.at("api"), "claude", 2, true).unwrap();
        remember(&machine.kept, &machine.repo(), "codex", 3, true).unwrap();

        assert_eq!(machine.paths(), [machine.repo(), machine.at("api")]);
        let listed = list(&machine.kept).unwrap();
        assert_eq!((listed[0].agent.as_str(), listed[0].started), ("codex", 3));
        assert_eq!(listed[1].workspace, machine.repo());
    }

    #[test]
    fn an_older_session_does_not_take_a_folder_back_in_time() {
        let machine = machine();
        remember(&machine.kept, &machine.repo(), "codex", 3, true).unwrap();
        remember(&machine.kept, &machine.repo(), "claude", 1, true).unwrap();

        let listed = list(&machine.kept).unwrap();
        assert_eq!((listed[0].agent.as_str(), listed[0].started), ("codex", 3));
    }

    #[test]
    fn a_worktree_keeps_its_project() {
        let machine = machine();
        let outside = machine.repo.parent().unwrap().join("fix");
        std::fs::create_dir(&outside).unwrap();
        std::fs::write(
            outside.join(".git"),
            format!("gitdir: {}\n", machine.at(".git/worktrees/fix")),
        )
        .unwrap();

        remember(&machine.kept, outside.to_str().unwrap(), "claude", 1, true).unwrap();

        assert_eq!(machine.paths(), [machine.repo()]);
    }

    #[test]
    fn a_workspace_taken_out_of_the_tree_is_kept_and_returns_with_the_next_session() {
        let machine = machine();
        remember(&machine.kept, &machine.repo(), "claude", 1, true).unwrap();
        remember(&machine.kept, &machine.at("api"), "claude", 2, true).unwrap();
        let hidden = || {
            let listed = list(&machine.kept).unwrap();
            listed
                .iter()
                .map(|folder| folder.hidden)
                .collect::<Vec<_>>()
        };

        hide(&machine.kept, &machine.repo(), 0).unwrap();
        assert_eq!(hidden(), [true, true]);

        remember(&machine.kept, &machine.repo(), "claude", 3, true).unwrap();
        assert_eq!(hidden(), [false, false]);
    }

    #[test]
    fn a_workspace_taken_out_of_the_tree_stays_out_as_its_sessions_are_forgotten() {
        let machine = machine();
        remember(&machine.kept, &machine.repo(), "claude", 1, true).unwrap();
        hide(&machine.kept, &machine.repo(), 0).unwrap();

        remember(&machine.kept, &machine.repo(), "claude", 1, false).unwrap();
        remember(&machine.kept, &machine.at("api"), "claude", 2, false).unwrap();

        let listed = list(&machine.kept).unwrap();
        assert!(listed.iter().all(|folder| folder.hidden), "{listed:?}");
    }

    #[test]
    fn a_workspace_no_folder_was_kept_for_stays_out_once_taken_out() {
        let machine = machine();
        hide(&machine.kept, &machine.repo(), 0).unwrap();

        remember(&machine.kept, &machine.repo(), "claude", 1, false).unwrap();

        let listed = list(&machine.kept).unwrap();
        assert_eq!(listed.len(), 1, "{listed:?}");
        assert!(listed[0].hidden);
    }

    #[test]
    fn a_workspace_is_put_in_the_tree_with_no_session_and_back_once_taken_out() {
        let machine = machine();
        let added = add(&machine.kept, Path::new(&machine.at("api")), 5).unwrap();
        assert_eq!(added, machine.repo());
        let listed = || list(&machine.kept).unwrap();
        assert_eq!(listed()[0].path, machine.repo());
        assert_eq!((listed()[0].agent.as_str(), listed()[0].started), ("", 5));

        hide(&machine.kept, &machine.repo(), 0).unwrap();
        add(&machine.kept, &machine.repo, 6).unwrap();

        assert_eq!(listed().len(), 1);
        assert!(!listed()[0].hidden);
    }

    #[test]
    fn a_folder_that_is_gone_stands_for_its_workspace_until_it_is_back() {
        let machine = machine();
        remember(&machine.kept, &machine.at("api"), "claude", 1, true).unwrap();

        std::fs::remove_dir(machine.at("api")).unwrap();
        assert_eq!(machine.paths(), [machine.repo()]);
        remember(&machine.kept, &machine.repo(), "claude", 2, true).unwrap();
        assert_eq!(machine.paths(), [machine.repo()]);

        std::fs::create_dir(machine.at("api")).unwrap();
        assert_eq!(machine.paths(), [machine.repo(), machine.at("api")]);
    }

    #[test]
    fn a_workspace_that_is_gone_is_not_offered_until_it_is_back() {
        let machine = machine();
        remember(&machine.kept, &machine.repo(), "claude", 1, true).unwrap();
        let elsewhere = machine.kept.with_file_name("elsewhere");

        std::fs::rename(&machine.repo, &elsewhere).unwrap();
        assert!(machine.paths().is_empty());

        std::fs::rename(&elsewhere, &machine.repo).unwrap();
        assert_eq!(machine.paths(), [machine.repo()]);
    }

    #[test]
    fn the_oldest_folders_go_beyond_the_most_kept() {
        let machine = machine();
        for n in 0..=MOST {
            let path = machine.at(&format!("f{n}"));
            std::fs::create_dir(&path).unwrap();
            remember(&machine.kept, &path, "claude", n as u64 + 1, true).unwrap();
        }

        let paths = machine.paths();
        assert_eq!(paths.len(), MOST);
        assert!(!paths.contains(&machine.at("f0")));
    }

    #[test]
    fn a_workspace_taken_out_with_the_most_kept_already_stays_out() {
        let machine = machine();
        for n in 0..MOST {
            let path = machine.at(&format!("f{n}"));
            std::fs::create_dir(&path).unwrap();
            remember(&machine.kept, &path, "claude", n as u64 + 10, true).unwrap();
        }
        let other = machine.kept.with_file_name("other");
        std::fs::create_dir(&other).unwrap();
        let other = other.display().to_string();

        hide(&machine.kept, &other, MOST as u64 + 10).unwrap();
        remember(&machine.kept, &other, "claude", 5, false).unwrap();

        let listed = list(&machine.kept).unwrap();
        let kept = listed.iter().find(|folder| folder.workspace == other);
        assert!(kept.is_some_and(|folder| folder.hidden), "{kept:?}");
    }
}
