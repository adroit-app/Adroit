//! The `server` stream: which program the machine runs, and restarting it.
//!
//! A client opens the stream for one request, and the server answers once
//! and ends it.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ServerRequest {
    /// Which program runs, and whether it runs as the user's service.
    About,
    /// Ends the server for its service manager to start it again, on the
    /// program installed now. Sessions and terminals go on.
    Restart,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum ServerReply {
    About {
        /// The version of the program that runs.
        version: String,
        /// Whether it runs as the user's service, which starts it again.
        service: bool,
    },
    /// The server ends once this is sent, and the link with it: it may end
    /// before this arrives.
    Restarting,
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
        };
        assert_eq!(
            serde_json::to_value(&about).unwrap(),
            json!({"op": "about", "version": "0.4.0", "service": true})
        );
        assert_eq!(
            serde_json::to_value(ServerReply::Restarting).unwrap(),
            json!({"op": "restarting"})
        );
    }
}
