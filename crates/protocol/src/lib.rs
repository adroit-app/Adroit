//! What Adroit carries over Adroit Link besides ACP and MCP: the envelope
//! a session's ACP messages travel in; the session list, terminal list,
//! work, file blob, chat host and server streams; and what extensions add
//! to a window. ACP and MCP stay JSON and are never typed here, and neither
//! are the felis frames a terminal's stream carries.

pub mod blob;
pub mod delegation;
pub mod editing;
pub mod environments;
pub mod extension;
pub mod file;
pub mod host;
pub mod metrics;
pub mod pairing;
pub mod place;
pub mod profiles;
pub mod relay;
pub mod server;
pub mod session;
pub mod sessions;
pub mod site;
pub mod terminals;
pub mod timeline;
pub mod work;
