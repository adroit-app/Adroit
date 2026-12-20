//! The `work` stream: the state of the machine's work a window shows, kept
//! up to date while it is shown.
//!
//! The window sends a [`Sight`], what it looks at, and sends it again each
//! time that changes; each replaces the last. The machine answers with
//! [`WorkMessage::Patch`]es: the first ones bring everything the sight shows,
//! and later ones only what changed, whether the work changed or the sight
//! did. A window starts a stream knowing nothing, so it needs no snapshot.
//! The stream lasts until the window ends it.

use std::collections::BTreeSet;

use serde::{Deserialize, Serialize};

use crate::extension::{ClientKind, Contribution, Subject};
use crate::file::Entry;

/// What a window looks at.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sight {
    /// The folders whose entries it lists, by absolute path. The machine
    /// reads at most [`MAX_FOLDERS`] of them, the first by path.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub folders: BTreeSet<String>,
    /// The workspaces whose worktrees it lists, by absolute path, as many as
    /// folders.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub worktrees: BTreeSet<String>,
    /// The repository it looks into, and at what.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub repository: Option<RepositorySight>,
    /// What it looks at that extensions add to.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub subjects: BTreeSet<Subject>,
    /// The kind of client it is, for extensions to narrow what they add to;
    /// with none, it is shown only what is for every kind.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub client: Option<ClientKind>,
}

/// What a window looks at in the repository holding `path`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepositorySight {
    /// A folder of the worktree, by absolute path: it is read from its root.
    pub path: String,
    pub look: Look,
}

/// What of a repository a window looks at.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "at", rename_all = "snake_case")]
pub enum Look {
    /// The files a revision changed: what is being worked on, with none.
    Files {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rev: Option<String>,
    },
    /// What `change` did to its file in a revision, or in what is being
    /// worked on with none.
    Diff {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rev: Option<String>,
        change: FileChange,
    },
    /// The history, newest first.
    Log,
    /// What the worktree holds over the branch it goes back to: the files
    /// changed, committed or not, and the branches it is on.
    Branch,
    /// What all that did to the file of `change`.
    BranchDiff { change: FileChange },
}

/// The most folders one sight lists.
pub const MAX_FOLDERS: usize = 64;

/// What the machine sends on a `work` stream.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum WorkMessage {
    /// What changed since the last message, in no particular order.
    Patch { changes: Vec<WorkChange> },
}

/// One change to what a window shows.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "part", rename_all = "snake_case")]
pub enum WorkChange {
    /// A folder as it is now, or none once the sight no longer lists it.
    Folder {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        folder: Option<Folder>,
    },
    /// The roots of the worktrees linked to the workspace `path`, apart from
    /// its own folder, or none once the sight no longer lists them.
    Worktrees {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        worktrees: Option<Vec<String>>,
    },
    /// The repository as it is now, or none once the sight looks into none.
    Repository {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        repository: Option<Box<Repository>>,
    },
    /// Everything `extension` adds about `subject` now; none takes it all
    /// away.
    Added {
        extension: String,
        subject: Subject,
        contributions: Vec<Contribution>,
    },
}

/// A folder's entries, hidden ones included, folders first and then by
/// name; or why they could not be read.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Folder {
    Listed {
        entries: Vec<Entry>,
        /// More lay in the folder than were listed.
        truncated: bool,
    },
    Unreadable {
        reason: String,
    },
}

/// A repository as a window looks at it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Repository {
    /// The sight's path, as the window named it.
    pub path: String,
    /// What the sight looked at, which this answers.
    pub look: Look,
    /// The worktree's root, absolute; none outside version control.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<String>,
    /// The version control that keeps it, by name: `git`, `jj`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub vcs: Option<String>,
    /// The revision the listed files are of, when files are looked at.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<Revision>,
    pub shown: Shown,
}

/// What was read of a repository; or why it could not be read.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Shown {
    Files {
        changes: Vec<FileChange>,
        /// More changed than were listed.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        truncated: bool,
    },
    Diff {
        lines: Vec<DiffLine>,
    },
    Log {
        commits: Vec<Commit>,
    },
    Branch {
        /// The branches, or jj's bookmarks, the worktree is on; none when it
        /// is on none that can be told.
        names: Vec<String>,
        files: Vec<BranchFile>,
        /// More changed than were listed.
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        truncated: bool,
    },
    /// The path lies in no repository.
    None,
    Unreadable {
        reason: String,
    },
}

/// How a file changed.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileChange {
    /// git's letters: two for the worktree, index then worktree (`M `, ` M`,
    /// `??`), one for a revision (`M`, `A`, `D`, `R`, `C`).
    pub status: String,
    /// The file, relative to the worktree's root.
    pub path: String,
    /// The file a rename or copy came from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
}

/// A file changed over the branch a worktree goes back to.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BranchFile {
    #[serde(flatten)]
    pub change: FileChange,
    /// How many lines were added and removed; none where they cannot be
    /// counted, as those of a binary file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lines: Option<LineCounts>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct LineCounts {
    pub added: u64,
    pub removed: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DiffLine {
    pub kind: DiffKind,
    pub text: String,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffKind {
    /// The file's name.
    File,
    /// A hunk's header.
    Hunk,
    Added,
    Removed,
    Context,
}

/// A commit, or a jj change.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Commit {
    /// What names it: a commit hash, or a jj change ID.
    pub id: String,
    /// `id` as short as it is shown.
    pub short: String,
    /// The first line of its description; empty with none.
    pub subject: String,
    /// How long ago, as git or jj words it.
    pub when: String,
    /// The commit hash, as its children name it among their parents.
    pub node: String,
    /// The parents' commit hashes, the first parent first.
    pub parents: Vec<String>,
    /// It is what is being worked on.
    #[serde(default)]
    pub current: bool,
    #[serde(default)]
    pub empty: bool,
    #[serde(default)]
    pub conflict: bool,
    /// The trunk it goes back to already holds it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub landed: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bookmarks: Vec<String>,
}

/// A revision named, with its whole description.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Revision {
    pub id: String,
    pub short: String,
    pub description: String,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_sight_names_the_folders_it_lists_and_nothing_when_it_lists_none() {
        let sight = Sight {
            folders: ["/src/api".to_string()].into(),
            repository: None,
            ..Sight::default()
        };

        assert_eq!(
            serde_json::to_value(&sight).unwrap(),
            json!({"folders": ["/src/api"]})
        );
        assert_eq!(
            serde_json::from_value::<Sight>(json!({})).unwrap(),
            Sight::default()
        );
    }

    #[test]
    fn a_workspaces_worktrees_are_asked_for_and_told_by_its_path() {
        let sight = Sight {
            worktrees: ["/src/api".to_string()].into(),
            ..Sight::default()
        };
        let told = |worktrees| WorkChange::Worktrees {
            path: "/src/api".into(),
            worktrees,
        };

        assert_eq!(
            serde_json::to_value(&sight).unwrap(),
            json!({"worktrees": ["/src/api"]})
        );
        assert_eq!(
            serde_json::to_value(told(Some(vec!["/src/api-wt/fix".into()]))).unwrap(),
            json!({"part": "worktrees", "path": "/src/api", "worktrees": ["/src/api-wt/fix"]})
        );
        assert_eq!(
            serde_json::to_value(told(None)).unwrap(),
            json!({"part": "worktrees", "path": "/src/api"})
        );
    }

    #[test]
    fn a_sight_names_what_extensions_add_to_and_the_kind_of_client_it_is() {
        let sight = Sight {
            subjects: [Subject::Machine].into(),
            client: Some(ClientKind::new("web")),
            ..Sight::default()
        };

        assert_eq!(
            serde_json::to_value(&sight).unwrap(),
            json!({"subjects": [{"kind": "machine"}], "client": "web"})
        );
        assert_eq!(
            serde_json::from_value::<Sight>(json!({})).unwrap(),
            Sight::default()
        );
    }

    #[test]
    fn a_patch_carries_what_an_extension_adds_about_a_subject() {
        let message = WorkMessage::Patch {
            changes: vec![WorkChange::Added {
                extension: "adroit.resources".into(),
                subject: Subject::Machine,
                contributions: vec![],
            }],
        };

        assert_eq!(
            serde_json::to_value(&message).unwrap(),
            json!({"op": "patch", "changes": [{"part": "added", "extension": "adroit.resources", "subject": {"kind": "machine"}, "contributions": []}]})
        );
    }

    #[test]
    fn a_patch_carries_a_folder_by_its_path_and_leaves_one_out_once_it_is_not_shown() {
        let message = WorkMessage::Patch {
            changes: vec![
                WorkChange::Folder {
                    path: "/src/api".into(),
                    folder: Some(Folder::Listed {
                        entries: vec![Entry {
                            name: "src".into(),
                            directory: true,
                        }],
                        truncated: false,
                    }),
                },
                WorkChange::Folder {
                    path: "/gone".into(),
                    folder: None,
                },
                WorkChange::Folder {
                    path: "/locked".into(),
                    folder: Some(Folder::Unreadable {
                        reason: "denied".into(),
                    }),
                },
            ],
        };
        let wire = json!({"op": "patch", "changes": [
            {"part": "folder", "path": "/src/api", "folder": {"state": "listed", "entries": [{"name": "src", "directory": true}], "truncated": false}},
            {"part": "folder", "path": "/gone"},
            {"part": "folder", "path": "/locked", "folder": {"state": "unreadable", "reason": "denied"}},
        ]});

        assert_eq!(serde_json::to_value(&message).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<WorkMessage>(wire).unwrap(),
            message
        );
    }

    #[test]
    fn a_sight_looks_into_a_repository_at_its_files_a_diff_or_its_log() {
        let sight = Sight {
            repository: Some(RepositorySight {
                path: "/src/api".into(),
                look: Look::Diff {
                    rev: None,
                    change: FileChange {
                        status: " M".into(),
                        path: "a.rs".into(),
                        from: None,
                    },
                },
            }),
            ..Sight::default()
        };
        assert_eq!(
            serde_json::to_value(&sight).unwrap(),
            json!({"repository": {"path": "/src/api", "look": {
                "at": "diff", "change": {"status": " M", "path": "a.rs"}
            }}})
        );
        assert_eq!(
            serde_json::from_value::<Look>(json!({"at": "files"})).unwrap(),
            Look::Files { rev: None }
        );
        assert_eq!(
            serde_json::from_value::<Look>(json!({"at": "log"})).unwrap(),
            Look::Log
        );
    }

    #[test]
    fn a_branch_tells_its_names_and_each_file_with_the_lines_counted() {
        let change = |path: &str| FileChange {
            status: "M".into(),
            path: path.into(),
            from: None,
        };
        let shown = Shown::Branch {
            names: vec!["fix-login".into()],
            files: vec![
                BranchFile {
                    change: change("a.rs"),
                    lines: Some(LineCounts {
                        added: 3,
                        removed: 1,
                    }),
                },
                BranchFile {
                    change: change("i.png"),
                    lines: None,
                },
            ],
            truncated: false,
        };
        let wire = json!({"state": "branch", "names": ["fix-login"], "files": [
            {"status": "M", "path": "a.rs", "lines": {"added": 3, "removed": 1}},
            {"status": "M", "path": "i.png"}
        ]});

        assert_eq!(serde_json::to_value(&shown).unwrap(), wire);
        assert_eq!(serde_json::from_value::<Shown>(wire).unwrap(), shown);
        assert_eq!(
            serde_json::to_value(Look::BranchDiff {
                change: change("a.rs")
            })
            .unwrap(),
            json!({"at": "branch_diff", "change": {"status": "M", "path": "a.rs"}})
        );
    }

    #[test]
    fn a_patch_carries_the_repository_as_read_and_none_once_it_is_not_looked_into() {
        let message = WorkMessage::Patch {
            changes: vec![
                WorkChange::Repository {
                    repository: Some(Box::new(Repository {
                        path: "/src/api/web".into(),
                        look: Look::Log,
                        root: Some("/src/api".into()),
                        vcs: Some("jj".into()),
                        revision: None,
                        shown: Shown::Diff {
                            lines: vec![DiffLine {
                                kind: DiffKind::Added,
                                text: "+x".into(),
                            }],
                        },
                    })),
                },
                WorkChange::Repository { repository: None },
            ],
        };
        assert_eq!(
            serde_json::to_value(&message).unwrap(),
            json!({"op": "patch", "changes": [
                {"part": "repository", "repository": {
                    "path": "/src/api/web", "look": {"at": "log"}, "root": "/src/api", "vcs": "jj",
                    "shown": {"state": "diff", "lines": [{"kind": "added", "text": "+x"}]}
                }},
                {"part": "repository"}
            ]})
        );
    }
}
