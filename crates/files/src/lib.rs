//! The machine's folders as clients look through them: on the `file`
//! stream, to choose where a session works, and as the work stream shows
//! them.

use std::path::{Path, PathBuf};

use adroit_protocol::file::{Entry, FileReply, FileRequest, MAX_ENTRIES};
use adroit_protocol::work::Folder;

/// The machine's files, looked through as the user who runs the server.
pub struct Files {
    /// Where a listing with no folder looks.
    pub home: Option<PathBuf>,
}

impl Files {
    /// Answers one request. Reading a folder blocks, so this runs where
    /// blocking is allowed.
    pub fn answer(&self, request: FileRequest) -> FileReply {
        match request {
            FileRequest::List { path, hidden } => {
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
    }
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
        if entries.len() == MAX_ENTRIES {
            truncated = true;
            break;
        }
        // `Path::is_dir` follows a link, so a link to a folder is one.
        let directory = entry.path().is_dir();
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

    fn names(reply: &FileReply) -> Vec<(&str, bool)> {
        match reply {
            FileReply::Listed { entries, .. } => entries
                .iter()
                .map(|entry| (entry.name.as_str(), entry.directory))
                .collect(),
            FileReply::Refused { reason } => panic!("refused: {reason}"),
        }
    }

    fn listing(path: impl AsRef<Path>, hidden: bool) -> FileRequest {
        FileRequest::List {
            path: Some(path.as_ref().display().to_string()),
            hidden,
        }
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

        let reply = Files { home: None }.answer(listing(dir.path(), false));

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
            names(&files.answer(listing(dir.path(), false))),
            [("src", true)]
        );
        assert_eq!(
            names(&files.answer(listing(dir.path(), true))),
            [(".config", true), ("src", true)]
        );
    }

    #[test]
    fn a_link_to_a_folder_is_listed_as_a_folder() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("real")).unwrap();
        std::os::unix::fs::symlink(dir.path().join("real"), dir.path().join("linked")).unwrap();

        let reply = Files { home: None }.answer(listing(dir.path(), false));

        assert_eq!(names(&reply), [("linked", true), ("real", true)]);
    }

    #[test]
    fn a_listing_names_the_folder_without_dots_and_the_folder_above_it() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(dir.path().join("a/b")).unwrap();

        let reply = Files { home: None }.answer(listing(dir.path().join("a/b/.."), false));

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

        let reply = files.answer(FileRequest::List {
            path: None,
            hidden: false,
        });

        assert_eq!(names(&reply), [("src", true)]);
    }

    #[test]
    fn a_relative_or_missing_folder_is_refused() {
        let dir = tempfile::tempdir().unwrap();
        let files = Files { home: None };

        assert!(matches!(
            files.answer(listing("relative", false)),
            FileReply::Refused { .. }
        ));
        assert!(matches!(
            files.answer(listing(dir.path().join("missing"), false)),
            FileReply::Refused { .. }
        ));
    }

    #[test]
    fn a_large_folder_is_listed_up_to_the_bound() {
        let dir = tempfile::tempdir().unwrap();
        for i in 0..MAX_ENTRIES + 5 {
            std::fs::write(dir.path().join(format!("f{i:05}")), "").unwrap();
        }

        let reply = Files { home: None }.answer(listing(dir.path(), false));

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
