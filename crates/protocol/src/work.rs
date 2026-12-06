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

use crate::file::Entry;

/// What a window looks at.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sight {
    /// The folders whose entries it lists, by absolute path. The machine
    /// reads at most [`MAX_FOLDERS`] of them, the first by path.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub folders: BTreeSet<String>,
}

/// The most folders one sight lists.
pub const MAX_FOLDERS: usize = 64;

/// What the machine sends on a `work` stream.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum WorkMessage {
    /// What changed since the last message, in no particular order.
    Patch { changes: Vec<WorkChange> },
}

/// One change to what a window shows.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "part", rename_all = "snake_case")]
pub enum WorkChange {
    /// A folder as it is now, or none once the sight no longer lists it.
    Folder {
        path: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        folder: Option<Folder>,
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

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_sight_names_the_folders_it_lists_and_nothing_when_it_lists_none() {
        let sight = Sight {
            folders: ["/src/api".to_string()].into(),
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
}
