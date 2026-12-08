//! Private controls between a session relay and a host, never sent over Link.

use super::SessionRequest;
use serde::{Deserialize, Serialize};

pub const VERSION: u32 = 1;
/// A private reply starts with a record separator; ordinary JSON envelopes do not.
pub const CONTROL: u8 = 0x1e;
/// Room around a complete client envelope for its private forwarding fields.
pub const OVERHEAD: usize = 256;

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "op")]
pub enum Request {
    #[serde(rename = "host_attach")]
    Attach { version: u32 },
    #[serde(rename = "host_forward")]
    Forward {
        delivery: u64,
        request: SessionRequest,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "op")]
pub enum Reply {
    #[serde(rename = "host_attached")]
    Attached { version: u32, max_entry: u64 },
    #[serde(rename = "host_accepted")]
    Accepted { delivery: u64 },
}

/// A private reply, separate from ordinary newline-delimited session envelopes.
pub fn reply_line(reply: &Reply) -> serde_json::Result<Vec<u8>> {
    let mut line = vec![CONTROL];
    line.extend(super::line(reply)?);
    Ok(line)
}
