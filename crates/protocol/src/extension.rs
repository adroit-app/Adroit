//! What extensions add to a window, as a window is told it: each addition is
//! data the window draws, about a subject the window looks at.

use std::collections::BTreeMap;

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
        /// A line under it that says more, such as what it measures.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        note: Option<String>,
        /// What it measures, by one of the icon names a view uses.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        icon: Option<String>,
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
        /// What it does, by one of the icon names a view uses: a window with
        /// an icon for it may draw the command as that icon alone.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        icon: Option<String>,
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
    /// The first prompt it suggests, for the user to edit before sending.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prompt: Option<String>,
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
    Text {
        text: String,
    },
    Markdown {
        markdown: String,
    },
    Tree {
        items: Vec<TreeItem>,
    },
    /// A unified diff, coloured as one.
    Diff {
        patch: String,
    },
    /// Views one after another, each under a title of its own.
    Sections {
        sections: Vec<Section>,
    },
    /// Allowances, each a gauge of how much of it is used, and a page,
    /// `http` or `https`, that shows more of them.
    Gauges {
        gauges: Vec<Gauge>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        link: Option<String>,
    },
}

/// One of the gauges of [`View::Gauges`]: how much of an allowance is used.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Gauge {
    /// What a window may pick it out by, unique among the view's gauges.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub label: String,
    /// How much of it is used, in whole percent; past 100 once it is passed.
    pub percent: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<Tone>,
    /// What it says under it besides how much is used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    /// When the allowance starts again, in milliseconds since the Unix epoch.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resets_at: Option<u64>,
}

/// One of the views of [`View::Sections`].
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Section {
    pub title: String,
    /// What is said beside the title, quieter.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    pub view: View,
    /// Shown folded, opened when the user asks.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub folded: bool,
}

/// One item of a tree view, and the items under it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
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
    /// An icon before the label, by one of the names the window draws; one
    /// it does not know is left out.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// Short words after the label, such as an issue's labels.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub badges: Vec<Badge>,
    /// How it stands, at the end of its row.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mark: Option<Mark>,
    /// Drawn quieter, as a draft is.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub muted: bool,
    /// A page it leads to, `http` or `https`, opened beside the window.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

/// A short word drawn after an item's label.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Badge {
    pub text: String,
    /// Its colour, `#rrggbb`; another is not drawn.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
}

/// How an item stands: an icon, by one of the names the window draws,
/// coloured by `tone`, and `title` said of it when pointed at.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Mark {
    pub icon: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tone: Option<Tone>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title: Option<String>,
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
    /// Each extension the machine knows, whether it runs or not.
    List,
    /// Sets `key` of `extension` to `value`, keeps it in the settings file,
    /// and runs the extension again with it.
    Set {
        extension: String,
        key: String,
        value: serde_json::Value,
    },
    /// Runs `extension` from now on, or runs it no more.
    Enable { extension: String, on: bool },
    /// What the extension at `from` is: a repository's address, or a folder
    /// on the machine.
    Inspect { from: String },
    /// Installs the extension at `from` and runs it; one by its id already
    /// installed is replaced, its settings kept.
    Install { from: String },
    /// Runs `extension` no more and forgets its settings. One that comes
    /// with Adroit is refused.
    Uninstall { extension: String },
    /// The machine's own settings, as its settings file holds them.
    Machine,
    /// Keeps one of the machine's own settings in its settings file.
    SetMachine { change: MachineChange },
    /// The themes kept in the machine's themes folder, for windows to draw in.
    Themes,
}

/// The answer to a [`SettingsRequest`].
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum SettingsReply {
    Listed {
        extensions: Vec<Configured>,
    },
    Machine {
        settings: MachineSettings,
    },
    Set,
    Inspected {
        extension: Box<Configured>,
    },
    Themes {
        /// Where the themes are kept, as the user would write it.
        folder: String,
        themes: Vec<ThemeFile>,
    },
    Refused {
        reason: String,
    },
}

/// A theme in the themes folder: its file's name and what it holds, in
/// Ghostty's theme format, read by the window that draws it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct ThemeFile {
    pub name: String,
    pub text: String,
}

/// The settings of the machine itself that a window shows and changes.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct MachineSettings {
    /// Whether session hosts the server starts keep the machine awake.
    pub keep_awake: bool,
    /// Where scratch sessions run, as written; empty for Adroit's own.
    pub scratch_dir: String,
    pub picker: PickerSettings,
    /// The program a shell terminal runs.
    #[serde(default)]
    pub shell: Program,
    /// The program a Neovim terminal runs.
    #[serde(default)]
    pub neovim: Program,
    /// Whether the machine serves the browser page built into its server.
    #[serde(default)]
    pub serve_page: bool,
    /// Where browsers elsewhere reach the frames of web page tabs, as an
    /// origin; empty for the page's own host at another port.
    #[serde(default)]
    pub sites_address: String,
    /// Whether the server announces itself on the local network.
    #[serde(default)]
    pub announce: bool,
    /// What sessions may ask of the machine and of each other.
    #[serde(default)]
    pub delegation: crate::delegation::Settings,
}

/// How a terminal's program is started: its command, empty for Adroit's own
/// choice, and the variables set for it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Program {
    #[serde(default)]
    pub command: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
}

/// What the picker offers besides the folders worked in before.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PickerSettings {
    /// Whether the repositories ghq keeps are offered.
    pub ghq: bool,
    /// Folders whose folders are offered, as written.
    pub roots: Vec<String>,
}

/// One change to the machine's own settings.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "key", content = "value", rename_all = "snake_case")]
pub enum MachineChange {
    KeepAwake(bool),
    ScratchDir(String),
    PickerGhq(bool),
    PickerRoots(Vec<String>),
    Shell(Program),
    Neovim(Program),
    ServePage(bool),
    SitesAddress(String),
    Announce(bool),
    /// Whether sessions may start others.
    DelegationEnabled(bool),
    /// Whether sessions take work other sessions ask of them.
    DelegationRequests(bool),
}

/// Where an extension runs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Runs {
    /// Beside the server, on the machine the work runs on.
    #[default]
    Machine,
    /// On the computer the desktop app runs on, for what it shows of every
    /// machine.
    Window,
}

/// An extension the machine knows, and its settings.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Configured {
    pub id: String,
    /// What it is called and what it does, as its manifest says.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub about: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default)]
    pub runs: Runs,
    /// What it asks to reach of what the core mediates.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub permissions: Vec<String>,
    pub enabled: bool,
    /// Whether it comes with Adroit.
    pub builtin: bool,
    /// Where one that does not was installed from.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    /// Why it does not work though it is on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
    pub settings: Vec<SettingShown>,
    /// The sections it adds to the details of a worktree.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sections: Vec<DeclaredSection>,
}

/// A section an extension declares it adds to a subject's details.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct DeclaredSection {
    pub id: String,
    pub title: String,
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
                note: None,
                icon: None,
            },
            json!({"kind": "status", "id": "memory", "text": "12 of 32 GB", "level": 0.375, "tone": "ok"}),
        );
        round_trip(
            Contribution::Status {
                id: "memory".into(),
                title: None,
                text: "38%".into(),
                level: None,
                tone: None,
                note: Some("12 of 32 GB".into()),
                icon: Some("memory".into()),
            },
            json!({"kind": "status", "id": "memory", "text": "38%", "note": "12 of 32 GB", "icon": "memory"}),
        );
        round_trip(
            Contribution::Status {
                id: "load".into(),
                title: None,
                text: "1.2".into(),
                level: None,
                tone: None,
                note: None,
                icon: None,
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
                icon: None,
            },
            json!({"kind": "command", "id": "refresh"}),
        );
        round_trip(
            Contribution::Command {
                id: "refresh".into(),
                title: None,
                icon: Some("refresh".into()),
            },
            json!({"kind": "command", "id": "refresh", "icon": "refresh"}),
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
                    prompt: None,
                }),
            },
            json!({"op": "done", "start": {"cwd": "/src/r", "worktree": "pr-12",
                "from": {"kind": "reference", "remote": "origin", "reference": "refs/pull/12/head"}}}),
        );
        round_trip(
            CommandReply::Done {
                message: None,
                view: None,
                start: Some(StartOffer {
                    cwd: "/src/r".into(),
                    worktree: "issue-7".into(),
                    from: None,
                    prompt: Some("Resolve #7".into()),
                }),
            },
            json!({"op": "done", "start": {"cwd": "/src/r", "worktree": "issue-7", "prompt": "Resolve #7"}}),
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
                command: Some(ItemCommand {
                    id: "open".into(),
                    argument: json!({"number": 12}),
                }),
                ..TreeItem::default()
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
                    items: vec![TreeItem {
                        label: "#12 Fix the login".into(),
                        text: Some("alice".into()),
                        ..TreeItem::default()
                    }],
                    ..TreeItem::default()
                }],
            },
            json!({"as": "tree", "items": [{"label": "Pull requests", "items": [{"label": "#12 Fix the login", "text": "alice"}]}]}),
        );
    }

    #[test]
    fn an_item_may_carry_an_icon_badges_and_a_mark_and_be_drawn_quieter() {
        round_trip(
            TreeItem {
                label: "#12 Fix the login".into(),
                icon: Some("pull-request".into()),
                badges: vec![Badge {
                    text: "bug".into(),
                    color: Some("#d73a4a".into()),
                }],
                mark: Some(Mark {
                    icon: "x".into(),
                    tone: Some(Tone::Fail),
                    title: Some("1 check failed".into()),
                }),
                muted: true,
                link: Some("https://github.com/o/r/pull/12".into()),
                ..TreeItem::default()
            },
            json!({"label": "#12 Fix the login", "icon": "pull-request",
                "badges": [{"text": "bug", "color": "#d73a4a"}],
                "mark": {"icon": "x", "tone": "fail", "title": "1 check failed"}, "muted": true,
                "link": "https://github.com/o/r/pull/12"}),
        );
    }

    #[test]
    fn sections_hold_views_under_titles_and_a_diff_is_a_view_of_its_own() {
        round_trip(
            View::Sections {
                sections: vec![
                    Section {
                        title: "alice opened".into(),
                        text: None,
                        view: View::Markdown {
                            markdown: "Fails".into(),
                        },
                        folded: false,
                    },
                    Section {
                        title: "src/a.rs".into(),
                        text: Some("+1 −1".into()),
                        view: View::Diff {
                            patch: "@@ -1 +1 @@\n-a\n+b".into(),
                        },
                        folded: true,
                    },
                ],
            },
            json!({"as": "sections", "sections": [
                {"title": "alice opened", "view": {"as": "markdown", "markdown": "Fails"}},
                {"title": "src/a.rs", "text": "+1 −1", "view": {"as": "diff", "patch": "@@ -1 +1 @@\n-a\n+b"}, "folded": true},
            ]}),
        );
    }

    #[test]
    fn gauges_say_how_much_of_each_allowance_is_used_and_when_it_resets() {
        round_trip(
            View::Gauges {
                gauges: vec![
                    Gauge {
                        id: Some("session".into()),
                        label: "Session".into(),
                        percent: 42,
                        tone: Some(Tone::Ok),
                        note: None,
                        resets_at: Some(1_800_000_000_000),
                    },
                    Gauge {
                        id: None,
                        label: "Requests".into(),
                        percent: 120,
                        tone: None,
                        note: Some("60 / 50 requests".into()),
                        resets_at: None,
                    },
                ],
                link: Some("https://claude.ai/settings/usage".into()),
            },
            json!({"as": "gauges", "gauges": [
                {"id": "session", "label": "Session", "percent": 42, "tone": "ok", "resets_at": 1_800_000_000_000u64},
                {"label": "Requests", "percent": 120, "note": "60 / 50 requests"},
            ], "link": "https://claude.ai/settings/usage"}),
        );
        round_trip(
            View::Gauges {
                gauges: vec![],
                link: None,
            },
            json!({"as": "gauges", "gauges": []}),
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
                    enabled: true,
                    builtin: true,
                    id: "me.load".into(),
                    settings: vec![SettingShown {
                        key: "unit".into(),
                        title: "Unit".into(),
                        kind: SettingKind::Choice {
                            of: vec!["GB".into(), "GiB".into()],
                        },
                        value: json!("GB"),
                    }],
                    sections: vec![DeclaredSection {
                        id: "top".into(),
                        title: "Busiest".into(),
                    }],
                    ..Default::default()
                }],
            },
            json!({"op": "listed", "extensions": [{"id": "me.load", "runs": "machine", "enabled": true, "builtin": true, "settings": [
                {"key": "unit", "title": "Unit", "type": "choice", "of": ["GB", "GiB"], "value": "GB"}
            ], "sections": [{"id": "top", "title": "Busiest"}]}]}),
        );
    }

    #[test]
    fn an_extension_is_turned_on_and_off_looked_at_installed_and_uninstalled() {
        let extension = || "me.load".to_string();
        let from = || "https://example.com/load".to_string();
        for (request, wire) in [
            (
                SettingsRequest::Enable {
                    extension: extension(),
                    on: false,
                },
                json!({"op": "enable", "extension": "me.load", "on": false}),
            ),
            (
                SettingsRequest::Inspect { from: from() },
                json!({"op": "inspect", "from": "https://example.com/load"}),
            ),
            (
                SettingsRequest::Install { from: from() },
                json!({"op": "install", "from": "https://example.com/load"}),
            ),
            (
                SettingsRequest::Uninstall {
                    extension: extension(),
                },
                json!({"op": "uninstall", "extension": "me.load"}),
            ),
        ] {
            round_trip(request, wire);
        }
        round_trip(
            SettingsReply::Inspected {
                extension: Box::new(Configured {
                    id: extension(),
                    name: Some("Load".into()),
                    about: Some("How busy it is.".into()),
                    version: Some("1.2.0".into()),
                    runs: Runs::Window,
                    permissions: vec!["vcs".into()],
                    enabled: true,
                    from: Some(from()),
                    problem: Some("me-load is not installed".into()),
                    ..Default::default()
                }),
            },
            json!({"op": "inspected", "extension": {"id": "me.load", "name": "Load",
                "about": "How busy it is.", "version": "1.2.0", "runs": "window",
                "permissions": ["vcs"], "enabled": true, "builtin": false,
                "from": "https://example.com/load", "problem": "me-load is not installed",
                "settings": []}}),
        );
    }

    #[test]
    fn the_machine_s_own_settings_are_read_whole_and_changed_one_at_a_time() {
        round_trip(SettingsRequest::Machine, json!({"op": "machine"}));
        round_trip(
            SettingsReply::Machine {
                settings: MachineSettings {
                    keep_awake: true,
                    scratch_dir: "~/scratch".into(),
                    picker: PickerSettings {
                        ghq: false,
                        roots: vec!["~/src".into()],
                    },
                    shell: Program {
                        command: vec!["fish".into(), "-l".into()],
                        env: BTreeMap::from([("LANG".into(), "C.UTF-8".into())]),
                    },
                    neovim: Program::default(),
                    serve_page: true,
                    sites_address: "https://studio.example:8443".into(),
                    announce: true,
                    delegation: crate::delegation::Settings {
                        enabled: true,
                        requests: false,
                    },
                },
            },
            json!({"op": "machine", "settings": {
                "keep_awake": true,
                "scratch_dir": "~/scratch",
                "picker": {"ghq": false, "roots": ["~/src"]},
                "shell": {"command": ["fish", "-l"], "env": {"LANG": "C.UTF-8"}},
                "neovim": {"command": [], "env": {}},
                "serve_page": true,
                "sites_address": "https://studio.example:8443",
                "announce": true,
                "delegation": {"enabled": true, "requests": false},
            }}),
        );
        round_trip(
            MachineChange::ServePage(true),
            json!({"key": "serve_page", "value": true}),
        );
        round_trip(
            MachineChange::Announce(false),
            json!({"key": "announce", "value": false}),
        );
        round_trip(
            MachineChange::DelegationEnabled(false),
            json!({"key": "delegation_enabled", "value": false}),
        );
        round_trip(
            MachineChange::DelegationRequests(false),
            json!({"key": "delegation_requests", "value": false}),
        );
        round_trip(
            SettingsRequest::SetMachine {
                change: MachineChange::KeepAwake(false),
            },
            json!({"op": "set_machine", "change": {"key": "keep_awake", "value": false}}),
        );
        round_trip(
            MachineChange::ScratchDir("/tmp/s".into()),
            json!({"key": "scratch_dir", "value": "/tmp/s"}),
        );
        round_trip(
            MachineChange::PickerGhq(true),
            json!({"key": "picker_ghq", "value": true}),
        );
        round_trip(
            MachineChange::PickerRoots(vec!["~/a".into(), "/b".into()]),
            json!({"key": "picker_roots", "value": ["~/a", "/b"]}),
        );
        round_trip(
            MachineChange::Neovim(Program {
                command: vec!["nvim".into(), "--clean".into()],
                env: BTreeMap::new(),
            }),
            json!({"key": "neovim", "value": {"command": ["nvim", "--clean"], "env": {}}}),
        );
    }

    #[test]
    fn the_themes_folder_is_read_whole_each_theme_as_its_file_holds_it() {
        round_trip(SettingsRequest::Themes, json!({"op": "themes"}));
        round_trip(
            SettingsReply::Themes {
                folder: "~/.config/adroit/themes".into(),
                themes: vec![ThemeFile {
                    name: "Mine".into(),
                    text: "background = #000000\n".into(),
                }],
            },
            json!({"op": "themes", "folder": "~/.config/adroit/themes", "themes": [
                {"name": "Mine", "text": "background = #000000\n"}
            ]}),
        );
    }

    #[test]
    fn a_kind_of_client_is_its_name() {
        round_trip(ClientKind::new("ios"), json!("ios"));
        round_trip(ClientKind::new("android"), json!("android"));
    }
}
