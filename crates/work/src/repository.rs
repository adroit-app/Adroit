//! A repository as a sight looks into it, read through git or jj.

use std::path::Path;

use adroit_protocol::work::{
    Commit, DiffKind, DiffLine, FileChange, Look, Repository, RepositorySight, Revision, Shown, Vcs,
};
use adroit_vcs::{Backend, Change, Limits, Listing, Repo, Rev, Spot};

/// The most commits of a history shown.
const LOG_COMMITS: usize = 200;

/// The most changed files listed.
const CHANGES: usize = 5000;

/// About the most bytes of paths listed, so that a listing never meets the
/// link's bound on a message.
const CHANGE_BYTES: usize = 1 << 20;

/// What `sight` looks at in its repository, as it is now.
pub(crate) async fn read(sight: &RepositorySight) -> Repository {
    let path = Path::new(&sight.path);
    let unread = |shown| Repository {
        path: sight.path.clone(),
        look: sight.look.clone(),
        root: None,
        vcs: None,
        revision: None,
        shown,
    };
    if !path.is_absolute() {
        return unread(Shown::Unreadable {
            reason: format!("{} is not an absolute path", sight.path),
        });
    }
    let Some(backend) = Backend::of(path) else {
        return unread(Shown::None);
    };
    let repo = Repo::open(path);
    let limits = Limits {
        diff_lines: adroit_vcs::DIFF_LINES,
        log_commits: LOG_COMMITS,
    };
    let Some(spot) = current(&repo, spot(&sight.look), limits).await else {
        return Repository {
            root: Some(repo.path().display().to_string()),
            vcs: Some(vcs(backend)),
            ..unread(Shown::Diff { lines: Vec::new() })
        };
    };
    let view = repo.load(&spot, limits).await;
    Repository {
        path: sight.path.clone(),
        look: sight.look.clone(),
        root: Some(repo.path().display().to_string()),
        vcs: Some(vcs(backend)),
        revision: view.revision.map(|revision| Revision {
            id: revision.id,
            short: revision.short,
            description: revision.description,
        }),
        shown: match view.listing {
            Ok(listing) => shown(listing),
            Err(error) => Shown::Unreadable {
                reason: error.to_string(),
            },
        },
    }
}

fn vcs(backend: Backend) -> Vcs {
    match backend {
        Backend::Git => Vcs::Git,
        Backend::Jj => Vcs::Jj,
    }
}

/// `spot` with a file being worked on as it changed by now, which the
/// window may have seen long ago: a file committed since is untracked no
/// more. None once the file has no changes left.
async fn current(repo: &Repo, spot: Spot, limits: Limits) -> Option<Spot> {
    let Spot::Diff(Rev::WorkingCopy, opened) = spot else {
        return Some(spot);
    };
    match repo
        .load(&Spot::Files(Rev::WorkingCopy), limits)
        .await
        .listing
    {
        Ok(Listing::Files(changes)) => changes
            .into_iter()
            .find(|change| change.path == opened.path)
            .map(|change| Spot::Diff(Rev::WorkingCopy, change)),
        _ => Some(Spot::Diff(Rev::WorkingCopy, opened)),
    }
}

fn spot(look: &Look) -> Spot {
    let rev = |rev: &Option<String>| rev.clone().map_or(Rev::WorkingCopy, Rev::Commit);
    match look {
        Look::Files { rev: at } => Spot::Files(rev(at)),
        Look::Diff { rev: at, change } => Spot::Diff(
            rev(at),
            Change {
                status: change.status.clone(),
                path: change.path.clone(),
                from: change.from.clone(),
            },
        ),
        Look::Log => Spot::Log,
    }
}

fn shown(listing: Listing) -> Shown {
    match listing {
        Listing::Files(changes) => {
            let (changes, truncated) = bounded(changes, CHANGES, CHANGE_BYTES);
            Shown::Files {
                changes: changes
                    .into_iter()
                    .map(|change| FileChange {
                        status: change.status,
                        path: change.path,
                        from: change.from,
                    })
                    .collect(),
                truncated,
            }
        }
        Listing::Diff(lines) => Shown::Diff {
            lines: lines
                .into_iter()
                .map(|line| DiffLine {
                    kind: match line.kind {
                        adroit_vcs::DiffKind::File => DiffKind::File,
                        adroit_vcs::DiffKind::Hunk => DiffKind::Hunk,
                        adroit_vcs::DiffKind::Added => DiffKind::Added,
                        adroit_vcs::DiffKind::Removed => DiffKind::Removed,
                        adroit_vcs::DiffKind::Context => DiffKind::Context,
                    },
                    text: line.text,
                })
                .collect(),
        },
        Listing::Log(commits) => Shown::Log {
            commits: commits
                .into_iter()
                .map(|commit| Commit {
                    id: commit.id,
                    short: commit.short,
                    subject: commit.subject,
                    when: commit.when,
                    node: commit.node,
                    parents: commit.parents,
                    current: commit.current,
                    empty: commit.empty,
                    conflict: commit.conflict,
                    bookmarks: commit.bookmarks,
                })
                .collect(),
        },
    }
}

/// The first of `changes` up to `most` of them and about `bytes` of paths,
/// and whether any were left out.
fn bounded(mut changes: Vec<Change>, most: usize, bytes: usize) -> (Vec<Change>, bool) {
    let mut size = 0;
    let kept = changes
        .iter()
        .take(most)
        .take_while(|change| {
            size += change.path.len() + change.from.as_ref().map_or(0, String::len);
            size <= bytes
        })
        .count();
    let truncated = kept < changes.len();
    changes.truncate(kept);
    (changes, truncated)
}

#[cfg(test)]
mod tests {
    use std::process::Command;

    use super::*;

    fn git(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .args(args)
            .current_dir(dir)
            .stdin(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    fn repository(dir: &Path) {
        git(dir, &["init", "-q", "-b", "main"]);
        git(dir, &["config", "user.email", "a@example.com"]);
        git(dir, &["config", "user.name", "A"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        git(dir, &["add", "."]);
        git(dir, &["commit", "-q", "-m", "first"]);
    }

    fn sight(path: &Path, look: Look) -> RepositorySight {
        RepositorySight {
            path: path.display().to_string(),
            look,
        }
    }

    #[tokio::test]
    async fn the_files_being_worked_on_are_read_from_the_worktree_s_root() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        std::fs::create_dir(dir.path().join("web")).unwrap();
        std::fs::write(dir.path().join("a.txt"), "two\n").unwrap();

        let read = read(&sight(&dir.path().join("web"), Look::Files { rev: None })).await;

        assert_eq!(read.vcs, Some(Vcs::Git));
        assert_eq!(
            read.root.map(std::path::PathBuf::from),
            Some(dir.path().to_path_buf())
        );
        assert_eq!(
            read.shown,
            Shown::Files {
                changes: vec![FileChange {
                    status: " M".into(),
                    path: "a.txt".into(),
                    from: None,
                }],
                truncated: false,
            }
        );
    }

    fn changed(path: &str) -> Change {
        Change {
            status: "M".into(),
            path: path.into(),
            from: None,
        }
    }

    #[test]
    fn changes_are_listed_up_to_a_number_and_a_size_and_say_when_more_were_left_out() {
        let all: Vec<Change> = ["a", "b", "c"].map(changed).into();

        assert_eq!(bounded(all.clone(), 5, 100), (all.clone(), false));
        assert_eq!(bounded(all.clone(), 2, 100), (all[..2].to_vec(), true));
        assert_eq!(bounded(all.clone(), 5, 2), (all[..2].to_vec(), true));
        assert_eq!(bounded(all.clone(), 3, 3), (all, false));
    }

    #[tokio::test]
    async fn a_file_s_diff_and_the_history_are_read() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        std::fs::write(dir.path().join("a.txt"), "two\n").unwrap();
        let change = FileChange {
            status: " M".into(),
            path: "a.txt".into(),
            from: None,
        };

        let diff = read(&sight(dir.path(), Look::Diff { rev: None, change })).await;
        let Shown::Diff { lines } = diff.shown else {
            panic!("not a diff: {:?}", diff.shown);
        };
        assert!(lines.contains(&DiffLine {
            kind: DiffKind::Added,
            text: "+two".into(),
        }));

        let log = read(&sight(dir.path(), Look::Log)).await;
        let Shown::Log { commits } = log.shown else {
            panic!("not a history: {:?}", log.shown);
        };
        assert_eq!(commits.len(), 1);
        assert_eq!(commits[0].subject, "first");
    }

    #[tokio::test]
    async fn a_file_s_diff_follows_how_it_changes_now_rather_than_when_it_was_opened() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        std::fs::write(dir.path().join("b.txt"), "b\n").unwrap();
        let opened = FileChange {
            status: "??".into(),
            path: "b.txt".into(),
            from: None,
        };
        let look = Look::Diff {
            rev: None,
            change: opened,
        };
        git(dir.path(), &["add", "b.txt"]);
        git(dir.path(), &["commit", "-q", "-m", "add b"]);

        let committed = read(&sight(dir.path(), look.clone())).await;
        assert_eq!(committed.shown, Shown::Diff { lines: vec![] });

        std::fs::write(dir.path().join("b.txt"), "b\nc\n").unwrap();
        let edited = read(&sight(dir.path(), look)).await;
        let Shown::Diff { lines } = edited.shown else {
            panic!("not a diff: {:?}", edited.shown);
        };
        let added: Vec<_> = lines
            .iter()
            .filter(|line| line.kind == DiffKind::Added)
            .map(|line| line.text.as_str())
            .collect();
        assert_eq!(added, ["+c"]);
    }

    #[tokio::test]
    async fn a_folder_in_no_repository_shows_none_and_a_relative_one_is_refused() {
        let dir = tempfile::tempdir().unwrap();

        let none = read(&sight(dir.path(), Look::Log)).await;
        assert_eq!((none.vcs, none.shown), (None, Shown::None));

        let relative = read(&RepositorySight {
            path: "src".into(),
            look: Look::Log,
        })
        .await;
        assert!(matches!(relative.shown, Shown::Unreadable { .. }));
    }
}
