//! adroit.nvim: prompts written in an embedded Neovim, the user's own, and
//! provided to windows as an editor.

pub mod editor;
pub mod serve;
pub mod ui;

pub use serve::{MANIFEST, run};
