//! The task plan a conversation records through Adroit's own tools.

use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    #[default]
    Pending,
    InProgress,
    Completed,
    Blocked,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Task {
    pub id: String,
    pub parent: Option<String>,
    pub title: String,
    pub status: Status,
    pub weight: f64,
    pub description: Option<String>,
    pub note: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
pub enum Op {
    Add {
        id: String,
        #[serde(default)]
        parent: Option<String>,
        title: String,
        #[serde(default)]
        status: Option<Status>,
        #[serde(default)]
        weight: Option<f64>,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        note: Option<String>,
    },
    Update {
        id: String,
        #[serde(default)]
        title: Option<String>,
        #[serde(default)]
        status: Option<Status>,
        #[serde(default)]
        weight: Option<f64>,
        #[serde(default)]
        description: Option<String>,
        #[serde(default)]
        note: Option<String>,
    },
    Remove {
        id: String,
    },
}

impl Op {
    pub fn id(&self) -> &str {
        match self {
            Self::Add { id, .. } | Self::Update { id, .. } | Self::Remove { id } => id,
        }
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Entry {
    pub at_ms: u64,
    pub ops: Vec<Op>,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Progress {
    pub pending: f64,
    pub in_progress: f64,
    pub completed: f64,
    pub blocked: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Revision {
    pub at_ms: u64,
    pub task: String,
    pub title: String,
    pub from: Option<Status>,
    pub to: Status,
    pub weight: f64,
    pub description: Option<String>,
    pub note: Option<String>,
    pub before: f64,
    pub after: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Tree {
    pub task: Task,
    pub status: Status,
    pub progress: Progress,
    pub leaves: usize,
    pub leaves_done: usize,
    pub started_ms: u64,
    pub ended_ms: Option<u64>,
    pub history: Vec<Revision>,
    pub children: Vec<Tree>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Report {
    pub trees: Vec<Tree>,
    pub refused: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
    Read { session: String },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Reply {
    Timeline { trees: Vec<Tree> },
    Refused { reason: String },
}
