//! Runs Adroit's extensions: starts each the user turned on, tells it what
//! windows look at, keeps what it adds, and runs it again when it ends.

mod added;
mod host;
mod repositories;
mod run;
mod vcs;

pub use added::*;
pub use host::*;
pub use vcs::*;
