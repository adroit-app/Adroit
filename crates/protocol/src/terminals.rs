//! The `terminals` stream: the terminals a machine keeps, starting and ending
//! one, and reading its rows and sending it input without attaching to it.
//!
//! A client opens the stream for one request, and the server answers once
//! and ends it; or for a watch, which it answers with the list and then again
//! each time the list changes, until the client ends the stream.
//!
//! A terminal itself is reached on a `terminal/<id>` stream, carrying felis
//! frames as felis writes them on its own socket. The server sends the
//! answer to its attach (the terminal's size) and then each frame of the
//! screen; a frame larger than a link message comes in pieces, so the client
//! joins the messages into one byte stream and reads it by the length each
//! frame carries. The client sends one input frame a message, keys and sizes
//! among them, and nothing else; input the terminal does not take in time
//! cuts the client off. Those frames are felis's and are not typed here.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum TerminalsRequest {
    /// Every terminal the machine keeps.
    List,
    /// The list, then the list again each time it changes, until the client
    /// ends the stream.
    Watch,
    /// Starts a terminal running `command`, the user's shell when it is
    /// empty, in `cwd`, an absolute path on the machine, `cols` by `rows`
    /// cells.
    Start {
        cwd: String,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        command: Vec<String>,
        cols: u16,
        rows: u16,
        /// The code of the conversation it is opened from, if any.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        session: Option<String>,
        /// What it is opened for, in a few words for the user.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        name: Option<String>,
    },
    /// Ends a terminal, hanging up its program.
    Stop { id: String },
    /// Ends a terminal as `Stop` does, but only while its shell waits for a
    /// command; one that runs anything is answered `Busy` and goes on.
    StopIdle { id: String },
    /// The terminal's rows as text without colours: those its screen shows,
    /// or with `history` every row it keeps, the scrolled-off ones first.
    Capture {
        id: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        history: bool,
    },
    /// Sends a terminal `text`, typed as it is or, with `pasted`, pasted as
    /// its program asks, then presses each of `keys`, named as the keys file
    /// names one.
    Input {
        id: String,
        text: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        pasted: bool,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        keys: Vec<String>,
    },
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum TerminalsReply {
    Terminals {
        terminals: Vec<Terminal>,
    },
    Started {
        terminal: Box<Terminal>,
    },
    Stopped {
        id: String,
    },
    /// The terminal was left running, for what runs in it.
    Busy {
        id: String,
        /// The program in front in it, when the machine tells.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        program: Option<String>,
    },
    Captured {
        id: String,
        rows: Vec<Row>,
    },
    /// The terminal took what it was sent.
    Sent {
        id: String,
    },
    /// The request was not carried out, and why, in words for the user.
    Refused {
        reason: String,
    },
}

/// One row of a terminal, as text without colours.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Row {
    pub text: String,
    /// Whether it goes on the row before, which a line too long for it
    /// filled.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub continued: bool,
}

/// A terminal as the machine keeps it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Terminal {
    /// Where project-free work is shown, without changing its repository.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scratch: Option<crate::place::ScratchPlace>,
    /// What its `terminal/<id>` stream is named by.
    pub id: String,
    /// Where its program works, as it last told, or else where it started.
    pub cwd: Option<String>,
    /// The repository and worktree of the starting directory, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub workspace: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<String>,
    /// The code of the conversation it was opened from, which stays through
    /// the sessions that continue it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub session: Option<String>,
    /// What it was opened for, as whoever opened it said.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// The file it was opened to edit, if it runs an editor.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub editing: Option<Box<Editing>>,
    /// The title its program set.
    pub title: Option<String>,
    /// The program in front in it now: its shell, or what the shell runs.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub program: Option<String>,
    /// Whether its program still runs; one that ended is let go shortly.
    pub running: bool,
    pub cols: u16,
    pub rows: u16,
}

/// The path in `folder`, which a program may tell as a `file://` URL.
fn told(folder: &str) -> &str {
    folder
        .strip_prefix("file://")
        .and_then(|rest| rest.find('/').map(|at| &rest[at..]))
        .unwrap_or(folder)
}

/// The file an editor's terminal was opened for.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Editing {
    /// What the user calls the editor.
    pub editor: String,
    /// The machine the file is on, as the window called it, when it is not
    /// the one the editor runs on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub machine: Option<String>,
    pub path: String,
}

impl Terminal {
    /// Whether its program runs in the folder `root`, or started there.
    pub fn works_in(&self, root: &str) -> bool {
        self.running
            && [&self.cwd, &self.worktree]
                .into_iter()
                .flatten()
                .any(|folder| std::path::Path::new(told(folder)).starts_with(root))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    #[test]
    fn a_terminal_can_name_its_stable_workspace_and_worktree() {
        let mut wire = terminal().1;
        wire["workspace"] = json!("/src/adroit");
        wire["worktree"] = json!("/src/adroit/.claude/worktrees/topic");
        let terminal: Terminal = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(terminal.workspace.as_deref(), Some("/src/adroit"));
        assert_eq!(
            terminal.worktree.as_deref(),
            Some("/src/adroit/.claude/worktrees/topic")
        );
        assert_eq!(serde_json::to_value(terminal).unwrap(), wire);
    }

    #[test]
    fn an_editor_s_terminal_names_the_file_it_was_opened_for() {
        let mut wire = terminal().1;
        wire["editing"] = json!({"editor": "Helix", "machine": "m1", "path": "/w/a.rs"});
        let terminal: Terminal = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(terminal).unwrap(), wire);
    }

    #[test]
    fn a_terminal_works_where_it_is_or_started_while_it_runs() {
        let mut terminal = terminal().0;
        terminal.cwd = Some("/src/adroit-wt/fix/web".into());
        assert!(terminal.works_in("/src/adroit-wt/fix"));
        assert!(!terminal.works_in("/src/adroit"));
        terminal.cwd = Some("file://studio/src/adroit-wt/fix".into());
        assert!(terminal.works_in("/src/adroit-wt/fix"));
        terminal.cwd = Some("/".into());
        terminal.worktree = Some("/src/adroit-wt/fix".into());
        assert!(terminal.works_in("/src/adroit-wt/fix"));
        terminal.running = false;
        assert!(!terminal.works_in("/src/adroit-wt/fix"));
    }

    fn round_trip_request(request: TerminalsRequest, wire: Value) {
        assert_eq!(serde_json::to_value(&request).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<TerminalsRequest>(wire).unwrap(),
            request
        );
    }

    fn round_trip_reply(reply: TerminalsReply, wire: Value) {
        assert_eq!(serde_json::to_value(&reply).unwrap(), wire);
        assert_eq!(
            serde_json::from_value::<TerminalsReply>(wire).unwrap(),
            reply
        );
    }

    fn terminal() -> (Terminal, Value) {
        (
            Terminal {
                scratch: None,
                id: "0123456789abcdef0123456789abcdef".into(),
                cwd: Some("/src/adroit".into()),
                workspace: None,
                worktree: None,
                session: None,
                name: None,
                editing: None,
                title: Some("vim".into()),
                program: None,
                running: true,
                cols: 80,
                rows: 24,
            },
            json!({
                "id": "0123456789abcdef0123456789abcdef",
                "cwd": "/src/adroit",
                "title": "vim",
                "running": true,
                "cols": 80,
                "rows": 24,
            }),
        )
    }

    #[test]
    fn listing_and_watching_ask_for_nothing_more() {
        round_trip_request(TerminalsRequest::List, json!({"op": "list"}));
        round_trip_request(TerminalsRequest::Watch, json!({"op": "watch"}));
    }

    #[test]
    fn starting_names_where_what_and_how_large() {
        round_trip_request(
            TerminalsRequest::Start {
                cwd: "/src/adroit".into(),
                command: vec!["vim".into(), "README.md".into()],
                cols: 120,
                rows: 40,
                session: None,
                name: None,
            },
            json!({"op": "start", "cwd": "/src/adroit", "command": ["vim", "README.md"], "cols": 120, "rows": 40}),
        );
    }

    #[test]
    fn starting_with_no_command_runs_the_user_s_shell_and_leaves_it_out() {
        round_trip_request(
            TerminalsRequest::Start {
                cwd: "/src/adroit".into(),
                command: vec![],
                cols: 80,
                rows: 24,
                session: None,
                name: None,
            },
            json!({"op": "start", "cwd": "/src/adroit", "cols": 80, "rows": 24}),
        );
    }

    #[test]
    fn a_terminal_names_the_conversation_it_is_opened_from() {
        round_trip_request(
            TerminalsRequest::Start {
                cwd: "/src/adroit".into(),
                command: vec![],
                cols: 80,
                rows: 24,
                session: Some("k7f3".into()),
                name: None,
            },
            json!({"op": "start", "cwd": "/src/adroit", "cols": 80, "rows": 24, "session": "k7f3"}),
        );
        let (terminal, mut wire) = terminal();
        wire["session"] = json!("k7f3");
        round_trip_reply(
            TerminalsReply::Started {
                terminal: Box::new(Terminal {
                    session: Some("k7f3".into()),
                    ..terminal
                }),
            },
            json!({"op": "started", "terminal": wire}),
        );
    }

    #[test]
    fn a_terminal_tells_what_it_was_opened_for_and_the_program_in_front() {
        round_trip_request(
            TerminalsRequest::Start {
                cwd: "/src/adroit".into(),
                command: vec![],
                cols: 80,
                rows: 24,
                session: None,
                name: Some("Watch the tests".into()),
            },
            json!({"op": "start", "cwd": "/src/adroit", "cols": 80, "rows": 24, "name": "Watch the tests"}),
        );
        let (terminal, mut wire) = terminal();
        wire["name"] = json!("Watch the tests");
        wire["program"] = json!("cargo");
        round_trip_reply(
            TerminalsReply::Started {
                terminal: Box::new(Terminal {
                    name: Some("Watch the tests".into()),
                    program: Some("cargo".into()),
                    ..terminal
                }),
            },
            json!({"op": "started", "terminal": wire}),
        );
    }

    #[test]
    fn stopping_names_the_terminal() {
        round_trip_request(
            TerminalsRequest::Stop { id: "t1".into() },
            json!({"op": "stop", "id": "t1"}),
        );
        round_trip_request(
            TerminalsRequest::StopIdle { id: "t1".into() },
            json!({"op": "stop_idle", "id": "t1"}),
        );
    }

    #[test]
    fn capturing_asks_for_the_screen_unless_it_asks_for_history() {
        round_trip_request(
            TerminalsRequest::Capture {
                id: "t1".into(),
                history: false,
            },
            json!({"op": "capture", "id": "t1"}),
        );
        round_trip_request(
            TerminalsRequest::Capture {
                id: "t1".into(),
                history: true,
            },
            json!({"op": "capture", "id": "t1", "history": true}),
        );
        round_trip_reply(
            TerminalsReply::Captured {
                id: "t1".into(),
                rows: vec![
                    Row {
                        text: "a long".into(),
                        continued: false,
                    },
                    Row {
                        text: " line".into(),
                        continued: true,
                    },
                ],
            },
            json!({"op": "captured", "id": "t1", "rows": [{"text": "a long"}, {"text": " line", "continued": true}]}),
        );
    }

    #[test]
    fn input_is_typed_unless_pasted_then_presses_its_keys() {
        round_trip_request(
            TerminalsRequest::Input {
                id: "t1".into(),
                text: "ls".into(),
                pasted: false,
                keys: vec!["Enter".into()],
            },
            json!({"op": "input", "id": "t1", "text": "ls", "keys": ["Enter"]}),
        );
        round_trip_request(
            TerminalsRequest::Input {
                id: "t1".into(),
                text: "a\nb".into(),
                pasted: true,
                keys: vec![],
            },
            json!({"op": "input", "id": "t1", "text": "a\nb", "pasted": true}),
        );
        round_trip_reply(
            TerminalsReply::Sent { id: "t1".into() },
            json!({"op": "sent", "id": "t1"}),
        );
    }

    #[test]
    fn the_list_carries_each_terminal() {
        let (terminal, wire) = terminal();
        round_trip_reply(
            TerminalsReply::Terminals {
                terminals: vec![terminal],
            },
            json!({"op": "terminals", "terminals": [wire]}),
        );
    }

    #[test]
    fn a_terminal_that_told_nothing_of_itself_has_no_cwd_or_title() {
        let terminal = Terminal {
            scratch: None,
            cwd: None,
            title: None,
            ..terminal().0
        };
        let wire = serde_json::to_value(&terminal).unwrap();

        assert_eq!((&wire["cwd"], &wire["title"]), (&Value::Null, &Value::Null));
        assert_eq!(serde_json::from_value::<Terminal>(wire).unwrap(), terminal);
    }

    #[test]
    fn a_started_terminal_is_named_back() {
        let (terminal, wire) = terminal();
        round_trip_reply(
            TerminalsReply::Started {
                terminal: Box::new(terminal),
            },
            json!({"op": "started", "terminal": wire}),
        );
    }

    #[test]
    fn a_stopped_terminal_is_named_back() {
        round_trip_reply(
            TerminalsReply::Stopped { id: "t1".into() },
            json!({"op": "stopped", "id": "t1"}),
        );
        round_trip_reply(
            TerminalsReply::Busy {
                id: "t1".into(),
                program: Some("make".into()),
            },
            json!({"op": "busy", "id": "t1", "program": "make"}),
        );
    }

    #[test]
    fn a_refusal_says_why() {
        round_trip_reply(
            TerminalsReply::Refused {
                reason: "no terminal t1".into(),
            },
            json!({"op": "refused", "reason": "no terminal t1"}),
        );
    }
}
