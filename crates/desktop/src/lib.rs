//! What the desktop app's shell does for its page, apart from the app
//! framework that draws it: holding Adroit Link to each machine, and
//! carrying the messages of the streams the page opens on them.

pub mod carry;

use std::path::{Path, PathBuf};

use adroit_link::{
    Connection, Fingerprint, Identity, PairingCode, byte_stream, connect, device_identity, local,
    pair, reach, with_port,
};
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

/// Links to the server with the key `server` on another machine, at `address`,
/// as the device this computer paired with it as. The key is the one in
/// `state`, which the command line links with too.
pub async fn link_machine(state: &Path, address: &str, server: &str) -> Result<Connection, String> {
    let server: Fingerprint = server.parse().map_err(|e| format!("{e}"))?;
    let identity = device_identity(state)?;
    let address = with_port(address);
    let stream = reach(&address)
        .await
        .map_err(|e| format!("cannot reach {address}: {e}"))?;
    let (read, write) = byte_stream(stream);
    connect(read, write, &identity, server)
        .await
        .map_err(|e| e.to_string())
}

/// Asks the machine at `address` once to pair with this computer, calling
/// `queued` when its user can type `code` there, and gives its server's key.
pub async fn pair_machine(
    state: &Path,
    address: &str,
    code: &str,
    queued: impl FnOnce(),
) -> Result<String, String> {
    let code: PairingCode = code.parse().map_err(|e| format!("{e}"))?;
    let identity = device_identity(state)?;
    let address = with_port(address);
    let stream = reach(&address)
        .await
        .map_err(|e| format!("cannot reach {address}: {e}"))?;
    let (read, write) = byte_stream(stream);
    pair(read, write, &identity, &host_name(), &code, queued)
        .await
        .map(|server| server.to_string())
        .map_err(|e| e.to_string())
}

/// What this machine calls itself: the computer name on macOS, elsewhere its
/// host name before any domain.
pub fn host_name() -> String {
    computer_name()
        .or_else(|| {
            let mut name = [0u8; 256];
            // SAFETY: the buffer is as long as the length given.
            let done = unsafe { libc::gethostname(name.as_mut_ptr().cast(), name.len()) } == 0;
            let end = name.iter().position(|b| *b == 0).unwrap_or(name.len());
            done.then(|| host_label(&String::from_utf8_lossy(&name[..end])))
                .flatten()
        })
        .unwrap_or_else(|| "This computer".into())
}

/// The name macOS shows for the computer in its settings, which its host
/// name need not resemble.
#[cfg(target_os = "macos")]
fn computer_name() -> Option<String> {
    let out = std::process::Command::new("/usr/sbin/scutil")
        .args(["--get", "ComputerName"])
        .output()
        .ok()?;
    out.status
        .success()
        .then(|| shown_name(&String::from_utf8_lossy(&out.stdout)))
        .flatten()
}

#[cfg(not(target_os = "macos"))]
fn computer_name() -> Option<String> {
    None
}

/// A host name's first label, as a name to show.
fn host_label(host: &str) -> Option<String> {
    shown_name(host.split('.').next()?)
}

/// `name` without the characters that cannot be shown, if anything is left.
fn shown_name(name: &str) -> Option<String> {
    let name: String = name.chars().filter(|c| !c.is_control()).collect();
    let name = name.trim();
    (!name.is_empty()).then(|| name.to_string())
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

/// The `adroit-next` program beside the app's own, as a bundle puts it, or
/// else the one on the search path.
pub fn program() -> PathBuf {
    std::env::current_exe()
        .ok()
        .map(|app| app.with_file_name("adroit-next"))
        .filter(|beside| beside.is_file())
        .unwrap_or_else(|| PathBuf::from("adroit-next"))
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

/// The PATH the user's login shell `shell` sets up, where the agents a user
/// installed are found. An app started from the Finder or the Dock has only
/// the system's PATH, and the service keeps the PATH it was enabled with.
/// The last line is taken, past whatever the shell's startup prints.
pub async fn login_path(shell: impl AsRef<Path>) -> Option<String> {
    let run = tokio::process::Command::new(shell.as_ref())
        .args(["-l", "-i", "-c", "/usr/bin/printenv PATH"])
        .stdin(std::process::Stdio::null())
        .stderr(std::process::Stdio::null())
        .kill_on_drop(true)
        .output();
    let ran = tokio::time::timeout(std::time::Duration::from_secs(10), run)
        .await
        .ok()?
        .ok()?;
    if !ran.status.success() {
        return None;
    }
    String::from_utf8_lossy(&ran.stdout)
        .lines()
        .map(str::trim)
        .rfind(|line| !line.is_empty())
        .map(String::from)
}

/// The program called `name` that a shell with `path` as its PATH would run:
/// the first executable file of that name in its folders.
pub fn program_on(name: &str, path: &str) -> Option<std::path::PathBuf> {
    use std::os::unix::fs::PermissionsExt;
    std::env::split_paths(path)
        .filter(|folder| folder.is_absolute())
        .map(|folder| folder.join(name))
        .find(|program| {
            std::fs::metadata(program)
                .is_ok_and(|meta| meta.is_file() && meta.permissions().mode() & 0o111 != 0)
        })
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

#[cfg(test)]
mod tests {
    use super::*;

    fn shell(script: &str) -> tempfile::TempDir {
        let dir = tempfile::tempdir().unwrap();
        // Not written from here: a child another test forks meanwhile would
        // hold the file open for writing, and Linux runs no such program.
        let wrote = std::process::Command::new("/bin/sh")
            .args(["-c", "printf '%s' \"$1\" > \"$0\" && chmod 755 \"$0\""])
            .arg(dir.path().join("shell"))
            .arg(format!("#!/bin/sh\n{script}\n"))
            .status()
            .unwrap();
        assert!(wrote.success());
        dir
    }

    #[tokio::test]
    async fn the_login_path_is_what_the_shell_sets_up_past_what_its_startup_prints() {
        let dir = shell(
            "for word; do command=$word; done\n\
             echo 'Welcome to the shell'\n\
             PATH=/opt/agents/bin:/usr/bin; export PATH\n\
             eval \"$command\"",
        );
        assert_eq!(
            login_path(dir.path().join("shell")).await.as_deref(),
            Some("/opt/agents/bin:/usr/bin")
        );
    }

    #[tokio::test]
    async fn a_shell_that_fails_gives_no_login_path() {
        let dir = shell("echo /opt/agents/bin; exit 1");
        assert_eq!(login_path(dir.path().join("shell")).await, None);
        assert_eq!(login_path(dir.path().join("missing")).await, None);
    }

    #[test]
    fn a_program_is_found_in_the_first_folder_of_the_path_that_runs_it() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let (none, plain, first, second) = (
            dir.path().join("none"),
            dir.path().join("plain"),
            dir.path().join("first"),
            dir.path().join("second"),
        );
        for folder in [&plain, &first, &second] {
            std::fs::create_dir(folder).unwrap();
        }
        std::fs::write(plain.join("nvim"), "").unwrap();
        for folder in [&first, &second] {
            let program = folder.join("nvim");
            std::fs::write(&program, "").unwrap();
            std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        }
        let path = |folders: &[&Path]| {
            std::env::join_paths(folders)
                .unwrap()
                .into_string()
                .unwrap()
        };

        assert_eq!(
            program_on("nvim", &path(&[&none, &plain, &first, &second])),
            Some(first.join("nvim"))
        );
        assert_eq!(program_on("nvim", &path(&[&none, &plain])), None);
        assert_eq!(program_on("nvim", ""), None);
    }

    #[test]
    fn a_name_keeps_only_what_can_be_shown() {
        assert_eq!(shown_name("R9X\u{5}\n"), Some("R9X".into()));
        assert_eq!(shown_name("  My Mac  "), Some("My Mac".into()));
        assert_eq!(shown_name("\u{5}"), None);
        assert_eq!(shown_name(""), None);
    }

    #[test]
    fn a_host_name_is_named_by_its_first_label() {
        assert_eq!(host_label("build.tail.ts.net"), Some("build".into()));
        assert_eq!(host_label("R9X\u{5}"), Some("R9X".into()));
        assert_eq!(host_label(".local"), None);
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
