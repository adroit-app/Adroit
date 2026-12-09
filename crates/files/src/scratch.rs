//! Where project-free and throwaway work belongs in the tree.

use adroit_protocol::place::ScratchPlace;
use std::path::{Path, PathBuf};

/// The machine's current grouping policy. Reading it never creates a folder.
pub trait Source: Send + Sync {
    fn read(&self) -> Result<Scratch, String>;
}

pub struct Scratch {
    pub root: PathBuf,
    pub temporary: Vec<PathBuf>,
}

impl Scratch {
    pub fn place(&self, cwd: &Path) -> Option<ScratchPlace> {
        if !cwd.is_absolute() || !self.root.is_absolute() {
            return None;
        }
        let directory = resolved(cwd);
        let root = resolved(&self.root);
        let under_root = directory.starts_with(&root);
        let temporary = !under_root
            && !directory.ancestors().any(|path| {
                path.join(".git").is_dir()
                    || path.join(".git").is_file()
                    || path.join(".jj").is_dir()
            })
            && self
                .temporary
                .iter()
                .any(|path| path.is_absolute() && directory.starts_with(resolved(path)));
        if !under_root && !temporary {
            return None;
        }
        Some(ScratchPlace {
            root: root.to_str()?.to_owned(),
            directory: directory.to_str()?.to_owned(),
            temporary,
        })
    }
}

fn resolved(path: &Path) -> PathBuf {
    if let Ok(found) = path.canonicalize() {
        return found;
    }
    for parent in path.ancestors().skip(1) {
        if let Ok(found) = parent.canonicalize()
            && let Ok(tail) = path.strip_prefix(parent)
        {
            return crate::normalize(found.join(tail));
        }
    }
    crate::normalize(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn temporary_repositories_are_recognized_without_a_vcs_command() {
        let dir = tempfile::tempdir().unwrap();
        let temporary = dir.path().join("tmp");
        let repo = temporary.join("repo");
        std::fs::create_dir_all(repo.join(".git")).unwrap();
        let scratch = Scratch {
            root: dir.path().join("scratch"),
            temporary: vec![temporary],
        };
        assert!(scratch.place(&repo).is_none());
    }

    #[test]
    fn scratch_holds_its_descendants_even_repositories_but_not_a_similar_prefix() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("scratch");
        let nested = root.join("repo");
        std::fs::create_dir_all(nested.join(".git")).unwrap();
        let scratch = Scratch {
            root: root.clone(),
            temporary: Vec::new(),
        };
        let group = scratch.place(&nested).unwrap();
        assert_eq!(PathBuf::from(&group.root), root.canonicalize().unwrap());
        assert_eq!(
            PathBuf::from(&group.directory),
            nested.canonicalize().unwrap()
        );
        assert!(!group.temporary);
        assert!(scratch.place(&dir.path().join("scratch-other")).is_none());
    }

    #[test]
    fn temporary_work_is_grouped_unless_a_repository_keeps_it() {
        let dir = tempfile::tempdir().unwrap();
        let temporary = dir.path().join("tmp");
        let folder = temporary.join("task");
        std::fs::create_dir_all(&folder).unwrap();
        let root = dir.path().join("uncreated/scratch");
        let scratch = Scratch {
            root: root.clone(),
            temporary: vec![temporary],
        };
        let group = scratch.place(&folder).unwrap();
        assert_eq!(
            PathBuf::from(group.root),
            dir.path().canonicalize().unwrap().join("uncreated/scratch")
        );
        assert_eq!(
            PathBuf::from(group.directory),
            folder.canonicalize().unwrap()
        );
        assert!(group.temporary);
        assert!(!root.exists());
        std::fs::create_dir(folder.join(".git")).unwrap();
        assert!(scratch.place(&folder).is_none());
        assert!(scratch.place(&dir.path().join("tmp-other")).is_none());
        assert!(scratch.place(std::path::Path::new("relative")).is_none());
    }

    #[test]
    fn machine_paths_are_resolved_where_the_work_runs() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join("scratch");
        let nested = root.join("notes");
        std::fs::create_dir_all(&nested).unwrap();
        let alias = dir.path().join("alias");
        std::os::unix::fs::symlink(&nested, &alias).unwrap();
        let scratch = Scratch {
            root: root.clone(),
            temporary: Vec::new(),
        };
        assert_eq!(
            PathBuf::from(scratch.place(&alias).unwrap().directory),
            nested.canonicalize().unwrap()
        );
        let named_root = dir.path().join("root-alias");
        std::os::unix::fs::symlink(&root, &named_root).unwrap();
        let scratch = Scratch {
            root: named_root,
            temporary: Vec::new(),
        };
        assert_eq!(
            PathBuf::from(scratch.place(&nested).unwrap().root),
            root.canonicalize().unwrap()
        );
    }
}
