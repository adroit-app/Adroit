//! What a provider of an editor is asked, and answers: the requests and
//! answers of `provide` for the kind [`KIND`].

use serde::{Deserialize, Serialize};

/// The kind of provider this vocabulary is for.
pub const KIND: &str = "editor";

/// What the core asks a provider of an editor.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "call", rename_all = "snake_case")]
pub enum Request {
    /// The editor it has to offer; answered with [`Offered`], or `null` when
    /// there is none.
    Offer,
    /// How the editor is run on the file at the absolute `path`; answered
    /// with [`Opened`].
    Open { path: String },
}

/// An editor, offered while its program is found.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Offered {
    /// What the user calls it.
    pub name: String,
    /// The program it runs, by name or absolute path.
    pub program: String,
}

/// What runs the editor in a terminal, until the user leaves it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Opened {
    pub command: Vec<String>,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn an_editor_is_asked_what_it_is_and_how_it_opens_a_file() {
        assert_eq!(
            serde_json::to_value(Request::Offer).unwrap(),
            json!({"call": "offer"})
        );
        assert_eq!(
            serde_json::to_value(Request::Open {
                path: "/w/a.rs".into()
            })
            .unwrap(),
            json!({"call": "open", "path": "/w/a.rs"})
        );
    }
}
