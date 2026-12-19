//! The sessions a machine runs: starting each in a session host of its own,
//! keeping its record, the images its prompts hold and the copies of the
//! program its hosts run from, and reaching a running one through its host.

pub mod archive;
pub mod blobs;
mod codes;
mod folders;
pub mod hosts;
mod labels;
mod process;
pub mod profiles;
mod refusal;
pub mod relay;
pub mod sessions;
pub mod startup;
pub mod surroundings;
mod views;
mod workspace;
pub mod worktrees;
