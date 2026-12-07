//! What extensions add to a window, as a window is told it: each addition is
//! data the window draws, about a subject the window looks at.

use serde::{Deserialize, Serialize};

use crate::sessions::Fetched;

/// What a window looks at that extensions may add to.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Subject {
    /// The machine itself.
    Machine,
    /// A workspace, by its absolute path.
    Workspace { path: String },
    /// A worktree of a workspace, by its absolute path.
    Worktree { path: String },
    /// A session, by its id.
    Session { id: String },
    /// The account an agent runs as, by the agent's name.
    Account { agent: String },
}

/// One thing an extension adds about a subject. Its `id` is the one the
/// extension's manifest declares.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Contribution {
    /// A meter: how full something is, or how it stands.
    Status {
        id: String,
        /// The title its manifest declares, which the host fills in.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        /// What it says, short enough for a header.
        text: String,
        /// How full it is, from 0 to 1, when it measures something.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        level: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        tone: Option<Tone>,
    },
    /// A section of the details of the subject.
    Details {
        id: String,
        title: String,
        view: View,
    },
    /// A command a window may run about the subject now.
    Command {
        id: String,
        /// The title its manifest declares, which the host fills in.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
    },
}

/// What a window asks on a `command` stream: that `extension` run its
/// command `id` about `subject`, with what the item that offers it gave.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CommandRequest {
    pub extension: String,
    pub id: String,
    pub subject: Subject,
    #[serde(default, skip_serializing_if = "serde_json::Value::is_null")]
    pub argument: serde_json::Value,
}

/// The answer to a [`CommandRequest`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum CommandReply {
    /// It ran; `message` is what to tell the user, if anything.
    Done {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        message: Option<String>,
        /// What to show the user, in a viewer of its own.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        view: Option<View>,
        /// A session the user may start from what it showed.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        start: Option<StartOffer>,
    },
    /// It did not run, and why.
    Refused { reason: String },
}

/// A session an extension offers to start: in a new worktree named
/// `worktree` of the repository `cwd` lies in, made on what `from` fetched.
/// The user still chooses the agent, and whether to start it at all.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct StartOffer {
    pub cwd: String,
    pub worktree: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<Fetched>,
}

/// How a meter stands, for the window to colour it by.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Tone {
    Ok,
    Warn,
    Fail,
}

/// Content for one of the window's viewers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "as", rename_all = "snake_case")]
pub enum View {
    Text { text: String },
    Markdown { markdown: String },
    Tree { items: Vec<TreeItem> },
}

/// One item of a tree view, and the items under it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct TreeItem {
    pub label: String,
    /// What is said beside the label, quieter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// What choosing it runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub command: Option<ItemCommand>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub items: Vec<TreeItem>,
}

/// A command the extension declares, run with `argument` when an item is
/// chosen.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ItemCommand {
    pub id: String,
    #[serde(default, skip_serializing_if = "serde_json::Value::is_null")]
    pub argument: serde_json::Value,
}

/// What a window asks on a `settings` stream.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SettingsRequest {
    /// The settings of each extension the machine runs.
    List,
    /// Sets `key` of `extension` to `value`, keeps it in the settings file,
    /// and runs the extension again with it.
    Set {
        extension: String,
        key: String,
        value: serde_json::Value,
    },
}

/// The answer to a [`SettingsRequest`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SettingsReply {
    Listed { extensions: Vec<Configured> },
    Set,
    Refused { reason: String },
}

/// An extension the machine runs, and its settings.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Configured {
    pub id: String,
    pub settings: Vec<SettingShown>,
}

/// One setting as its manifest declares it, and its value now.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SettingShown {
    pub key: String,
    pub title: String,
    #[serde(flatten)]
    pub kind: SettingKind,
    pub value: serde_json::Value,
}

/// What values a setting takes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum SettingKind {
    Boolean,
    Number,
    String,
    /// Any of the strings `of`.
    Choice {
        of: Vec<String>,
    },
}

/// The kind of client a window is, which extensions may narrow what they add
/// to. An open set: a kind this build does not know is kept as it is named.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct ClientKind(pub String);

impl ClientKind {
    pub fn new(kind: impl Into<String>) -> Self {
        Self(kind.into())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    fn round_trip<T>(value: T, wire: Value)
    where
        T: Serialize + for<'de> Deserialize<'de> + PartialEq + std::fmt::Debug,
    {
        assert_eq!(serde_json::to_value(&value).unwrap(), wire);
        assert_eq!(serde_json::from_value::<T>(wire).unwrap(), value);
    }

    #[test]
    fn a_subject_names_its_kind_and_what_it_is() {
        round_trip(Subject::Machine, json!({"kind": "machine"}));
        round_trip(
            Subject::Worktree {
                path: "/src/a".into(),
            },
            json!({"kind": "worktree", "path": "/src/a"}),
        );
        round_trip(
            Subject::Session { id: "s1".into() },
            json!({"kind": "session", "id": "s1"}),
        );
        round_trip(
            Subject::Account {
                agent: "claude".into(),
            },
            json!({"kind": "account", "agent": "claude"}),
        );
    }

    #[test]
    fn a_meter_says_what_it_shows_and_may_say_how_full_and_how_it_stands() {
        round_trip(
            Contribution::Status {
                id: "memory".into(),
                title: None,
                text: "12 of 32 GB".into(),
                level: Some(0.375),
                tone: Some(Tone::Ok),
            },
            json!({"kind": "status", "id": "memory", "text": "12 of 32 GB", "level": 0.375, "tone": "ok"}),
        );
        round_trip(
            Contribution::Status {
                id: "load".into(),
                title: None,
                text: "1.2".into(),
                level: None,
                tone: None,
            },
            json!({"kind": "status", "id": "load", "text": "1.2"}),
        );
    }

    #[test]
    fn a_command_is_offered_by_its_id() {
        round_trip(
            Contribution::Command {
                id: "refresh".into(),
                title: None,
            },
            json!({"kind": "command", "id": "refresh"}),
        );
    }

    #[test]
    fn a_command_is_asked_of_an_extension_about_a_subject_and_answered() {
        round_trip(
            CommandRequest {
                extension: "me.load".into(),
                id: "refresh".into(),
                subject: Subject::Machine,
                argument: Value::Null,
            },
            json!({"extension": "me.load", "id": "refresh", "subject": {"kind": "machine"}}),
        );
        round_trip(
            CommandReply::Done {
                message: Some("read again".into()),
                view: None,
                start: None,
            },
            json!({"op": "done", "message": "read again"}),
        );
        round_trip(
            CommandReply::Done {
                message: None,
                view: None,
                start: Some(StartOffer {
                    cwd: "/src/r".into(),
                    worktree: "pr-12".into(),
                    from: Some(Fetched::Reference {
                        remote: "origin".into(),
                        reference: "refs/pull/12/head".into(),
                    }),
                }),
            },
            json!({"op": "done", "start": {"cwd": "/src/r", "worktree": "pr-12",
                "from": {"kind": "reference", "remote": "origin", "reference": "refs/pull/12/head"}}}),
        );
        round_trip(
            CommandReply::Refused {
                reason: "no".into(),
            },
            json!({"op": "refused", "reason": "no"}),
        );
    }

    #[test]
    fn an_item_s_command_is_asked_with_what_the_item_gave_and_may_answer_with_a_view() {
        round_trip(
            TreeItem {
                label: "#12 Fix the login".into(),
                text: None,
                command: Some(ItemCommand {
                    id: "open".into(),
                    argument: json!({"number": 12}),
                }),
                items: vec![],
            },
            json!({"label": "#12 Fix the login", "command": {"id": "open", "argument": {"number": 12}}}),
        );
        round_trip(
            CommandRequest {
                extension: "me.hub".into(),
                id: "open".into(),
                subject: Subject::Machine,
                argument: json!({"number": 12}),
            },
            json!({"extension": "me.hub", "id": "open", "subject": {"kind": "machine"}, "argument": {"number": 12}}),
        );
        round_trip(
            CommandReply::Done {
                message: None,
                view: Some(View::Markdown {
                    markdown: "# Fix the login".into(),
                }),
                start: None,
            },
            json!({"op": "done", "view": {"as": "markdown", "markdown": "# Fix the login"}}),
        );
    }

    #[test]
    fn a_section_of_the_details_is_handed_to_a_viewer() {
        round_trip(
            Contribution::Details {
                id: "limits".into(),
                title: "Limits".into(),
                view: View::Markdown {
                    markdown: "- 5h: 40%".into(),
                },
            },
            json!({"kind": "details", "id": "limits", "title": "Limits", "view": {"as": "markdown", "markdown": "- 5h: 40%"}}),
        );
    }

    #[test]
    fn a_tree_holds_items_each_of_which_may_hold_more() {
        round_trip(
            View::Tree {
                items: vec![TreeItem {
                    label: "Pull requests".into(),
                    text: None,
                    command: None,
                    items: vec![TreeItem {
                        label: "#12 Fix the login".into(),
                        text: Some("alice".into()),
                        command: None,
                        items: vec![],
                    }],
                }],
            },
            json!({"as": "tree", "items": [{"label": "Pull requests", "items": [{"label": "#12 Fix the login", "text": "alice"}]}]}),
        );
    }

    #[test]
    fn settings_are_listed_with_what_each_takes_and_set_one_at_a_time() {
        round_trip(
            SettingsRequest::Set {
                extension: "me.load".into(),
                key: "unit".into(),
                value: json!("GiB"),
            },
            json!({"op": "set", "extension": "me.load", "key": "unit", "value": "GiB"}),
        );
        round_trip(
            SettingsReply::Listed {
                extensions: vec![Configured {
                    id: "me.load".into(),
                    settings: vec![SettingShown {
                        key: "unit".into(),
                        title: "Unit".into(),
                        kind: SettingKind::Choice {
                            of: vec!["GB".into(), "GiB".into()],
                        },
                        value: json!("GB"),
                    }],
                }],
            },
            json!({"op": "listed", "extensions": [{"id": "me.load", "settings": [
                {"key": "unit", "title": "Unit", "type": "choice", "of": ["GB", "GiB"], "value": "GB"}
            ]}]}),
        );
    }

    #[test]
    fn a_kind_of_client_is_its_name() {
        round_trip(ClientKind::new("ios"), json!("ios"));
        round_trip(ClientKind::new("android"), json!("android"));
    }
}
