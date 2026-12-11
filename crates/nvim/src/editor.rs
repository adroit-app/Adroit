//! One embedded Neovim, attached as the UI of a window's input field.

use std::sync::{Arc, Mutex};

use adroit_extension::editor::{Background, Frame, Offered};
use nvim_rs::compat::tokio::Compat;
use nvim_rs::{Handler, Neovim, UiAttachOptions};
use rmpv::Value;
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::mpsc;

use crate::ui::Ui;

type Writer = Compat<ChildStdin>;

/// Why an editor could not do what it was asked.
pub type Error = Box<dyn std::error::Error + Send + Sync>;

/// What an editor tells its window.
#[derive(Debug, Clone, PartialEq)]
pub enum Told {
    Draw(Frame),
    /// The user asked for the window's action, named as a key binding names
    /// it.
    Act(String),
    /// The user is writing `word`, from `column` bytes into its line.
    Complete {
        word: String,
        column: u32,
    },
}

/// The most bytes of keys typed at once, well within what Neovim takes.
pub const KEYS_AT_ONCE: usize = 4096;

const DEFAULTS: &str = include_str!("../lua/defaults.lua");

// Set once the text is in, which it can no longer change.
const READ: &str = "vim.bo.modifiable = false
vim.bo.readonly = true
vim.bo.modified = false
vim.bo.filetype = 'markdown'
vim.api.nvim_win_set_cursor(0, { vim.api.nvim_buf_line_count(0), 0 })";

const TEXT: &str = "return table.concat(vim.api.nvim_buf_get_lines(0, 0, -1, false), '\\n')";

// The cursor goes to the end of the text, where writing goes on.
const SET: &str = "local lines = vim.split(..., '\\n', { plain = true })
vim.api.nvim_buf_set_lines(0, 0, -1, false, lines)
vim.api.nvim_win_set_cursor(0, { #lines, #lines[#lines] })";

// Shown only while the word is still the one written before the cursor:
// the user may have typed on since it was told.
const OFFER: &str = "local word, column, items = ...
if vim.fn.mode() ~= 'i' or #items == 0 then return end
local before = vim.api.nvim_get_current_line():sub(1, vim.fn.col('.') - 1)
if before:sub(column + 1) ~= word then return end
vim.fn.complete(column + 1, items)";

#[derive(Clone)]
struct Listener {
    ui: Arc<Mutex<Ui>>,
    told: mpsc::UnboundedSender<Told>,
}

impl Handler for Listener {
    type Writer = Writer;

    async fn handle_notify(&self, name: String, args: Vec<Value>, _: Neovim<Writer>) {
        match name.as_str() {
            "redraw" => {
                let frame = {
                    let mut ui = self.ui.lock().expect("the UI is not poisoned");
                    ui.apply(&args).then(|| ui.frame())
                };
                if let Some(frame) = frame {
                    let _ = self.told.send(Told::Draw(frame));
                }
            }
            "adroit_height" => {
                if let Some(lines) = args.first().and_then(Value::as_u64) {
                    let mut ui = self.ui.lock().expect("the UI is not poisoned");
                    ui.text_height(lines as usize);
                }
            }
            "adroit_action" => {
                if let Some(action) = args.first().and_then(Value::as_str) {
                    let _ = self.told.send(Told::Act(action.to_string()));
                }
            }
            "adroit_complete" => {
                if let [word, column, ..] = args.as_slice()
                    && let (Some(word), Some(column)) = (word.as_str(), column.as_u64())
                {
                    let _ = self.told.send(Told::Complete {
                        word: word.to_string(),
                        column: column as u32,
                    });
                }
            }
            _ => {}
        }
    }
}

/// How an editor starts besides its text and size.
#[derive(Clone, Copy, Debug, Default)]
pub struct Start {
    /// Holding text to read, which it cannot change.
    pub read: bool,
    /// Whether the window it is drawn in is light or dark; left to Neovim
    /// when unsaid.
    pub background: Option<Background>,
}

/// A Neovim attached as the UI of one input field.
pub struct Editor {
    nvim: Neovim<Writer>,
    _child: Child,
}

impl Editor {
    /// Starts `command`, a Neovim to be embedded, holding `text`, `columns`
    /// cells wide and up to `rows` lines tall; what it draws and asks for
    /// goes to `told`.
    pub async fn open(
        command: Command,
        text: &str,
        columns: u16,
        rows: u16,
        told: mpsc::UnboundedSender<Told>,
    ) -> Result<Self, Error> {
        Self::start(command, text, columns, rows, told, Start::default()).await
    }

    /// Starts `command` as [`Editor::open`] does, holding `text` to be read
    /// and not changed, from its end; `q` asks the window to leave it.
    pub async fn read(
        command: Command,
        text: &str,
        columns: u16,
        rows: u16,
        told: mpsc::UnboundedSender<Told>,
    ) -> Result<Self, Error> {
        let start = Start {
            read: true,
            ..Start::default()
        };
        Self::start(command, text, columns, rows, told, start).await
    }

    /// Starts `command` as [`Editor::open`] does, as `start` says.
    pub async fn start(
        mut command: Command,
        text: &str,
        columns: u16,
        rows: u16,
        told: mpsc::UnboundedSender<Told>,
        start: Start,
    ) -> Result<Self, Error> {
        let listener = Listener {
            ui: Arc::default(),
            told,
        };
        command.arg("--embed").kill_on_drop(true);
        let (nvim, _io, child) =
            nvim_rs::create::tokio::new_child_cmd(&mut command, listener).await?;
        // Asked before the UI attaches, these come before the user's own
        // configuration, which may change them.
        let channel = nvim
            .get_api_info()
            .await?
            .first()
            .and_then(Value::as_i64)
            .unwrap_or(0);
        let background = match start.background {
            Some(Background::Light) => Value::from("light"),
            Some(Background::Dark) => Value::from("dark"),
            None => Value::Nil,
        };
        nvim.exec_lua(
            DEFAULTS,
            vec![Value::from(channel), Value::from(start.read), background],
        )
        .await?;
        let mut options = UiAttachOptions::new();
        options
            .set_rgb(true)
            .set_linegrid_external(true)
            .set_popupmenu_external(true)
            .set_cmdline_external(true)
            .set_messages_external(true);
        nvim.ui_attach(columns.into(), rows.max(1).into(), &options)
            .await?;
        let editor = Self {
            nvim,
            _child: child,
        };
        editor.set(text).await?;
        if start.read {
            editor.nvim.exec_lua(READ, vec![]).await?;
        }
        Ok(editor)
    }

    /// Types `keys`, in Vim's key notation.
    pub async fn keys(&self, keys: &str) -> Result<(), Error> {
        // Neovim takes no more than its input buffer holds, typing what it
        // took, and does not take the rest later while it is asked again;
        // keys beyond what it surely takes are refused before any is typed.
        if keys.len() > KEYS_AT_ONCE {
            return Err(format!(
                "{} bytes of keys are more than {KEYS_AT_ONCE} at once; paste text that long",
                keys.len()
            )
            .into());
        }
        self.nvim.input(keys).await?;
        Ok(())
    }

    /// Puts `text` in as pasted: as it is, not read as keys.
    pub async fn paste(&self, text: &str) -> Result<(), Error> {
        self.nvim.paste(text, true, -1).await?;
        Ok(())
    }

    pub async fn resize(&self, columns: u16, rows: u16) -> Result<(), Error> {
        self.nvim
            .ui_try_resize(columns.into(), rows.max(1).into())
            .await?;
        Ok(())
    }

    /// What it holds.
    pub async fn text(&self) -> Result<String, Error> {
        let text = self.nvim.exec_lua(TEXT, vec![]).await?;
        Ok(text.as_str().unwrap_or_default().to_string())
    }

    /// Offers `items` as what completes `word`, which starts `column` bytes
    /// into the cursor's line, while that is still the word written.
    pub async fn offer(&self, word: &str, column: u32, items: &[Offered]) -> Result<(), Error> {
        let items = items
            .iter()
            .map(|item| {
                Value::Map(vec![
                    (Value::from("word"), Value::from(item.word.as_str())),
                    (Value::from("abbr"), Value::from(item.abbr.as_str())),
                    (Value::from("menu"), Value::from(item.menu.as_str())),
                ])
            })
            .collect();
        self.nvim
            .exec_lua(
                OFFER,
                vec![Value::from(word), Value::from(column), Value::Array(items)],
            )
            .await?;
        Ok(())
    }

    /// Holds `text` in place of what it held.
    pub async fn set(&self, text: &str) -> Result<(), Error> {
        self.nvim.exec_lua(SET, vec![Value::from(text)]).await?;
        Ok(())
    }
}
