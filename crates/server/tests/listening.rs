//! A client that finds one of the server's sockets can link to it.

use std::io::ErrorKind;
use std::os::unix::fs::FileTypeExt;
use std::os::unix::net::UnixStream;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use adroit_link::local;
use adroit_server::serve::listen;

/// Connects to `socket` the moment it appears, as a client that watches for
/// the server to come up does.
fn finder(socket: PathBuf) -> std::thread::JoinHandle<Result<(), ErrorKind>> {
    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(5);
        while !socket.exists() {
            if Instant::now() > deadline {
                return Err(ErrorKind::TimedOut);
            }
            std::thread::yield_now();
        }
        UnixStream::connect(&socket).map(drop).map_err(|e| e.kind())
    })
}

fn sockets_in(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap())
        .filter(|entry| entry.file_type().unwrap().is_socket())
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

/// The longest path a Unix socket can have on this system.
const LONGEST: usize = if cfg!(target_os = "macos") { 103 } else { 107 };

#[test]
fn a_state_folder_whose_sockets_are_as_long_as_a_socket_can_be_is_listened_in() {
    let base = tempfile::tempdir().unwrap();
    let room = LONGEST
        .checked_sub(base.path().as_os_str().len() + "/".len() + "/agent.sock".len())
        .expect("a temporary folder short enough to pad");
    let state = base.path().join("s".repeat(room));
    assert_eq!(state.join("agent.sock").as_os_str().len(), LONGEST);
    let listening = listen(&state).unwrap();
    assert!(UnixStream::connect(state.join("agent.sock")).is_ok());
    assert!(UnixStream::connect(state.join(local::SOCKET_FILE)).is_ok());
    drop(listening);
}

#[test]
fn a_socket_a_client_finds_is_listening() {
    for _ in 0..50 {
        let dir = tempfile::tempdir().unwrap();
        let link = finder(dir.path().join(local::SOCKET_FILE));
        let agent = finder(dir.path().join("agent.sock"));
        let listening = listen(dir.path()).unwrap();
        assert_eq!(link.join().unwrap(), Ok(()));
        assert_eq!(agent.join().unwrap(), Ok(()));
        let sockets = sockets_in(dir.path());
        assert!(sockets.contains(&"agent.sock".into()), "{sockets:?}");
        assert!(sockets.contains(&local::SOCKET_FILE.into()), "{sockets:?}");
        assert!(
            sockets.iter().all(|name| name.ends_with(".sock")),
            "a socket is left under the name it was bound by: {sockets:?}"
        );
        drop(listening);
    }
}
