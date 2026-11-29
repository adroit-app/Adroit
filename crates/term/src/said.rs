//! What a terminal host says of itself beside its socket: the process, its
//! build and the versions of the terminal protocol it speaks, read by the
//! work hosts that judge it and the windows that show it.

use std::path::{Path, PathBuf};

/// What a terminal host said beside its socket.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Said {
    /// The process that said it.
    pub pid: u32,
    pub build: String,
    pub speaks: Vec<u32>,
}

/// Where the terminal host at `socket` says what it speaks. A host from
/// before protocols had versions wrote its build elsewhere, and so says none.
pub fn says_path(socket: &Path) -> PathBuf {
    socket.with_extension("speaks")
}

/// Say beside `socket` what the process serving there speaks.
pub fn say(socket: &Path, said: &Said) -> std::io::Result<()> {
    let versions: Vec<String> = said.speaks.iter().map(u32::to_string).collect();
    adroit_sys::fs::replace(
        says_path(socket),
        format!(
            "pid {}\nbuild {}\nspeaks {}\n",
            said.pid,
            said.build,
            versions.join(" ")
        ),
        0o644,
    )
}

/// What was said last beside `socket`.
pub fn said(socket: &Path) -> Option<Said> {
    let text = std::fs::read_to_string(says_path(socket)).ok()?;
    let field = |key: &str| {
        text.lines()
            .find_map(|line| line.strip_prefix(key)?.strip_prefix(' '))
    };
    Some(Said {
        pid: field("pid")?.parse().ok()?,
        build: field("build")?.into(),
        speaks: field("speaks")?
            .split_whitespace()
            .map(str::parse)
            .collect::<Result<_, _>>()
            .ok()?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn saying(pid: u32, build: &str, speaks: &[u32]) -> Said {
        Said {
            pid,
            build: build.into(),
            speaks: speaks.to_vec(),
        }
    }

    #[test]
    fn what_a_terminal_host_says_beside_its_socket_is_read_back() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("daemon.sock");
        assert_eq!(said(&socket), None);
        let saying = saying(42, "0.3.0 (v0.2.0-4-gabc)", &[1, 2]);
        say(&socket, &saying).unwrap();
        assert_eq!(said(&socket), Some(saying));
    }

    #[test]
    fn the_build_a_host_from_before_versions_wrote_says_no_version() {
        let dir = tempfile::tempdir().unwrap();
        let socket = dir.path().join("daemon.sock");
        std::fs::write(socket.with_extension("build"), "42\n0.3.0\n").unwrap();
        assert_eq!(said(&socket), None);
    }

    #[tokio::test]
    async fn a_daemon_s_build_is_what_the_process_listening_said_and_none_from_another() {
        let dir = tempfile::Builder::new()
            .prefix("adroit-")
            .tempdir_in(adroit_sys::local::temp_dir())
            .unwrap();
        let socket = dir.path().join("d.sock");
        let daemon = crate::Daemon::new(&socket);
        say(&socket, &saying(std::process::id(), "0.3.0", &[1])).unwrap();
        assert_eq!(daemon.build(), None, "none listens");
        let _listener = adroit_sys::local::Listener::bind(&socket).unwrap();
        assert_eq!(daemon.build().as_deref(), Some("0.3.0"));
        say(&socket, &saying(1, "0.2.0", &[1])).unwrap();
        assert_eq!(daemon.build(), None, "left by a host gone before");
        assert_eq!(crate::Daemon::forwarded(&socket).build(), None);
    }
}
