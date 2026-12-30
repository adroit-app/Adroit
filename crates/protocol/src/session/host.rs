//! Private controls between a session relay and a host, never sent over Link.

use super::SessionRequest;
use serde::{Deserialize, Serialize};

/// The status a host exits with when its agent opens no session until the
/// user signs in, so whoever started it can offer that rather than only say
/// the start failed.
pub const SIGN_IN_REQUIRED: u8 = 77;

pub const VERSION: u32 = 1;
/// A private reply starts with a record separator; ordinary JSON envelopes do not.
pub const CONTROL: u8 = 0x1e;
/// Room around a complete client envelope for its private forwarding fields.
pub const OVERHEAD: usize = 256;

/// A private, durable handoff from one host launch to its replacement.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Sleeping {
    pub version: u32,
    pub session: String,
    pub through: u64,
    pub instance: String,
}

impl Sleeping {
    pub fn validate(&self) -> Result<(), &'static str> {
        if self.version != 1
            || self.session.is_empty()
            || self.session.len() > 1024
            || self.instance.is_empty()
            || self.instance.len() > 128
        {
            return Err("the sleeping host marker does not read");
        }
        Ok(())
    }
}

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
    #[serde(rename = "host_native_tui")]
    NativeTui,
    #[serde(rename = "host_native_tui_commit")]
    CommitNativeTui { epoch: u64 },
    /// Sleep now, whatever the idle timer says: answered with `Slept` just
    /// before the host ends, or with why not. With `after_turn`, sleep once
    /// the turn under way is over, unless a prompt arrives first: answered at
    /// once with `SleepPlanned`, or with why not.
    #[serde(rename = "host_sleep")]
    Sleep {
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        after_turn: bool,
    },
    /// The agent says that the turn under way ends with the user needed:
    /// answered with `AwaitsUser`, or with why not. With `withdrawn` it takes
    /// that back: answered with `AwaitWithdrawn`, but by a host that knows no
    /// taking back with `AwaitsUser`.
    #[serde(rename = "host_await_user")]
    AwaitUser {
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        withdrawn: bool,
    },
    /// Shows the progress a script appends to `file` as a row of the
    /// conversation: answered with `Progress`, or with why not. Sent only to a
    /// host whose `hello` says it does so.
    #[serde(rename = "host_progress")]
    Progress {
        title: String,
        file: std::path::PathBuf,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        total: Option<u64>,
    },
    /// Asks whoever answers the session's questions to allow what `title` says,
    /// as the agent's permission requests ask: answered with `Allowed` once
    /// someone chose, or with why nobody did. Sent only to a host whose `hello`
    /// says it asks.
    #[serde(rename = "host_ask")]
    Ask { title: String, description: String },
    #[serde(rename = "host_attach")]
    Attach {
        version: u32,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        fence: bool,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        handoff: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<u64>,
    },
    #[serde(rename = "host_fence")]
    Fence { epoch: u64 },
    #[serde(rename = "host_parked")]
    Parked { epoch: u64 },
    #[serde(rename = "host_forward")]
    Forward {
        delivery: u64,
        request: SessionRequest,
    },
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "op")]
pub enum Reply {
    #[serde(rename = "host_native_tui_ready")]
    NativeTuiReady { epoch: u64, terminal: NativeCommand },
    #[serde(rename = "host_native_tui_refused")]
    NativeTuiRefused { reason: String },
    #[serde(rename = "host_native_tui_committed")]
    NativeTuiCommitted { epoch: u64 },
    #[serde(rename = "host_slept")]
    Slept,
    #[serde(rename = "host_sleep_planned")]
    SleepPlanned,
    #[serde(rename = "host_sleep_refused")]
    SleepRefused { reason: String },
    #[serde(rename = "host_awaits_user")]
    AwaitsUser,
    #[serde(rename = "host_await_user_withdrawn")]
    AwaitWithdrawn,
    #[serde(rename = "host_await_user_refused")]
    AwaitUserRefused { reason: String },
    #[serde(rename = "host_progress_shown")]
    Progress(Shown),
    #[serde(rename = "host_progress_refused")]
    ProgressRefused { reason: String },
    #[serde(rename = "host_allowed")]
    Allowed { allowed: bool },
    #[serde(rename = "host_ask_refused")]
    AskRefused { reason: String },
    #[serde(rename = "host_attached")]
    Attached {
        version: u32,
        max_entry: u64,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        handoff: bool,
    },
    #[serde(rename = "host_pause")]
    Pause { epoch: u64 },
    #[serde(rename = "host_resume")]
    Resume { epoch: u64 },
    #[serde(rename = "host_park")]
    Park {
        epoch: u64,
        last: u64,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        accepted: Option<u64>,
    },
    #[serde(rename = "host_accepted")]
    Accepted { delivery: u64 },
}

/// The row that shows a script's progress.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Shown {
    pub id: String,
    /// Whether the row was there already, and was changed.
    pub updated: bool,
}

/// An opaque ACP terminal descriptor. Its arguments may contain credentials.
#[derive(Clone, Serialize, Deserialize)]
#[serde(transparent)]
pub struct NativeCommand(pub serde_json::Value);

impl std::fmt::Debug for NativeCommand {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("NativeCommand(<private>)")
    }
}

/// A private reply, separate from ordinary newline-delimited session envelopes.
pub fn reply_line(reply: &Reply) -> serde_json::Result<Vec<u8>> {
    let mut line = vec![CONTROL];
    line.extend(super::line(reply)?);
    Ok(line)
}

#[cfg(test)]
mod sleeping_tests {
    use super::*;

    #[test]
    fn native_descriptors_round_trip_but_their_debug_output_hides_private_values() {
        let value =
            serde_json::json!({"command":"agent","env":[{"name":"TOKEN","value":"private-token"}]});
        let reply = Reply::NativeTuiReady {
            epoch: 7,
            terminal: NativeCommand(value.clone()),
        };
        let encoded = serde_json::to_value(&reply).unwrap();
        assert_eq!(
            encoded,
            serde_json::json!({"op":"host_native_tui_ready","epoch":7,"terminal":value})
        );
        let decoded: Reply = serde_json::from_value(encoded).unwrap();
        assert!(!format!("{decoded:?}").contains("private-token"));
    }

    #[test]
    fn a_sleep_marker_binds_one_host_launch_to_a_checkpoint_position() {
        let saved: Sleeping = serde_json::from_str(
            r#"{"version":1,"session":"native","through":42,"instance":"launch"}"#,
        )
        .unwrap();
        assert!(saved.validate().is_ok());
        for (version, session, instance) in [
            (2, "native".to_owned(), "launch".to_owned()),
            (1, String::new(), "launch".to_owned()),
            (1, "s".repeat(1025), "launch".to_owned()),
            (1, "native".to_owned(), String::new()),
            (1, "native".to_owned(), "h".repeat(129)),
        ] {
            assert!(
                Sleeping {
                    version,
                    session,
                    through: 42,
                    instance
                }
                .validate()
                .is_err()
            );
        }
    }
}
