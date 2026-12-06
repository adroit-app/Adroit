//! The `file` stream: the machine's folders and files as a client looks
//! through them, one request and its answer per stream.

use serde::{Deserialize, Serialize};

/// What a client asks on a `file` stream. Paths are absolute on the machine.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum FileRequest {
    /// What lies in the folder `path`, or in the user's home folder with no
    /// path.
    List {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        /// Lists the entries whose names start with a dot too.
        #[serde(default)]
        hidden: bool,
    },
}

/// One thing in a listed folder.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub name: String,
    /// A folder, or a link to one.
    pub directory: bool,
}

/// What the machine answers on a `file` stream.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum FileReply {
    /// The folder listed, folders first and then by name.
    Listed {
        /// The folder, absolute and with no `.` or `..` in it.
        path: String,
        /// The folder it lies in; none for the root.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        parent: Option<String>,
        entries: Vec<Entry>,
        /// More lay in the folder than were listed.
        truncated: bool,
    },
    Refused {
        reason: String,
    },
}

/// The most entries one listing carries.
pub const MAX_ENTRIES: usize = 2000;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_listing_with_no_path_asks_for_the_home_folder() {
        let request: FileRequest = serde_json::from_value(json!({"op": "list"})).unwrap();

        assert_eq!(
            request,
            FileRequest::List {
                path: None,
                hidden: false
            }
        );
    }

    #[test]
    fn a_listing_names_its_folder_its_parent_and_its_entries() {
        let reply = FileReply::Listed {
            path: "/src/api".into(),
            parent: Some("/src".into()),
            entries: vec![Entry {
                name: "docs".into(),
                directory: true,
            }],
            truncated: false,
        };

        assert_eq!(
            serde_json::to_value(&reply).unwrap(),
            json!({
                "op": "listed",
                "path": "/src/api",
                "parent": "/src",
                "entries": [{"name": "docs", "directory": true}],
                "truncated": false
            })
        );
    }
}
