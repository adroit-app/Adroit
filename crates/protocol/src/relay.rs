//! Proposed user words and the window's retained decision about them.

use crate::delegation::Party;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Relayed {
    pub proposal: String,
    pub approved_at: u64,
    /// Sent without review because the words repeat a direct user prompt.
    #[serde(default, skip_serializing_if = "is_false")]
    pub quoted: bool,
}

fn is_false(value: &bool) -> bool {
    !value
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Proposal {
    pub sequence: u64,
    pub id: String,
    pub proposer: Party,
    pub recipients: Vec<Party>,
    pub body: String,
    pub at: u64,
    pub decision: Decision,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum Decision {
    Pending,
    Declined {
        at: u64,
    },
    Approved {
        at: u64,
        selected: Vec<String>,
        sent: Vec<String>,
        missed: Vec<Party>,
        #[serde(default, skip_serializing_if = "is_false")]
        quoted: bool,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Proposed {
    pub proposed: String,
    pub to: Vec<Party>,
    /// The correspondence ids already sent, empty while the words await review.
    #[serde(default)]
    pub sent: Vec<String>,
    pub note: String,
}

/// This entrance belongs to admitted windows, never session MCP connections.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Request {
    Count,
    Pending {
        #[serde(default)]
        after: u64,
    },
    List {
        session: String,
        #[serde(default)]
        after: u64,
    },
    Read {
        id: String,
    },
    Approve {
        id: String,
        to: Vec<String>,
    },
    Decline {
        id: String,
    },
    Wrote {
        terminal: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Reply {
    Count {
        pending: u64,
    },
    Proposals {
        proposals: Vec<Proposal>,
        next: Option<u64>,
        pending: u64,
    },
    Proposal {
        proposal: Box<Proposal>,
    },
    Written {
        conversation: Option<String>,
    },
    Refused {
        reason: String,
    },
}
