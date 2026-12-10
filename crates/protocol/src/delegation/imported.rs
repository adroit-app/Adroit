//! Inactive correspondence evidence from an older Adroit store.
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Party {
    pub id: String,
    pub code: String,
    pub agent: String,
    pub name: String,
    pub cwd: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Record {
    pub sequence: u64,
    pub source: String,
    pub key: String,
    pub at: Option<u64>,
    #[serde(flatten)]
    pub content: Content,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Content {
    Opener {
        parent: Party,
        child: Party,
    },
    Message {
        sender: Option<Party>,
        outside: Option<String>,
        recipient: Party,
        message_kind: String,
        body: String,
        delivered: bool,
        delivered_at: Option<u64>,
    },
    Relay {
        proposer: Party,
        recipients: Vec<Party>,
        body: String,
        decision: Option<String>,
        decided_at: Option<u64>,
    },
    Timeline {
        conversation: Party,
        ops: serde_json::Value,
    },
    Grant {
        sender: Party,
        recipient: Party,
        allowed: bool,
    },
}
