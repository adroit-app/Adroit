//! The data adroit shows, derived without I/O from what Claude Code reports,
//! what adroit's daemon reports of the shells it runs, and what git says
//! about the directories they run in.

mod chord;
mod clone;
mod code;
mod command;
pub mod config;
pub mod daemon;
mod environment;
pub mod files;
pub mod github;
mod inbox;
mod interrupted;
mod key;
mod launch;
pub mod links;
mod metrics;
mod models;
pub mod naming;
mod note;
mod outside;
mod past;
pub mod paths;
mod process;
pub mod profile;
mod relay;
pub mod repository;
mod session;
pub mod subagents;
mod terminal;
#[cfg(any(test, feature = "testing"))]
pub mod testing;
pub mod time;
pub mod timeline;
mod tree;
pub mod usage;

pub use chord::*;
pub use clone::*;
pub use code::*;
pub use command::*;
pub use environment::*;
pub use inbox::*;
pub use interrupted::*;
pub use key::*;
pub use launch::*;
pub use metrics::*;
pub use models::*;
pub use note::*;
pub use outside::*;
pub use past::*;
pub use process::*;
pub use relay::*;
pub use session::*;
pub use terminal::*;
pub use tree::*;
