//! The machine's named launch profiles, edited by an admitted window.
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Profile {
    pub id: String,
    /// The machine's profile definition, before resolving account paths.
    pub definition: Value,
    /// The resolved launch context used for account operations.
    pub revision: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Catalog {
    pub revision: String,
    pub default_profile: Option<String>,
    pub profiles: Vec<Profile>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Edit {
    Save { id: String, definition: Value },
    Remove { id: String },
    Default { profile: Option<String> },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ProfilesRequest {
    List,
    Edit {
        revision: String,
        change: Edit,
    },
    Status {
        profile: String,
        revision: String,
    },
    Login {
        profile: String,
        revision: String,
        cols: u16,
        rows: u16,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ProfilesReply {
    Listed {
        catalog: Catalog,
    },
    Status {
        profile: String,
        status: Value,
    },
    Login {
        terminal: crate::terminals::Terminal,
    },
    Refused {
        reason: String,
    },
}
