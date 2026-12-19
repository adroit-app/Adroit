//! The `editing` stream: opening a file in one of the editors a machine has,
//! in a terminal, and the copies of other machines' files being written there.
//!
//! The window is what links the two machines: it hands over the text of a
//! file of another machine, and carries each save back to it.

use serde::{Deserialize, Serialize};

use crate::terminals::Terminal;

/// A client opens the stream for one request, and the server answers once and
/// ends it; or for a watch, which it answers each time the copies change.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum EditingRequest {
    /// The editors whose programs the machine has.
    Editors,
    /// Opens `file` in `editor`, named by the extension that provides it.
    Open {
        editor: String,
        file: Edited,
        cols: u16,
        rows: u16,
    },
    /// The copies of other machines' files, then again each time they change,
    /// until the client ends the stream.
    Watch,
    /// The text of the copy written in `terminal` as it was last saved.
    Read { terminal: String },
    /// The file the copy in `terminal` is of holds the version `version` of
    /// it now.
    Carried { terminal: String, version: String },
    /// Lets the copy in `terminal`, whose editor has ended, go unsaved.
    Discard { terminal: String },
}

/// The file an editor opens.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "on", rename_all = "snake_case")]
pub enum Edited {
    /// A file of the machine the editor runs on, opened where it is.
    Here { path: String },
    /// A file of another machine, called `machine` by the window, which holds
    /// `text`: the editor opens a copy.
    Elsewhere {
        machine: String,
        path: String,
        text: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum EditingReply {
    /// The editors offered, the one to take first when the user chose none
    /// first.
    Editors {
        editors: Vec<Editor>,
    },
    Opened {
        terminal: Box<Terminal>,
    },
    Copies {
        copies: Vec<Copy>,
    },
    Text {
        text: String,
        version: String,
        /// The version last carried to the file.
        carried: String,
    },
    Done,
    /// The request was not carried out, and why, in words for the user.
    Refused {
        reason: String,
    },
}

/// An editor the machine has.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Editor {
    /// The extension that provides it.
    pub id: String,
    pub name: String,
}

/// A copy of another machine's file being written in an editor.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Copy {
    /// The terminal its editor runs in.
    pub terminal: String,
    /// The machine the file is on, as the window called it.
    pub machine: String,
    pub path: String,
    /// The version the file is known to hold there.
    pub carried: String,
    /// The version last saved here; carrying is done once it is `carried`.
    pub saved: String,
    /// Whether the editor still runs.
    pub running: bool,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_file_is_opened_where_it_is_or_handed_over_with_its_text() {
        let wire = json!({"op": "open", "editor": "adroit.helix", "cols": 80, "rows": 24,
            "file": {"on": "elsewhere", "machine": "m1", "path": "/w/a.rs", "text": "fn a() {}"}});
        let request: EditingRequest = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(request).unwrap(), wire);

        assert_eq!(
            serde_json::to_value(Edited::Here {
                path: "/w/a.rs".into()
            })
            .unwrap(),
            json!({"on": "here", "path": "/w/a.rs"})
        );
    }

    #[test]
    fn a_copy_says_what_is_saved_here_and_what_is_carried_back() {
        let wire = json!({"op": "copies", "copies": [{"terminal": "t1", "machine": "m1",
            "path": "/w/a.rs", "carried": "v1", "saved": "v2", "running": true}]});
        let reply: EditingReply = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(reply).unwrap(), wire);
    }
}
