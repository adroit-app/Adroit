//! Private controls between a session relay and a host, never sent over Link.

use super::SessionRequest;
use serde::{Deserialize, Serialize};

pub const VERSION: u32 = 1;
/// A private reply starts with a record separator; ordinary JSON envelopes do not.
pub const CONTROL: u8 = 0x1e;
/// Room around a complete client envelope for its private forwarding fields.
pub const OVERHEAD: usize = 256;

/// A private pre-acceptance log boundary, persisted beside the host's log.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Opening {
    pub version: u32,
    pub anchor: u64,
    pub bytes: u64,
    pub last: u64,
    pub completed: u64,
    #[serde(default)]
    pub committed: Option<u64>,
}

impl Opening {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.version != 1
            || self.anchor > self.last
            || self.completed > self.last
            || self
                .committed
                .is_some_and(|committed| committed < self.last)
        {
            return Err("the host opening journal does not read");
        }
        Ok(())
    }

    /// Uncommitted entries must not be exposed by an archived reader.
    pub fn visible_bytes(&self, length: usize) -> Result<usize, &'static str> {
        self.validate()?;
        if self.committed.is_some() {
            return Ok(length);
        }
        let bytes =
            usize::try_from(self.bytes).map_err(|_| "the host opening boundary is too large")?;
        if bytes > length {
            return Err("the host opening boundary exceeds its log");
        }
        Ok(bytes)
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "op")]
pub enum Request {
    #[serde(rename = "host_attach")]
    Attach {
        version: u32,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        fence: bool,
    },
    #[serde(rename = "host_fence")]
    Fence { epoch: u64 },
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
    #[serde(rename = "host_pause")]
    Pause { epoch: u64 },
    #[serde(rename = "host_resume")]
    Resume { epoch: u64 },
    #[serde(rename = "host_accepted")]
    Accepted { delivery: u64 },
}

/// A private reply, separate from ordinary newline-delimited session envelopes.
pub fn reply_line(reply: &Reply) -> serde_json::Result<Vec<u8>> {
    let mut line = vec![CONTROL];
    line.extend(super::line(reply)?);
    Ok(line)
}
