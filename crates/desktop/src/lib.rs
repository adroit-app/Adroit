//! What the desktop app's shell does for its page, apart from the app
//! framework that draws it: holding Adroit Link to each machine, and
//! carrying the messages of the streams the page opens on them.

pub mod carry;
pub mod editors;

use std::path::Path;

use adroit_link::{Connection, Identity, byte_stream, connect, local};
use tokio::net::UnixStream;

/// Links to the server whose state folder is `state`, on this machine, as a
/// client of its own user: such a client is admitted with no pairing, so a
/// key of its own each time needs nothing kept.
pub async fn link_home(state: &Path) -> Result<Connection, String> {
    let socket = state.join(local::SOCKET_FILE);
    let stream = UnixStream::connect(&socket)
        .await
        .map_err(|e| format!("no server listens on {}: {e}", socket.display()))?;
    let server = local::server_in(state).map_err(|e| e.to_string())?;
    let (read, write) = byte_stream(stream);
    connect(read, write, &Identity::generate(), server)
        .await
        .map_err(|e| e.to_string())
}

/// The fingerprint of the server whose state folder is `state`, while it
/// runs: the record a server leaves outlives it, so a socket that listens is
/// what tells it still runs.
pub async fn home_server(state: &Path) -> Result<String, String> {
    let server = local::server_in(state)
        .map_err(|e| format!("no server has run in {}: {e}", state.display()))?;
    let socket = state.join(local::SOCKET_FILE);
    UnixStream::connect(&socket)
        .await
        .map_err(|e| format!("the server is not running: {e}"))?;
    Ok(server.to_string())
}

/// What this machine calls itself, its host name before any domain.
pub fn host_name() -> String {
    let mut name = [0u8; 256];
    // SAFETY: the buffer is as long as the length given.
    let done = unsafe { libc::gethostname(name.as_mut_ptr().cast(), name.len()) } == 0;
    let end = name.iter().position(|b| *b == 0).unwrap_or(name.len());
    let name = String::from_utf8_lossy(&name[..end]);
    match name.split('.').next() {
        Some(short) if done && !short.is_empty() => short.to_string(),
        _ => "This computer".into(),
    }
}

/// The state folder of this machine's server, as the server finds it: under
/// `XDG_STATE_HOME` when that is absolute, else under the home folder.
pub fn state_folder(
    xdg_state_home: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
) -> Option<std::path::PathBuf> {
    let base = xdg_state_home
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| home.map(|home| std::path::PathBuf::from(home).join(".local/state")))?;
    Some(base.join("adroit-next"))
}

/// Starts this machine's server as the user's service with `program`, the
/// `adroit-next` program, and says why when it did not start.
pub async fn start_server(mut program: tokio::process::Command) -> Result<(), String> {
    let ran = program
        .args(["service", "enable"])
        .stdin(std::process::Stdio::null())
        .output()
        .await
        .map_err(|e| format!("adroit-next could not be run: {e}"))?;
    if ran.status.success() {
        return Ok(());
    }
    let why = String::from_utf8_lossy(&ran.stderr);
    Err(format!(
        "the server did not start ({}): {}",
        ran.status,
        why.trim()
    ))
}

/// `path`, to reveal in the system's file manager, when it names a whole
/// path that is there; the page names it, and a relative one would be read
/// against wherever the app happened to start.
pub fn revealable(path: &Path) -> Result<std::path::PathBuf, String> {
    if !path.is_absolute() {
        return Err(format!("not a whole path: {}", path.display()));
    }
    if !path.exists() {
        return Err(format!("nothing is at {}", path.display()));
    }
    Ok(path.to_path_buf())
}

/// The old Adroit's settings folder: under `XDG_CONFIG_HOME` when that is
/// absolute, else under the home folder.
pub fn old_config_folder(
    xdg_config_home: Option<std::ffi::OsString>,
    home: Option<std::ffi::OsString>,
) -> Option<std::path::PathBuf> {
    let base = xdg_config_home
        .map(std::path::PathBuf::from)
        .filter(|path| path.is_absolute())
        .or_else(|| home.map(|home| std::path::PathBuf::from(home).join(".config")))?;
    Some(base.join("adroit"))
}

/// What the old Adroit's window kept in `folder`, for the page to carry
/// over: its `keys.toml`, and its window settings, which it read from
/// `settings.toml` before it kept `window.toml`.
pub fn old_window_files(folder: &Path) -> serde_json::Value {
    let read = |name: &str| std::fs::read_to_string(folder.join(name)).ok();
    serde_json::json!({
        "keys": read("keys.toml"),
        "window": read("window.toml").or_else(|| read("settings.toml")),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_old_window_files_are_read_where_the_old_adroit_kept_them() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            old_window_files(dir.path()),
            serde_json::json!({"keys": null, "window": null})
        );
        std::fs::write(dir.path().join("settings.toml"), "zoom = 1.0\n").unwrap();
        std::fs::write(dir.path().join("keys.toml"), "[global]\n").unwrap();
        assert_eq!(
            old_window_files(dir.path()),
            serde_json::json!({"keys": "[global]\n", "window": "zoom = 1.0\n"})
        );
        std::fs::write(dir.path().join("window.toml"), "font_size = 13.0\n").unwrap();
        assert_eq!(old_window_files(dir.path())["window"], "font_size = 13.0\n");
        assert_eq!(
            old_config_folder(None, Some("/home/me".into())),
            Some("/home/me/.config/adroit".into())
        );
    }

    #[test]
    fn the_state_folder_is_found_where_the_server_keeps_it() {
        assert_eq!(
            state_folder(Some("/x/state".into()), Some("/home/me".into())),
            Some("/x/state/adroit-next".into())
        );
        assert_eq!(
            state_folder(Some("relative".into()), Some("/home/me".into())),
            Some("/home/me/.local/state/adroit-next".into())
        );
        assert_eq!(
            state_folder(None, Some("/home/me".into())),
            Some("/home/me/.local/state/adroit-next".into())
        );
        assert_eq!(state_folder(None, None), None);
    }

    #[test]
    fn only_a_folder_that_is_there_named_whole_is_revealed() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(revealable(dir.path()), Ok(dir.path().to_path_buf()));
        assert!(revealable(Path::new("relative/folder")).is_err());
        assert!(revealable(&dir.path().join("missing")).is_err());
    }
}
