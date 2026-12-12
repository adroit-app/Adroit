//! The `host` stream: a request the Chat's page makes of its host, answered
//! by the machine the session runs on.
//!
//! A client opens the stream for one request, and the server answers once
//! and ends it. The request is named, with its arguments, as
//! `@adroit-app/chat-core/host` sends them; their shapes are adroit-chat's
//! and are not typed here.

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct HostRequest {
    pub command: String,
    #[serde(default)]
    pub args: Value,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum HostReply {
    Answered { value: Value },
    Refused { reason: String },
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_window_names_the_request_and_carries_its_arguments_untyped() {
        let asked = json!({"command": "complete_path", "args": {"root": "/work", "query": "sr"}});
        assert_eq!(
            serde_json::from_value::<HostRequest>(asked).unwrap(),
            HostRequest {
                command: "complete_path".into(),
                args: json!({"root": "/work", "query": "sr"}),
            }
        );
    }

    #[test]
    fn a_request_with_no_arguments_reads_as_one_with_none() {
        assert_eq!(
            serde_json::from_value::<HostRequest>(json!({"command": "image_actions"})).unwrap(),
            HostRequest {
                command: "image_actions".into(),
                args: Value::Null,
            }
        );
    }

    #[test]
    fn the_machine_answers_with_the_value_or_why_it_refused() {
        assert_eq!(
            serde_json::to_value(HostReply::Answered {
                value: json!(["/work/a.ts"]),
            })
            .unwrap(),
            json!({"op": "answered", "value": ["/work/a.ts"]})
        );
        assert_eq!(
            serde_json::to_value(HostReply::Refused {
                reason: "no".into(),
            })
            .unwrap(),
            json!({"op": "refused", "reason": "no"})
        );
    }
}
