//! Correspondence between stable conversations, independent of their hosts.

use serde::{Deserialize, Serialize};

/// The sender or recipient as it was named when the message was recorded.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Party {
    pub code: String,
    pub session: String,
    pub name: Option<String>,
    pub cwd: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Draft {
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
}

/// A window reads both ends of a conversation's correspondence in pages.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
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
    },
    Refused {
        reason: String,
    },
}
