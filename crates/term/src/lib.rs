//! The terminal host: a felis daemon that holds this machine's terminals
//! apart from the server, so a terminal outlives the window that opened it
//! and the server that started it, and the server's dealings with it.
//!
//! The server lists, starts and ends terminals, and attaches to one to carry
//! its screen to a window and the window's keys back. What an attached
//! terminal sends is passed on as felis frames, unread: drawing the screen is
//! the window's, with felis's own client code.

mod attach;
mod cwd;
mod error;
mod host;
mod id;

pub use attach::{Attached, Keys, Screen, input_of};
pub use error::{Error, Result};
pub use felis_protocol::messages::MAX_TAG_BYTES;
pub use host::{Capture, Host, Start, Terminal, WaitEnd};
pub use id::{id_of, name_of};

use std::ffi::OsString;
use std::path::Path;

/// Serves terminals at `socket` until the process ends: felis's own daemon,
/// run in this process the way a program that bundles felis runs it. It
/// writes its log to `daemon.log` beside the socket, and to standard error.
pub fn serve(socket: &Path) -> std::result::Result<(), String> {
    let argv: [OsString; 4] = [
        "adroit-next terminal-host".into(),
        "serve".into(),
        "--socket".into(),
        socket.into(),
    ];
    felis_daemon::cli::run_from(argv).map_err(|e| format!("{e:#}"))
}
