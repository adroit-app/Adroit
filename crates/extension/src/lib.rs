//! Adroit's extension protocol, as hosts and extension authors share it: the
//! manifest an extension comes with, and the JSON-RPC 2.0 messages a host and
//! an extension exchange over the extension's standard input and output, and
//! the extension's side of that exchange.

pub mod agents;
pub mod editor;
pub mod manifest;
pub mod repositories;
pub mod rpc;
pub mod sdk;
pub mod vcs;

pub use manifest::*;
pub use rpc::*;
pub use sdk::*;
