//! What the sessions of one environment need to know of the machine around
//! them: the variables set in the environment, and the other environments,
//! whose sessions may hold the same agent's records.

use std::path::PathBuf;

use crate::sessions::Sessions;

pub trait Surroundings: Send + Sync {
    /// The variables set for everything that runs in the environment, read
    /// again at each start.
    fn variables(&self) -> Result<Vec<(String, String)>, String>;

    /// The machine's other environments, each by the name the user knows it
    /// by.
    fn others(&self) -> Vec<(String, Sessions)>;

    /// A folder every environment of the machine shares, where an agent's
    /// record is claimed while one of them starts to continue it.
    fn claims(&self) -> PathBuf;
}
