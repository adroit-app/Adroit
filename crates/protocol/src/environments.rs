//! The `environments` stream: the environments a machine holds, and the
//! names by which the streams of one are opened.
//!
//! A client opens the stream for one request, and the server answers once
//! and ends it, but for a watch.

use serde::{Deserialize, Serialize};

/// The id of the environment every machine has.
pub const DEFAULT: &str = "default";

/// The longest id. An environment's session sockets are under a folder of
/// its id, and a Unix socket's path may hold about a hundred bytes.
pub const LONGEST_ID: usize = 16;

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum EnvironmentsRequest {
    List,
    /// Answered with the list, and with it again each time it changes, until
    /// the client ends the stream.
    Watch,
    Add {
        id: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
    },
    Rename {
        id: String,
        name: String,
    },
    /// Deletes it with its sessions' history and its settings.
    Delete {
        id: String,
    },
    /// Moves the workspace at `path`, and every session in it, from the
    /// environment `from` to the environment `to` of the same machine.
    MoveWorkspace {
        from: String,
        to: String,
        path: String,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum EnvironmentsReply {
    Environments {
        environments: Vec<Environment>,
    },
    /// What a workspace's move took along.
    Moved {
        sessions: Vec<MovedSession>,
    },
    Refused {
        reason: String,
    },
}

/// A session a workspace's move took to another environment.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MovedSession {
    pub id: String,
    /// Its conversation's code in the environment it is in now.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// The code it had before, when the environment it moved to had given
    /// that one to another conversation.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub was: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Environment {
    pub id: String,
    pub name: String,
    /// Why it cannot be used, while it cannot.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

/// Why `id` cannot name an environment, if it cannot.
pub fn check_id(id: impl AsRef<str>) -> Result<(), String> {
    let id = id.as_ref();
    let fits = (1..=LONGEST_ID).contains(&id.len())
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-');
    fits.then_some(()).ok_or_else(|| {
        format!(
            "{id:?} is not an environment's id: 1 to {LONGEST_ID} lower-case letters, digits and -"
        )
    })
}

/// The name that opens the stream `name` in the environment `id`.
pub fn stream_in(id: impl AsRef<str>, name: impl AsRef<str>) -> String {
    match id.as_ref() {
        DEFAULT => name.as_ref().into(),
        id => format!("@{id}/{}", name.as_ref()),
    }
}

/// The environment a stream was opened in, and its name there.
pub fn opened_in(name: &str) -> (&str, &str) {
    name.strip_prefix('@')
        .and_then(|rest| rest.split_once('/'))
        .unwrap_or((DEFAULT, name))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_stream_named_without_an_environment_is_in_the_default_one() {
        assert_eq!(opened_in("sessions"), ("default", "sessions"));
        assert_eq!(opened_in("session/a1"), ("default", "session/a1"));
        assert_eq!(opened_in("@work/session/a1"), ("work", "session/a1"));
        assert_eq!(opened_in("@default/sessions"), ("default", "sessions"));
    }

    #[test]
    fn the_default_environment_s_streams_are_named_as_before_there_were_others() {
        assert_eq!(stream_in("default", "sessions"), "sessions");
        assert_eq!(stream_in("work", "terminal/7"), "@work/terminal/7");
    }

    #[test]
    fn an_id_is_short_lower_case_letters_digits_and_hyphens() {
        for id in ["work", "a", "client-2", "0123456789abcdef"] {
            assert_eq!(check_id(id), Ok(()), "{id}");
        }
        for id in ["", "Work", "a/b", "..", "a b", "仕事", "0123456789abcdefg"] {
            assert!(check_id(id).is_err(), "{id}");
        }
    }

    #[test]
    fn a_client_lists_adds_renames_and_deletes() {
        let read = |value| serde_json::from_value::<EnvironmentsRequest>(value).unwrap();
        assert_eq!(read(json!({"op": "list"})), EnvironmentsRequest::List);
        assert_eq!(
            read(json!({"op": "add", "id": "work"})),
            EnvironmentsRequest::Add {
                id: "work".into(),
                name: None
            }
        );
        assert_eq!(
            read(json!({"op": "rename", "id": "work", "name": "Office"})),
            EnvironmentsRequest::Rename {
                id: "work".into(),
                name: "Office".into()
            }
        );
        assert_eq!(
            read(json!({"op": "delete", "id": "work"})),
            EnvironmentsRequest::Delete { id: "work".into() }
        );
        assert_eq!(
            serde_json::to_value(EnvironmentsReply::Environments {
                environments: vec![Environment {
                    id: "work".into(),
                    name: "Work".into(),
                    problem: None
                }]
            })
            .unwrap(),
            json!({"op": "environments", "environments": [{"id": "work", "name": "Work"}]})
        );
    }

    #[test]
    fn a_client_moves_a_workspace_and_is_told_what_went_with_it() {
        assert_eq!(
            serde_json::from_value::<EnvironmentsRequest>(
                json!({"op": "move_workspace", "from": "default", "to": "work", "path": "/src/app"})
            )
            .unwrap(),
            EnvironmentsRequest::MoveWorkspace {
                from: "default".into(),
                to: "work".into(),
                path: "/src/app".into()
            }
        );
        assert_eq!(
            serde_json::to_value(EnvironmentsReply::Moved {
                sessions: vec![
                    MovedSession {
                        id: "a1".into(),
                        code: Some("k2m4".into()),
                        was: None
                    },
                    MovedSession {
                        id: "b2".into(),
                        code: Some("p7q9".into()),
                        was: Some("k2m4".into())
                    }
                ]
            })
            .unwrap(),
            json!({"op": "moved", "sessions": [
                {"id": "a1", "code": "k2m4"},
                {"id": "b2", "code": "p7q9", "was": "k2m4"}
            ]})
        );
    }
}
