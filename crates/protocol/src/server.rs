//! The `server` stream: which program the machine runs, and restarting it
//! or its terminal host.
//!
//! A client opens the stream for one request, and the server answers once
//! and ends it.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ServerRequest {
    /// Which program runs, and whether it runs as the user's service.
    About,
    /// Starts the server again, on the program installed now. Sessions and
    /// terminals go on.
    Restart,
    /// Stops the terminal host, ending every terminal it holds, and starts
    /// it again from the program the server runs.
    RestartTerminalHost,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ServerReply {
    About {
        /// The version of the program that runs.
        version: String,
        /// Whether it runs as the user's service, which starts it again.
        service: bool,
        /// When the program was built, in seconds since the epoch, for a
        /// window built with it to tell whether the server is older; none
        /// for a build that was not stamped.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        built: Option<u64>,
        /// Whether the program installed now is another than the one that
        /// runs, so that a restart runs it; none when that cannot be told.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        replaced: Option<bool>,
    },
    /// Sent before the server closes every link and starts again.
    Restarting,
    TerminalHostRestarted,
    Refused {
        reason: String,
    },
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_window_asks_what_runs_and_to_restart_it() {
        assert_eq!(
            serde_json::to_value(ServerRequest::About).unwrap(),
            json!({"op": "about"})
        );
        assert_eq!(
            serde_json::from_value::<ServerRequest>(json!({"op": "restart"})).unwrap(),
            ServerRequest::Restart
        );
        let about = ServerReply::About {
            version: "0.4.0".into(),
            service: true,
            built: None,
            replaced: None,
        };
        assert_eq!(
            serde_json::to_value(&about).unwrap(),
            json!({"op": "about", "version": "0.4.0", "service": true})
        );
        let stamped = ServerReply::About {
            version: "0.4.0".into(),
            service: true,
            built: Some(1_797_550_000),
            replaced: Some(true),
        };
        assert_eq!(
            serde_json::to_value(&stamped).unwrap(),
            json!({
                "op": "about",
                "version": "0.4.0",
                "service": true,
                "built": 1_797_550_000,
                "replaced": true,
            })
        );
        assert_eq!(
            serde_json::to_value(ServerReply::Restarting).unwrap(),
            json!({"op": "restarting"})
        );
    }

    #[test]
    fn a_window_asks_to_restart_the_terminal_host() {
        assert_eq!(
            serde_json::from_value::<ServerRequest>(json!({"op": "restart_terminal_host"}))
                .unwrap(),
            ServerRequest::RestartTerminalHost
        );
        assert_eq!(
            serde_json::to_value(ServerReply::TerminalHostRestarted).unwrap(),
            json!({"op": "terminal_host_restarted"})
        );
    }
}
