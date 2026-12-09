//! A presentation group, separate from a session or terminal's repository.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ScratchPlace {
    pub root: String,
    pub directory: String,
    pub temporary: bool,
}
