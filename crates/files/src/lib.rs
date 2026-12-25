//! The machine's folders as clients look through them: on the `file`
//! stream, to choose where a session works, and as the work stream shows
//! them.

use std::path::{Path, PathBuf};

use adroit_protocol::file::{Entry, FileReply, MAX_ENTRIES};
use adroit_protocol::work::Folder;

mod carry;
mod create;
pub mod scratch;
mod text;
mod tickets;
mod transfer;

pub use carry::{Receiver, send};
pub use create::create;
pub use text::*;
pub use tickets::*;
pub use transfer::*;

/// Resolves links through the nearest existing ancestor and normalizes the
/// remaining path without creating it.
pub fn resolve_path(path: &Path) -> PathBuf {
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

/// The machine's files, looked through as the user who runs the server.
pub struct Files {
    /// Where a listing with no folder looks.
    pub home: Option<PathBuf>,
}

impl Files {
    /// Lists the folder `path`, or the home folder with none. Reading a
    /// folder blocks, so this runs where blocking is allowed.
    pub fn list(&self, path: Option<String>, hidden: bool) -> FileReply {
        let folder = match path {
            Some(path) if Path::new(&path).is_absolute() => normalize(Path::new(&path)),
            Some(path) => return refused(format!("{path} is not an absolute path")),
            None => match &self.home {
                Some(home) => home.clone(),
                None => return refused("this machine names no home folder"),
            },
        };
        match entries(&folder, hidden) {
            Ok((entries, truncated)) => FileReply::Listed {
                path: folder.display().to_string(),
                parent: folder.parent().map(|parent| parent.display().to_string()),
                entries,
                truncated,
            },
            Err(reason) => refused(reason),
        }
    }
}

/// Visible child directories of configured roots, with the same listing bound.
pub fn folders_in(roots: &[PathBuf]) -> (Vec<String>, bool) {
    let mut paths = Vec::new();
    let mut seen = std::collections::HashSet::new();
    let mut truncated = false;
    'roots: for root in roots {
        let Ok((listed, more)) = read_entries(root, false, true) else {
            continue;
        };
        truncated |= more;
        for entry in listed.into_iter().filter(|entry| entry.directory) {
            let path = root.join(entry.name).display().to_string();
            if !seen.insert(path.clone()) {
                continue;
            }
            if paths.len() == MAX_ENTRIES {
                truncated = true;
                break 'roots;
            }
            paths.push(path);
        }
    }
    (paths, truncated)
}

/// A folder's entries as the work stream shows them, hidden ones included.
/// Reading it blocks.
pub fn folder(path: impl AsRef<Path>) -> Folder {
    match entries(path.as_ref(), true) {
        Ok((entries, truncated)) => Folder::Listed { entries, truncated },
        Err(reason) => Folder::Unreadable { reason },
    }
}

/// The entries of `folder`, folders first and then by name, and whether more
/// lay in it than were listed.
fn entries(folder: &Path, hidden: bool) -> Result<(Vec<Entry>, bool), String> {
    read_entries(folder, hidden, false)
}

fn read_entries(
    folder: &Path,
    hidden: bool,
    directories_only: bool,
) -> Result<(Vec<Entry>, bool), String> {
    let read =
        std::fs::read_dir(folder).map_err(|error| format!("{}: {error}", folder.display()))?;
    let mut entries = Vec::new();
    let mut truncated = false;
    for entry in read.flatten() {
        let Some(name) = entry.file_name().to_str().map(str::to_owned) else {
            continue;
        };
        if !hidden && name.starts_with('.') {
            continue;
        }
        // `Path::is_dir` follows a link, so a link to a folder is one.
        let directory = entry.path().is_dir();
        if directories_only && !directory {
            continue;
        }
        if entries.len() == MAX_ENTRIES {
            truncated = true;
            break;
        }
        entries.push(Entry { name, directory });
    }
    entries.sort_by(|a, b| {
        b.directory
            .cmp(&a.directory)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    Ok((entries, truncated))
}

/// `path` with its `.` and `..` folded away, without reading the disk.
pub fn normalize(path: impl AsRef<Path>) -> PathBuf {
    let mut normal = PathBuf::new();
    for part in path.as_ref().components() {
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

fn refused(reason: impl Into<String>) -> FileReply {
    FileReply::Refused {
        reason: reason.into(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn files_do_not_use_the_configured_roots_directory_limit() {
        let root = tempfile::tempdir().unwrap();
        for index in 0..MAX_ENTRIES + 1 {
            std::fs::write(root.path().join(format!("file-{index}")), "").unwrap();
        }
        let folder = root.path().join("project");
        std::fs::create_dir(&folder).unwrap();
        let (paths, truncated) = folders_in(&[root.path().to_path_buf()]);
        assert_eq!(paths, [folder.display().to_string()]);
        assert!(!truncated);
    }

    #[test]
    fn configured_roots_offer_visible_child_folders_and_links_once() {
        let root = tempfile::tempdir().unwrap();
        for name in ["b", "a", ".private"] {
            std::fs::create_dir(root.path().join(name)).unwrap();
        }
        std::fs::write(root.path().join("file"), "").unwrap();
        std::os::unix::fs::symlink(root.path().join("a"), root.path().join("linked")).unwrap();
        let roots = [
            root.path().to_path_buf(),
            root.path().join("missing"),
            root.path().to_path_buf(),
        ];
        let (paths, truncated) = folders_in(&roots);
        assert_eq!(
            paths,
            ["a", "b", "linked"].map(|name| root.path().join(name).display().to_string())
        );
        assert!(!truncated);
    }

    fn names(reply: &FileReply) -> Vec<(&str, bool)> {
        match reply {
            FileReply::Listed { entries, .. } => entries
                .iter()
                .map(|entry| (entry.name.as_str(), entry.directory))
                .collect(),
            other => panic!("not a listing: {other:?}"),
        }
    }

    fn listing(path: impl AsRef<Path>) -> Option<String> {
        Some(path.as_ref().display().to_string())
    }

    #[test]
    fn a_path_is_normalized_without_reading_the_disk() {
        assert_eq!(normalize(Path::new("/a/./b/../c")), PathBuf::from("/a/c"));
        assert_eq!(normalize(Path::new("/..")), PathBuf::from("/"));
    }

    #[test]
    fn a_folder_lists_its_folders_first_then_its_files_by_name() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("src")).unwrap();
        std::fs::create_dir(dir.path().join("Docs")).unwrap();
        std::fs::write(dir.path().join("README.md"), "").unwrap();
        std::fs::write(dir.path().join("a.txt"), "").unwrap();

        let reply = Files { home: None }.list(listing(dir.path()), false);

        assert_eq!(
            names(&reply),
            [
                ("Docs", true),
                ("src", true),
                ("a.txt", false),
                ("README.md", false)
            ]
        );
    }

    #[test]
    fn hidden_entries_are_listed_only_when_asked_for() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join(".config")).unwrap();
        std::fs::create_dir(dir.path().join("src")).unwrap();
        let files = Files { home: None };

        assert_eq!(
            names(&files.list(listing(dir.path()), false)),
            [("src", true)]
        );
        assert_eq!(
            names(&files.list(listing(dir.path()), true)),
            [(".config", true), ("src", true)]
        );
    }

    #[test]
    fn a_link_to_a_folder_is_listed_as_a_folder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("real")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("real"), dir.path().join("linked")).unwrap();

        let reply = Files { home: None }.list(listing(dir.path()), false);

        assert_eq!(names(&reply), [("linked", true), ("real", true)]);
    }

    #[test]
    fn a_listing_names_the_folder_without_dots_and_the_folder_above_it() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("a/b")).unwrap();

        let reply = Files { home: None }.list(listing(dir.path().join("a/b/..")), false);

        let FileReply::Listed { path, parent, .. } = reply else {
            panic!("not listed: {reply:?}");
        };
        assert_eq!(path, dir.path().join("a").display().to_string());
        assert_eq!(parent, Some(dir.path().display().to_string()));
    }

    #[test]
    fn a_listing_with_no_folder_lists_the_home_folder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("src")).unwrap();
        let files = Files {
            home: Some(dir.path().to_path_buf()),
        };

        let reply = files.list(None, false);

        assert_eq!(names(&reply), [("src", true)]);
    }

    #[test]
    fn a_relative_or_missing_folder_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let files = Files { home: None };

        assert!(matches!(
            files.list(listing("relative"), false),
            FileReply::Refused { .. }
        ));
        assert!(matches!(
            files.list(listing(dir.path().join("missing")), false),
            FileReply::Refused { .. }
        ));
    }

    #[test]
    fn a_large_folder_is_listed_up_to_the_bound() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..MAX_ENTRIES + 5 {
            std::fs::write(dir.path().join(format!("f{i:05}")), "").unwrap();
        }

        let reply = Files { home: None }.list(listing(dir.path()), false);

        let FileReply::Listed {
            entries, truncated, ..
        } = reply
        else {
            panic!("not listed");
        };
        assert_eq!(entries.len(), MAX_ENTRIES);
        assert!(truncated);
    }
}
