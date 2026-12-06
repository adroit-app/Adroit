//! What Adroit carries over Adroit Link besides ACP and MCP: the envelope
//! a session's ACP messages travel in; the session list, terminal list,
//! work, file and blob streams; and what extensions add to a window. ACP and
//! MCP stay JSON and are never typed here, and neither are the felis frames a
//! terminal's stream carries.

pub mod blob;
pub mod extension;
pub mod file;
pub mod github;
pub mod pairing;
pub mod session;
pub mod sessions;
pub mod terminals;
pub mod work;
