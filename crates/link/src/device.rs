//! This computer as a device of other machines: the key it pairs and links
//! with, kept in its state folder, and reaching their servers over TCP.

use std::io::{self, Write};
use std::net::{Ipv6Addr, SocketAddr};
use std::path::Path;
use std::time::Duration;

use tokio::net::TcpStream;

use crate::Identity;

const KEY: &str = "device.key";
/// Where a machine's server links paired devices unless it was told otherwise.
const PORT: u16 = 7413;
const REACH: Duration = Duration::from_secs(10);

/// The key this computer pairs and links with, made the first time it is
/// needed and readable by this user alone.
pub fn device_identity(state: impl AsRef<Path>) -> Result<Identity, String> {
    let state = state.as_ref();
    let path = state.join(KEY);
    let failed = |e: io::Error| format!("{}: {e}", path.display());
    match read_key(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            std::fs::create_dir_all(state).map_err(|e| format!("{}: {e}", state.display()))?;
            // Put in place whole, as the command line and the app's windows
            // may each come to make it at once; the first one there is kept.
            let mut made = tempfile::NamedTempFile::new_in(state).map_err(failed)?;
            made.write_all(&Identity::generate().secret())
                .map_err(failed)?;
            match made.persist_noclobber(&path) {
                Err(e) if e.error.kind() != io::ErrorKind::AlreadyExists => Err(failed(e.error)),
                _ => read_key(&path).map_err(failed),
            }
        }
        read => read.map_err(failed),
    }
}

fn read_key(path: &Path) -> io::Result<Identity> {
    let secret: [u8; 32] = std::fs::read(path)?
        .try_into()
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "not a key"))?;
    Ok(Identity::from_secret(secret))
}

/// `address` with the port paired devices link at when it names none.
pub fn with_port(address: impl AsRef<str>) -> String {
    let address = address.as_ref();
    if address.parse::<Ipv6Addr>().is_ok() {
        return format!("[{address}]:{PORT}");
    }
    let bracketed = address.starts_with('[') && address.ends_with(']');
    let has_port = !bracketed
        && address.rsplit_once(':').is_some_and(|(host, port)| {
            !host.is_empty() && port.parse::<u16>().is_ok() && !host.contains(':')
        });
    if has_port || address.parse::<SocketAddr>().is_ok() {
        address.to_string()
    } else {
        format!("{address}:{PORT}")
    }
}

/// Connects to `address`, noticing within a minute a machine that stops
/// answering: the link sends nothing while a client waits, and a peer
/// gone without a word would otherwise hold it for hours.
pub async fn reach(address: impl AsRef<str>) -> io::Result<TcpStream> {
    let stream = tokio::time::timeout(REACH, TcpStream::connect(address.as_ref()))
        .await
        .map_err(|_| io::Error::new(io::ErrorKind::TimedOut, "it did not answer"))??;
    let alive = socket2::TcpKeepalive::new()
        .with_time(Duration::from_secs(15))
        .with_interval(Duration::from_secs(5))
        .with_retries(6);
    socket2::SockRef::from(&stream).set_tcp_keepalive(&alive)?;
    Ok(stream)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(unix)]
    #[test]
    fn the_key_is_made_once_and_kept_for_this_user_alone() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        let first = device_identity(&state).unwrap();
        let again = device_identity(&state).unwrap();
        assert_eq!(first.fingerprint(), again.fingerprint());
        let mode = std::fs::metadata(state.join(KEY))
            .unwrap()
            .permissions()
            .mode();
        assert_eq!(mode & 0o777, 0o600);
    }

    #[test]
    fn a_file_that_holds_no_key_is_refused_and_left_as_it_is() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(KEY), b"short").unwrap();
        assert!(device_identity(dir.path()).is_err());
        assert_eq!(std::fs::read(dir.path().join(KEY)).unwrap(), b"short");
    }

    #[test]
    fn an_address_without_a_port_links_where_servers_listen() {
        for (typed, linked) in [
            ("build.example", "build.example:7413"),
            ("build.example:9000", "build.example:9000"),
            ("10.0.0.2", "10.0.0.2:7413"),
            ("[::1]:9000", "[::1]:9000"),
            ("[::1]", "[::1]:7413"),
            ("fd00::1", "[fd00::1]:7413"),
        ] {
            assert_eq!(with_port(typed), linked);
        }
    }
}
