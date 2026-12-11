//! The messages a host and an extension exchange: JSON-RPC 2.0, one message
//! to a line, on the extension's standard input and output.

use adroit_protocol::extension::{Contribution, StartOffer, Subject, View};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::editor::Frame;

/// The version of the extension protocol this crate speaks.
pub const PROTOCOL: &str = "0.1.0";

/// What a host asks of an extension, and is answered.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "method", content = "params", rename_all = "snake_case")]
pub enum HostRequest {
    /// The first message: the protocol the host speaks and the settings the
    /// user gave the extension. Nothing else is sent before its answer.
    Initialize {
        protocol: String,
        #[serde(default)]
        settings: serde_json::Map<String, Value>,
    },
    /// Runs the command `id` the extension declares, about `subject`, with
    /// what the item that offers it gave.
    Command {
        id: String,
        subject: Subject,
        #[serde(default, skip_serializing_if = "Value::is_null")]
        argument: Value,
    },
    /// Asks what it declares it provides as `provider` for `request`, in
    /// the terms of that kind of provider.
    Provide { provider: String, request: Value },
    /// Asks it to let go of what it holds; `exit` follows the answer.
    Shutdown,
}

/// What an extension asks its host, and is answered.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "method", content = "params", rename_all = "snake_case")]
pub enum ExtensionRequest {
    /// The repository the absolute `path` lies in; answered with a
    /// [`crate::vcs::Repository`], or `null` when no version control keeps
    /// it. Only an extension permitted [`crate::vcs::KIND`] is answered.
    Repository { path: String },
}

/// What a host tells an extension, needing no answer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "method", content = "params", rename_all = "snake_case")]
pub enum HostNotification {
    /// A window now looks at `subject`: the extension tells what it adds
    /// about it, and tells again each time that changes.
    Watch { subject: Subject },
    /// No window looks at `subject` any more.
    Unwatch { subject: Subject },
    /// It ends now.
    Exit,
}

/// What an extension tells its host, needing no answer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "method", content = "params", rename_all = "snake_case")]
pub enum ExtensionNotification {
    /// Everything it adds about `subject` now, replacing what it told
    /// before; none takes it all away.
    Update {
        subject: Subject,
        contributions: Vec<Contribution>,
    },
    /// Everything the editor `editor` shows now, as a provider of editors.
    Draw {
        editor: String,
        #[serde(flatten)]
        frame: Frame,
    },
    /// The editor `editor` asks the window for `action`, named as a key
    /// binding names it.
    Act { editor: String, action: String },
    /// The editor `editor` is writing `word`, starting at `column` of its
    /// line, which the window may offer completions of.
    Complete {
        editor: String,
        word: String,
        column: u32,
    },
}

/// The answer to `initialize`.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Initialized {
    /// The protocol the extension speaks, within what its manifest declares.
    pub protocol: String,
}

/// The answer to `command`: what to tell the user, what to show them, and
/// a session to offer them, if anything.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Commanded {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub view: Option<View>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<StartOffer>,
}

/// One line from the other side, sorted by what it is.
#[derive(Clone, Debug, PartialEq)]
pub enum Incoming<R, N> {
    Request {
        id: Value,
        request: R,
    },
    Notification(N),
    /// A request this side cannot carry out, to answer with `error`.
    Refused {
        id: Value,
        error: RpcError,
    },
    Response {
        id: Value,
        outcome: Result<Value, RpcError>,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, thiserror::Error)]
#[error("{message} ({code})")]
pub struct RpcError {
    pub code: i64,
    pub message: String,
}

impl RpcError {
    pub const INVALID_REQUEST: i64 = -32600;
    pub const METHOD_NOT_FOUND: i64 = -32601;
    pub const INVALID_PARAMS: i64 = -32602;
    pub const INTERNAL_ERROR: i64 = -32603;
}

/// `request`, with the id `id`, as a line.
pub fn request_line(id: u64, request: &impl Serialize) -> Vec<u8> {
    let mut message = serde_json::to_value(request).expect("a request serializes");
    message["jsonrpc"] = json!("2.0");
    message["id"] = json!(id);
    line(&message)
}

/// `notification` as a line.
pub fn notification_line(notification: &impl Serialize) -> Vec<u8> {
    let mut message = serde_json::to_value(notification).expect("a notification serializes");
    message["jsonrpc"] = json!("2.0");
    line(&message)
}

/// The answer to the request `id` as a line.
pub fn response_line(id: &Value, outcome: Result<Value, RpcError>) -> Vec<u8> {
    let message = match outcome {
        Ok(result) => json!({"jsonrpc": "2.0", "id": id, "result": result}),
        Err(error) => json!({"jsonrpc": "2.0", "id": id, "error": error}),
    };
    line(&message)
}

fn line(message: &Value) -> Vec<u8> {
    let mut line = serde_json::to_vec(message).expect("JSON serializes");
    line.push(b'\n');
    line
}

/// Reads one line; `None` when it is not JSON-RPC 2.0 or names a method
/// this side does not know.
pub fn read_line<R, N>(line: &[u8]) -> Option<Incoming<R, N>>
where
    R: for<'de> Deserialize<'de> + Methods,
    N: for<'de> Deserialize<'de>,
{
    let mut message: serde_json::Map<String, Value> = serde_json::from_slice(line).ok()?;
    if message.remove("jsonrpc")? != json!("2.0") {
        return None;
    }
    let id = message.remove("id");
    if message.contains_key("method") {
        // Empty params are no params: a method that takes none reads either way.
        if message
            .get("params")
            .is_some_and(|params| params.is_null() || params == &json!({}) || params == &json!([]))
        {
            message.remove("params");
        }
        let call = Value::Object(message);
        return match id {
            Some(id) => Some(match serde_json::from_value(call.clone()) {
                Ok(request) => Incoming::Request { id, request },
                Err(e) => Incoming::Refused {
                    id,
                    error: RpcError {
                        code: if known_method::<R>(&call) {
                            RpcError::INVALID_PARAMS
                        } else {
                            RpcError::METHOD_NOT_FOUND
                        },
                        message: e.to_string(),
                    },
                },
            }),
            None => Some(Incoming::Notification(serde_json::from_value(call).ok()?)),
        };
    }
    let id = id?;
    let outcome = match (message.remove("result"), message.remove("error")) {
        (Some(result), None) => Ok(result),
        (None, Some(error)) => Err(serde_json::from_value(error).ok()?),
        _ => return None,
    };
    Some(Incoming::Response { id, outcome })
}

/// The methods a kind of message holds.
pub trait Methods {
    const METHODS: &'static [&'static str];
}

impl Methods for HostRequest {
    const METHODS: &'static [&'static str] = &["initialize", "command", "provide", "shutdown"];
}

impl Methods for HostNotification {
    const METHODS: &'static [&'static str] = &["watch", "unwatch", "exit"];
}

impl Methods for ExtensionRequest {
    const METHODS: &'static [&'static str] = &["repository"];
}

impl Methods for ExtensionNotification {
    const METHODS: &'static [&'static str] = &["update"];
}

/// Whether `call` names a method `R` has, whatever its params.
fn known_method<R: Methods>(call: &Value) -> bool {
    call["method"]
        .as_str()
        .is_some_and(|method| R::METHODS.contains(&method))
}

#[cfg(test)]
mod tests {
    use adroit_protocol::extension::Tone;

    use super::*;

    fn wire(line: &[u8]) -> Value {
        assert_eq!(line.last(), Some(&b'\n'));
        serde_json::from_slice(line).unwrap()
    }

    #[test]
    fn initialize_names_the_protocol_and_hands_over_the_settings() {
        let line = request_line(
            1,
            &HostRequest::Initialize {
                protocol: PROTOCOL.into(),
                settings: json!({"every": 5}).as_object().unwrap().clone(),
            },
        );

        assert_eq!(
            wire(&line),
            json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocol": "0.1.0", "settings": {"every": 5}}})
        );
    }

    #[test]
    fn a_provider_is_asked_what_it_provides_in_its_own_terms() {
        let line = request_line(
            3,
            &HostRequest::Provide {
                provider: "vcs".into(),
                request: json!({"call": "root", "path": "/w"}),
            },
        );

        assert_eq!(
            wire(&line),
            json!({"jsonrpc": "2.0", "id": 3, "method": "provide", "params": {"provider": "vcs", "request": {"call": "root", "path": "/w"}}})
        );
        assert!(matches!(
            read_line::<HostRequest, HostNotification>(&line),
            Some(Incoming::Request {
                request: HostRequest::Provide { .. },
                ..
            })
        ));
    }

    #[test]
    fn shutdown_carries_nothing_more() {
        assert_eq!(
            wire(&request_line(7, &HostRequest::Shutdown)),
            json!({"jsonrpc": "2.0", "id": 7, "method": "shutdown"})
        );
    }

    #[test]
    fn watching_names_the_subject_and_needs_no_answer() {
        assert_eq!(
            wire(&notification_line(&HostNotification::Watch {
                subject: Subject::Machine
            })),
            json!({"jsonrpc": "2.0", "method": "watch", "params": {"subject": {"kind": "machine"}}})
        );
    }

    #[test]
    fn an_extension_s_update_is_read_with_what_it_adds() {
        let line = br#"{"jsonrpc":"2.0","method":"update","params":{"subject":{"kind":"machine"},"contributions":[{"kind":"status","id":"memory","text":"12 GB","tone":"warn"}]}}"#;

        let read = read_line::<HostRequest, ExtensionNotification>(line);

        assert_eq!(
            read,
            Some(Incoming::Notification(ExtensionNotification::Update {
                subject: Subject::Machine,
                contributions: vec![Contribution::Status {
                    id: "memory".into(),
                    title: None,
                    text: "12 GB".into(),
                    level: None,
                    tone: Some(Tone::Warn),
                    note: None,
                    icon: None,
                }],
            }))
        );
    }

    #[test]
    fn a_host_s_request_is_read_by_an_extension_with_its_id() {
        let line = request_line(3, &HostRequest::Shutdown);

        assert_eq!(
            read_line::<HostRequest, HostNotification>(&line),
            Some(Incoming::Request {
                id: json!(3),
                request: HostRequest::Shutdown
            })
        );
    }

    #[test]
    fn answers_and_failures_are_read_with_the_id_they_answer() {
        let answered = response_line(&json!(1), Ok(json!({"protocol": "0.1.0"})));
        let failed = response_line(
            &json!(2),
            Err(RpcError {
                code: RpcError::METHOD_NOT_FOUND,
                message: "no such command".into(),
            }),
        );

        assert_eq!(
            read_line::<HostRequest, ExtensionNotification>(&answered),
            Some(Incoming::Response {
                id: json!(1),
                outcome: Ok(json!({"protocol": "0.1.0"}))
            })
        );
        assert_eq!(
            read_line::<HostRequest, ExtensionNotification>(&failed),
            Some(Incoming::Response {
                id: json!(2),
                outcome: Err(RpcError {
                    code: RpcError::METHOD_NOT_FOUND,
                    message: "no such command".into()
                })
            })
        );
    }

    #[test]
    fn a_request_for_an_unknown_method_or_with_wrong_params_is_kept_to_be_refused() {
        let unknown = br#"{"jsonrpc":"2.0","id":7,"method":"dance"}"#;
        let wrong = br#"{"jsonrpc":"2.0","id":8,"method":"command","params":{"id":1}}"#;

        assert!(matches!(
            read_line::<HostRequest, HostNotification>(unknown),
            Some(Incoming::Refused { id, error }) if id == json!(7) && error.code == RpcError::METHOD_NOT_FOUND
        ));
        assert!(matches!(
            read_line::<HostRequest, HostNotification>(wrong),
            Some(Incoming::Refused { id, error }) if id == json!(8) && error.code == RpcError::INVALID_PARAMS
        ));
    }

    #[test]
    fn a_method_that_takes_nothing_reads_with_empty_params_too() {
        for params in ["{}", "[]", "null"] {
            let line = format!(r#"{{"jsonrpc":"2.0","method":"exit","params":{params}}}"#);
            assert_eq!(
                read_line::<HostRequest, HostNotification>(line.as_bytes()),
                Some(Incoming::Notification(HostNotification::Exit)),
                "{params}"
            );
        }
    }

    #[test]
    fn each_kind_of_message_names_every_method_it_holds() {
        let named = |line: Vec<u8>| wire(&line)["method"].as_str().unwrap().to_string();
        let subject = Subject::Machine;
        let requests = [
            HostRequest::Initialize {
                protocol: PROTOCOL.into(),
                settings: Default::default(),
            },
            HostRequest::Command {
                id: "x".into(),
                subject: subject.clone(),
                argument: Value::Null,
            },
            HostRequest::Provide {
                provider: "vcs".into(),
                request: Value::Null,
            },
            HostRequest::Shutdown,
        ]
        .map(|request| named(request_line(1, &request)));
        let notifications = [
            HostNotification::Watch {
                subject: subject.clone(),
            },
            HostNotification::Unwatch {
                subject: subject.clone(),
            },
            HostNotification::Exit,
        ]
        .map(|notification| named(notification_line(&notification)));
        let updates = [ExtensionNotification::Update {
            subject,
            contributions: vec![],
        }]
        .map(|update| named(notification_line(&update)));

        assert_eq!(requests, HostRequest::METHODS);
        assert_eq!(notifications, HostNotification::METHODS);
        assert_eq!(updates, ExtensionNotification::METHODS);
    }

    #[test]
    fn a_line_that_is_not_json_rpc_2_or_names_an_unknown_method_is_not_read() {
        for line in [
            &b"not json"[..],
            br#"{"jsonrpc":"1.0","method":"exit"}"#,
            br#"{"jsonrpc":"2.0","method":"dance"}"#,
            br#"{"jsonrpc":"2.0","id":1}"#,
        ] {
            assert_eq!(
                read_line::<HostRequest, HostNotification>(line),
                None,
                "{}",
                String::from_utf8_lossy(line)
            );
        }
    }
}
