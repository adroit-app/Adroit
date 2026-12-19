//! What a look shows of a worktree, read through its version control.

use adroit_extension::vcs::Read;
use adroit_protocol::work::{Commit, DiffKind, DiffLine, FileChange, Look, Revision, Shown};
use adroit_vcs::{Change, Limits, Listing, Repo, Rev, Spot};

/// The most commits of a history shown.
const LOG_COMMITS: usize = 200;

/// The most changed files listed.
const CHANGES: usize = 5000;

/// About the most bytes of paths listed, so that a listing never meets the
/// link's bound on a message.
const CHANGE_BYTES: usize = 1 << 20;

/// What `look` shows of the worktree `repo`, as it is now.
pub(crate) async fn read(repo: &Repo, look: &Look) -> Read {
    let limits = Limits {
        diff_lines: adroit_vcs::DIFF_LINES,
        log_commits: LOG_COMMITS,
    };
    let Some(spot) = current(repo, spot(look), limits).await else {
        return Read {
            revision: None,
            shown: Shown::Diff { lines: Vec::new() },
        };
    };
    let view = repo.load(&spot, limits).await;
    Read {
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
    use std::path::Path;
    use std::process::Command;

    use super::*;

    fn git(dir: &Path, args: &[&str]) {
        let status = Command::new("git")
            .args(["-c", "commit.gpgsign=false"])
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

    async fn look(dir: &Path, look: Look) -> Read {
        read(&Repo::Git(dir.to_path_buf()), &look).await
    }

    #[tokio::test]
    async fn the_files_being_worked_on_are_listed_with_how_each_changed() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        std::fs::write(dir.path().join("a.txt"), "two\n").unwrap();

        let read = look(dir.path(), Look::Files { rev: None }).await;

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

        let diff = look(dir.path(), Look::Diff { rev: None, change }).await;
        let Shown::Diff { lines } = diff.shown else {
            panic!("not a diff: {:?}", diff.shown);
        };
        assert!(lines.contains(&DiffLine {
            kind: DiffKind::Added,
            text: "+two".into(),
        }));

        let log = look(dir.path(), Look::Log).await;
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
        let opened = Look::Diff {
            rev: None,
            change: opened,
        };
        git(dir.path(), &["add", "b.txt"]);
        git(dir.path(), &["commit", "-q", "-m", "add b"]);

        let committed = look(dir.path(), opened.clone()).await;
        assert_eq!(committed.shown, Shown::Diff { lines: vec![] });

        std::fs::write(dir.path().join("b.txt"), "b\nc\n").unwrap();
        let edited = look(dir.path(), opened).await;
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
}
