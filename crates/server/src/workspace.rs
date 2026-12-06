//! Where a session works, as the tree groups it: the git repository its
//! folder is in, and the worktree of it, read from the `.git` found above the
//! folder without running git. A folder outside git is a workspace of its
//! own.

use std::path::{Path, PathBuf};

/// The workspace a folder is in and the worktree of it.
#[derive(Debug, PartialEq, Eq)]
pub struct Place {
    /// The repository's main worktree, or the folder itself outside git.
    pub workspace: PathBuf,
    /// The worktree the folder is in, or the folder itself outside git.
    pub worktree: PathBuf,
}

/// Where `cwd` works.
pub fn place(cwd: &Path) -> Place {
    for dir in cwd.ancestors() {
        let git = dir.join(".git");
        if git.is_dir() {
            return Place {
                workspace: dir.to_path_buf(),
                worktree: dir.to_path_buf(),
            };
        }
        if git.is_file() {
            // A linked worktree's `.git` names its folder in the main one's
            // `.git/worktrees`; one that names anything else is taken as a
            // repository of its own.
            let main = std::fs::read_to_string(&git)
                .ok()
                .and_then(|text| main_worktree(&text, dir));
            return Place {
                workspace: main.unwrap_or_else(|| dir.to_path_buf()),
                worktree: dir.to_path_buf(),
            };
        }
    }
    Place {
        workspace: cwd.to_path_buf(),
        worktree: cwd.to_path_buf(),
    }
}

/// The main worktree a linked worktree's `.git` file, at `dir`, points into.
fn main_worktree(text: &str, dir: &Path) -> Option<PathBuf> {
    let gitdir = text.lines().find_map(|line| line.strip_prefix("gitdir:"))?;
    let gitdir = dir.join(gitdir.trim());
    let worktrees = gitdir.parent()?;
    if worktrees.file_name()? != "worktrees" {
        return None;
    }
    let dot_git = worktrees.parent()?;
    if dot_git.file_name()? != ".git" {
        return None;
    }
    Some(normalize(dot_git.parent()?))
}

/// `path` with its `.` and `..` folded away, as a relative `gitdir` leaves
/// them.
fn normalize(path: &Path) -> PathBuf {
    let mut normal = PathBuf::new();
    for part in path.components() {
        match part {
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir => {
                normal.pop();
            }
            other => normal.push(other),
        }
    }
    normal
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_folder_in_a_repository_is_in_its_main_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("api");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        std::fs::create_dir_all(repo.join("src/deep")).unwrap();

        assert_eq!(
            place(&repo.join("src/deep")),
            Place {
                workspace: repo.clone(),
                worktree: repo
            }
        );
    }

    #[test]
    fn a_linked_worktree_belongs_to_the_repository_it_was_added_to() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("api");
        std::fs::create_dir_all(repo.join(".git/worktrees/oauth")).unwrap();
        let linked = repo.join(".claude/worktrees/oauth");
        std::fs::create_dir_all(&linked).unwrap();
        std::fs::write(
            linked.join(".git"),
            format!("gitdir: {}\n", repo.join(".git/worktrees/oauth").display()),
        )
        .unwrap();

        assert_eq!(
            place(&linked),
            Place {
                workspace: repo,
                worktree: linked
            }
        );
    }

    #[test]
    fn a_relative_gitdir_is_followed_from_the_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let repo = dir.path().join("api");
        std::fs::create_dir_all(repo.join(".git/worktrees/oauth")).unwrap();
        let linked = dir.path().join("oauth");
        std::fs::create_dir_all(&linked).unwrap();
        std::fs::write(linked.join(".git"), "gitdir: ../api/.git/worktrees/oauth\n").unwrap();

        assert_eq!(place(&linked).workspace, repo);
    }

    #[test]
    fn a_git_file_that_names_no_linked_worktree_makes_its_folder_the_workspace() {
        let dir = tempfile::tempdir().unwrap();
        let sub = dir.path().join("vendored");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::write(sub.join(".git"), "gitdir: ../.git/modules/vendored\n").unwrap();

        assert_eq!(place(&sub).workspace, sub);
    }

    #[test]
    fn a_folder_outside_git_is_a_workspace_of_its_own() {
        let dir = tempfile::tempdir().unwrap();
        let notes = dir.path().join("notes");
        std::fs::create_dir_all(&notes).unwrap();

        assert_eq!(
            place(&notes),
            Place {
                workspace: notes.clone(),
                worktree: notes
            }
        );
    }
}
