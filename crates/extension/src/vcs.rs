//! What a provider of version control is asked, and answers: the requests
//! and answers of `provide` for the kind [`KIND`].

use adroit_protocol::sessions::Fetched;
use adroit_protocol::work::{Look, Revision, Shown};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The kind of provider this vocabulary is for, and the permission an
/// extension declares to ask its host about a repository.
pub const KIND: &str = "vcs";

/// What the core asks a provider of version control.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "call", rename_all = "snake_case")]
pub enum Request {
    /// The worktree holding the absolute `path`, if this version control
    /// keeps it; answered with [`Rooted`] or `null`.
    Root { path: String },
    /// An opaque identity shared by the worktrees of the repository at `path`;
    /// answered with a string, for comparison without interpreting it.
    Identify { path: String },
    /// What `look` shows of the worktree at `root`; answered with [`Read`].
    Read { root: String, look: Look },
    /// The files of the worktree at `root`; answered with [`Files`].
    Files { root: String },
    /// The remotes of the repository the worktree at `root` belongs to;
    /// answered with a list of [`Remote`].
    Remotes { root: String },
    /// The branches the worktree at `root` is on: git's checked out one, or
    /// jj's bookmarks nearest what is being worked on; answered with a list
    /// of names.
    Branches { root: String },
    /// The future worktree folder, without creating or reserving it;
    /// answered with [`Planned`].
    PlanWorktree {
        path: String,
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<Fetched>,
    },
    /// Makes a worktree named `name` of the repository the folder `path`
    /// belongs to, once links in it are followed, on what `from` names, or
    /// else from what is being worked on there; answered with [`Made`].
    CreateWorktree {
        path: String,
        name: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<Fetched>,
    },
    /// Takes back the worktree a [`Made`] named, handed `worktree` as it
    /// was; answered with `null`.
    RemoveWorktree { worktree: Value },
    /// The roots of the worktrees linked to the one at `root`, the main one
    /// left out; answered with a list of absolute paths. Asked often, so it
    /// is to be cheap.
    Worktrees { root: String },
    /// Deletes the worktree at `root` with what is not committed in it,
    /// keeping its branch and commits; the main one is refused. Answered with
    /// `null`.
    DeleteWorktree { root: String },
}

/// The worktree holding a path.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rooted {
    /// Its root, absolute.
    pub root: String,
    /// The version control's name, as a window shows it: `git`, `jj`.
    pub vcs: String,
}

/// What a look shows, and the revision whose files it lists.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Read {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub revision: Option<Revision>,
    pub shown: Shown,
}

/// The files of a worktree, relative to its root.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Files {
    pub paths: Vec<String>,
    /// More were there than were listed.
    #[serde(default)]
    pub truncated: bool,
}

/// A remote of a repository.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Remote {
    pub name: String,
    pub url: String,
}

/// The repository a folder lies in, as the provider of version control
/// keeping it tells: the answer to an extension's `repository`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Repository {
    /// The root of the worktree holding the folder, absolute.
    pub root: String,
    /// The version control's name.
    pub vcs: String,
    pub remotes: Vec<Remote>,
    /// The branches its worktree is on, as [`Request::Branches`] answers.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub branches: Vec<String>,
}

/// The folder a worktree would use now; the name is not reserved.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Planned {
    pub path: String,
}

/// A worktree made.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Made {
    /// Its root, absolute.
    pub path: String,
    /// What the provider needs to take it back, kept by the core.
    pub worktree: Value,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_request_names_its_call_beside_what_it_is_about() {
        let read = Request::Read {
            root: "/w".into(),
            look: Look::Log,
        };

        assert_eq!(
            serde_json::to_value(&read).unwrap(),
            json!({"call": "read", "root": "/w", "look": {"at": "log"}})
        );
        assert_eq!(
            serde_json::from_value::<Request>(
                json!({"call": "create_worktree", "path": "/w", "name": "fix"})
            )
            .unwrap(),
            Request::CreateWorktree {
                path: "/w".into(),
                name: "fix".into(),
                from: None,
            }
        );
    }

    #[test]
    fn a_read_says_what_it_shows_and_of_which_revision() {
        let read: Read = serde_json::from_value(json!({"shown": {"state": "none"}})).unwrap();

        assert_eq!(
            read,
            Read {
                revision: None,
                shown: Shown::None,
            }
        );
    }
    #[test]
    fn a_worktree_plan_names_the_same_source_and_base_without_a_made_handle() {
        let wire = json!({"call":"plan_worktree", "path":"/repo", "name":"fix", "from":{"kind":"branch", "remote":"origin", "branch":"topic"}});
        let request: Request = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(request).unwrap(), wire);
        assert_eq!(
            serde_json::to_value(Planned {
                path: "/future/topic".into()
            })
            .unwrap(),
            json!({"path":"/future/topic"})
        );
    }

    #[test]
    fn a_repository_names_the_branches_its_worktree_is_on_and_none_when_left_out() {
        let wire = json!({"call":"branches", "root":"/repo"});
        let request: Request = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(request).unwrap(), wire);

        let older: Repository =
            serde_json::from_value(json!({"root":"/repo", "vcs":"git", "remotes":[]})).unwrap();
        assert!(older.branches.is_empty());
    }
}
