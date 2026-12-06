//! What GitHub holds open of a repository: the types the `github` stream
//! carries, and what reading them comes to.

pub use adroit_protocol::github::{
    Check, Checks, Did, FileChange, Image, Item, Label, Listing, Outcome, Place, Post, Pull,
    Review, Thread,
};

/// What came of reading one listing: what is open, or why `gh` could not
/// say.
pub type Read = Result<Vec<Item>, String>;

/// How many pull requests and issues a repository has open.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Counts {
    pub pulls: u64,
    pub issues: u64,
}
