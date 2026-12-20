//! What a look shows of a worktree, read through its version control.

use adroit_extension::vcs::Read;
use adroit_protocol::work::{
    BranchFile, Commit, DiffKind, DiffLine, FileChange, LineCounts, Look, Revision, Shown,
};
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
    let spot = match look {
        Look::Branch => return unrevised(branch(repo).await),
        Look::BranchDiff { change } => {
            let diff = repo
                .changed_file(&vcs_change(change), limits.diff_lines)
                .await;
            return unrevised(match diff {
                Ok(lines) => shown(Listing::Diff(lines)),
                Err(error) => unreadable(error),
            });
        }
        Look::Files { rev } => Spot::Files(revision(rev)),
        Look::Diff { rev, change } => Spot::Diff(revision(rev), vcs_change(change)),
        Look::Log => Spot::Log,
    };
    let Some(spot) = current(repo, spot, limits).await else {
        return unrevised(Shown::Diff { lines: Vec::new() });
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
            Err(error) => unreadable(error),
        },
    }
}

fn unrevised(shown: Shown) -> Read {
    Read {
        revision: None,
        shown,
    }
}

fn unreadable(error: adroit_vcs::Error) -> Shown {
    Shown::Unreadable {
        reason: error.to_string(),
    }
}

/// What the worktree `repo` holds over the branch it goes back to.
async fn branch(repo: &Repo) -> Shown {
    let (names, changed) = tokio::join!(repo.branches(), repo.changed(1));
    let changed = match changed {
        Ok(changed) => changed,
        Err(error) => return unreadable(error),
    };
    let (changes, counts): (Vec<_>, Vec<_>) = changed.files.into_iter().unzip();
    let (changes, truncated) = bounded(changes, CHANGES, CHANGE_BYTES);
    Shown::Branch {
        names,
        files: changes
            .into_iter()
            .zip(counts)
            .map(|(change, counts)| BranchFile {
                change: file_change(change),
                lines: counts.map(|(added, removed)| LineCounts { added, removed }),
            })
            .collect(),
        truncated,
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

fn revision(rev: &Option<String>) -> Rev {
    rev.clone().map_or(Rev::WorkingCopy, Rev::Commit)
}

fn vcs_change(change: &FileChange) -> Change {
    Change {
        status: change.status.clone(),
        path: change.path.clone(),
        from: change.from.clone(),
    }
}

fn file_change(change: Change) -> FileChange {
    FileChange {
        status: change.status,
        path: change.path,
        from: change.from,
    }
}

fn shown(listing: Listing) -> Shown {
    match listing {
        Listing::Files(changes) => {
            let (changes, truncated) = bounded(changes, CHANGES, CHANGE_BYTES);
            Shown::Files {
                changes: changes.into_iter().map(file_change).collect(),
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
                    landed: commit.landed,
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

    #[tokio::test]
    async fn a_branch_tells_its_name_and_what_it_holds_committed_or_not_with_each_file_s_diff() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        git(dir.path(), &["checkout", "-q", "-b", "fix"]);
        std::fs::write(dir.path().join("b.txt"), "new\n").unwrap();
        git(dir.path(), &["add", "."]);
        git(dir.path(), &["commit", "-q", "-m", "second"]);
        std::fs::write(dir.path().join("a.txt"), "two\n").unwrap();
        let file = |status: &str, path: &str, added, removed| BranchFile {
            change: FileChange {
                status: status.into(),
                path: path.into(),
                from: None,
            },
            lines: Some(LineCounts { added, removed }),
        };
        let committed = file("A", "b.txt", 1, 0);

        let read = look(dir.path(), Look::Branch).await;
        let diff = Look::BranchDiff {
            change: committed.change.clone(),
        };
        let diff = look(dir.path(), diff).await;

        assert_eq!(
            read.shown,
            Shown::Branch {
                names: vec!["fix".into()],
                files: vec![file("M", "a.txt", 1, 1), committed],
                truncated: false,
            }
        );
        let Shown::Diff { lines } = diff.shown else {
            panic!("{diff:?}");
        };
        assert!(lines.iter().any(|line| line.text == "+new"));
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
