//! The MCP server Adroit gives each session's agent. Through its tools an
//! agent sees the machine's sessions, starts one, prompts one, reads what one
//! said, and stops one; what carries those out is the caller's, behind
//! [`Adroit`].

mod conversation;
mod edited;
mod family;
mod serve;
mod terminals;
mod tools;

pub use conversation::*;
pub use family::*;
pub use serve::*;
pub use terminals::TerminalTools;
pub use tools::*;
