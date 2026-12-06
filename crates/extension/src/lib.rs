//! Adroit's extension protocol, as hosts and extension authors share it: the
//! manifest an extension comes with, and the JSON-RPC 2.0 messages a host and
//! an extension exchange over the extension's standard input and output.

pub mod manifest;
pub mod rpc;

pub use manifest::*;
pub use rpc::*;
