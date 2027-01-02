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
    /// Where the frame a web page tab runs in is served, for a window whose
    /// page is at `origin` to show.
    Sites { origin: String },
    /// Whether a browser on another device can show web pages, as it stands
    /// on the machine now.
    SitesAccess,
    /// Lets browsers on other devices show web pages, or no longer.
    SetSitesAccess { on: bool },
}

/// Whether a browser on another device reaches the frames web pages are shown
/// in, where this machine's server serves its page.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct SitesAccess {
    /// Whether the machine gives them an address, whoever had it do so.
    pub on: bool,
    /// That address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub address: Option<String>,
    /// Whether it was turned on here, and so can be turned off here.
    pub made_here: bool,
    /// The address the machine's settings give instead, which is then the one
    /// used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub given: Option<String>,
    /// What stands in the way, or what to know of how it stands.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub advice: Option<Advice>,
}

/// Something to tell the user, and what they can do about it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Advice {
    pub text: String,
    /// A command that helps, to run on the machine.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<String>,
    /// A page that helps.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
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
    /// The port of the machine's loopback, and the address the machine's
    /// settings give for browsers elsewhere.
    Sites {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        port: Option<u16>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        address: Option<String>,
    },
    /// How it stands, also after a change that could not be made.
    SitesAccess(SitesAccess),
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
    fn a_window_asks_where_the_frames_of_web_pages_are() {
        assert_eq!(
            serde_json::from_value::<ServerRequest>(
                json!({"op": "sites", "origin": "https://studio.example"})
            )
            .unwrap(),
            ServerRequest::Sites {
                origin: "https://studio.example".into()
            }
        );
        let sites = ServerReply::Sites {
            port: Some(7415),
            address: None,
        };
        assert_eq!(
            serde_json::to_value(&sites).unwrap(),
            json!({"op": "sites", "port": 7415})
        );
    }

    #[test]
    fn a_window_turns_web_pages_on_for_browsers_elsewhere() {
        assert_eq!(
            serde_json::from_value::<ServerRequest>(json!({"op": "sites_access"})).unwrap(),
            ServerRequest::SitesAccess
        );
        assert_eq!(
            serde_json::from_value::<ServerRequest>(json!({"op": "set_sites_access", "on": true}))
                .unwrap(),
            ServerRequest::SetSitesAccess { on: true }
        );
        let refused = ServerReply::SitesAccess(SitesAccess {
            advice: Some(Advice {
                text: "It is not running".into(),
                ..Default::default()
            }),
            ..Default::default()
        });
        assert_eq!(
            serde_json::to_value(&refused).unwrap(),
            json!({
                "op": "sites_access",
                "on": false,
                "made_here": false,
                "advice": {"text": "It is not running"},
            })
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
