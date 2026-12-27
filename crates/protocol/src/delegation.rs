//! Correspondence between stable conversations, independent of their hosts.

use serde::{Deserialize, Serialize};

pub mod imported;

/// The sender or recipient as it was named when the message was recorded.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Party {
    pub code: String,
    pub session: String,
    pub name: Option<String>,
    pub cwd: String,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    #[default]
    Message,
    Request,
    Relayed,
    /// What the machine tells a parent of its child.
    Notice,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Handling {
    Message,
    Work,
    Information,
    UserWords,
    /// Said by the conversation's parent, whose words count as the user's.
    Parent,
    Notice,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Requester {
    pub sender: Party,
    pub allowed: bool,
    pub choice: Option<bool>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Draft {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub relay: Option<crate::relay::Relayed>,
    #[serde(default)]
    pub kind: Kind,
    pub id: String,
    pub sender: Party,
    pub recipient: Party,
    pub body: String,
    pub at: u64,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Delivery {
    Pending,
    Sending {
        host: String,
        at: u64,
    },
    Accepted {
        host: String,
        at: u64,
        native_message: Option<String>,
    },
    Failed {
        host: String,
        at: u64,
        reason: String,
    },
    Uncertain {
        host: String,
        at: u64,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Message {
    pub sequence: u64,
    #[serde(flatten)]
    pub draft: Draft,
    pub delivery: Delivery,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handling: Option<Handling>,
}

/// A window reads both ends of a conversation's correspondence in pages.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
    Imported {
        session: String,
        #[serde(default)]
        after: u64,
    },
    List {
        session: String,
        #[serde(default)]
        after: u64,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Reply {
    Messages {
        messages: Vec<Message>,
        next: Option<u64>,
        #[serde(default)]
        has_imported: bool,
    },
    Imported {
        records: Vec<imported::Record>,
        next: Option<u64>,
    },
    Refused {
        reason: String,
    },
}

/// Enqueue-time policy snapshot; actual handling is decided at handover.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Asked {
    pub sent: String,
    pub taken_up: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub enabled: bool,
    pub requests: bool,
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            enabled: true,
            requests: true,
        }
    }
}

#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Key {
    Enabled,
    Requests,
}

impl Key {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Enabled => "enabled",
            Self::Requests => "requests",
        }
    }
}

#[derive(serde::Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum PolicyRequest {
    Read {
        session: String,
    },
    Grant {
        session: String,
        sender: String,
        allowed: Option<bool>,
    },
    /// Has the session answer to `parent`, or to the user alone.
    Parent {
        session: String,
        parent: Option<String>,
    },
    Configure {
        session: String,
        key: Key,
        value: bool,
    },
}

#[derive(serde::Serialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum PolicyReply {
    Policy {
        settings: Settings,
        opened_by: Option<Party>,
        parent: Option<Party>,
        requesters: Vec<Requester>,
    },
    Refused {
        reason: String,
    },
}
