//! The terms of an `editor` provider: what a window asks of an editor, and
//! what the editor tells it to draw.

use serde::{Deserialize, Serialize};

/// What a window asks of an editor, as a `provide` request's `request`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum EditorRequest {
    Open {
        editor: String,
        #[serde(default)]
        text: String,
        columns: u16,
        rows: u16,
        /// Opened to read `text`, which it cannot change, rather than to write.
        #[serde(default)]
        read: bool,
        /// Whether the window it is drawn in is light or dark.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        background: Option<Background>,
    },
    Keys {
        editor: String,
        keys: String,
    },
    Paste {
        editor: String,
        text: String,
    },
    Resize {
        editor: String,
        columns: u16,
        rows: u16,
    },
    Text {
        editor: String,
    },
    Set {
        editor: String,
        text: String,
    },
    Close {
        editor: String,
    },
    /// What completes `word`, which the editor said starts at `column`; shown
    /// only while that word is still the one written there.
    Offer {
        editor: String,
        word: String,
        column: u32,
        items: Vec<Offered>,
    },
}

/// One completion offered: what replaces the word, how it is listed, and a
/// line about it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Offered {
    pub word: String,
    #[serde(default)]
    pub abbr: String,
    #[serde(default)]
    pub menu: String,
}

impl EditorRequest {
    /// The editor the request is about.
    pub fn editor(&self) -> &str {
        match self {
            Self::Open { editor, .. }
            | Self::Keys { editor, .. }
            | Self::Paste { editor, .. }
            | Self::Resize { editor, .. }
            | Self::Text { editor }
            | Self::Set { editor, .. }
            | Self::Close { editor }
            | Self::Offer { editor, .. } => editor,
        }
    }
}

/// The answer to `text` and `close`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct EditorText {
    pub text: String,
}

/// Everything an editor shows now.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Frame {
    pub lines: Vec<FrameLine>,
    pub cursor: Option<Place>,
    pub mode: Mode,
    pub popup: Option<Popup>,
    pub cmdline: Option<Cmdline>,
    /// What Neovim says, or asks, last; `None` once it is cleared.
    #[serde(default)]
    pub message: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct FrameLine {
    pub text: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub runs: Vec<Run>,
}

/// Columns `from` up to `to`, counted in cells, drawn in `style`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Run {
    pub from: u16,
    pub to: u16,
    pub style: Style,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Style {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fg: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bg: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sp: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub bold: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub italic: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub underline: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub undercurl: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub strikethrough: bool,
    #[serde(default, skip_serializing_if = "is_false")]
    pub reverse: bool,
}

fn is_false(value: &bool) -> bool {
    !value
}

/// A line and a column, counted from 0, the column in cells.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Place {
    pub line: u16,
    pub column: u16,
}

/// Whether a window is drawn light or dark, for an editor to colour its text
/// to be read on it.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Background {
    Light,
    Dark,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    #[default]
    Normal,
    Insert,
    Visual,
    Replace,
    Cmdline,
    Operator,
}

/// The completion menu.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Popup {
    pub items: Vec<PopupItem>,
    /// `-1` when no item is.
    pub selected: i32,
    pub line: u16,
    pub column: u16,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PopupItem {
    pub word: String,
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub menu: String,
}

/// The command line being typed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Cmdline {
    pub text: String,
    /// The cursor, in characters of `text`.
    pub cursor: u16,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_window_opens_an_editor_holding_a_draft() {
        let asked: EditorRequest = serde_json::from_value(json!({
            "op": "open", "editor": "e1", "text": "draft", "columns": 80, "rows": 10
        }))
        .unwrap();
        assert_eq!(
            asked,
            EditorRequest::Open {
                editor: "e1".into(),
                text: "draft".into(),
                columns: 80,
                rows: 10,
                read: false,
                background: None,
            }
        );
        assert_eq!(asked.editor(), "e1");
    }

    #[test]
    fn a_window_opens_a_reader_of_text_it_cannot_change() {
        let asked: EditorRequest = serde_json::from_value(json!({
            "op": "open", "editor": "r1", "text": "a\nb", "columns": 80, "rows": 30, "read": true
        }))
        .unwrap();
        assert!(matches!(asked, EditorRequest::Open { read: true, .. }));
        let lit: EditorRequest = serde_json::from_value(json!({
            "op": "open", "editor": "e1", "columns": 80, "rows": 3, "background": "light"
        }))
        .unwrap();
        assert!(matches!(
            lit,
            EditorRequest::Open {
                background: Some(Background::Light),
                ..
            }
        ));
    }

    #[test]
    fn a_window_offers_what_completes_the_word_being_written() {
        let asked: EditorRequest = serde_json::from_value(json!({
            "op": "offer", "editor": "e1", "word": "/re", "column": 4,
            "items": [{"word": "/review ", "abbr": "/review", "menu": "Review the change"}]
        }))
        .unwrap();
        assert_eq!(
            asked,
            EditorRequest::Offer {
                editor: "e1".into(),
                word: "/re".into(),
                column: 4,
                items: vec![Offered {
                    word: "/review ".into(),
                    abbr: "/review".into(),
                    menu: "Review the change".into(),
                }],
            }
        );
        assert_eq!(asked.editor(), "e1");
    }

    #[test]
    fn a_request_the_kind_does_not_know_is_not_read() {
        assert!(
            serde_json::from_value::<EditorRequest>(json!({"op": "paint", "editor": "e1"}))
                .is_err()
        );
    }

    #[test]
    fn a_frame_reads_as_the_spec_shows_it() {
        let frame: Frame = serde_json::from_value(json!({
            "lines": [{"text": "Fix the 日本語 title", "runs": [{"from": 4, "to": 7, "style": {"fg": "#c0caf5", "bold": true}}]}],
            "cursor": {"line": 0, "column": 4},
            "mode": "insert",
            "popup": {"items": [{"word": "title", "kind": "", "menu": ""}], "selected": 0, "line": 0, "column": 15},
            "cmdline": {"text": ":w", "cursor": 2}
        }))
        .unwrap();
        assert_eq!(frame.mode, Mode::Insert);
        assert!(frame.lines[0].runs[0].style.bold);
        assert_eq!(frame.cursor, Some(Place { line: 0, column: 4 }));
    }

    #[test]
    fn a_plain_style_leaves_out_what_it_does_not_set() {
        let style = Style {
            fg: Some("#ffffff".into()),
            ..Style::default()
        };
        assert_eq!(
            serde_json::to_value(style).unwrap(),
            json!({"fg": "#ffffff"})
        );
    }
}
