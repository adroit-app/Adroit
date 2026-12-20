//! The clients a server knows: those that paired, when each did and when it
//! last linked.

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::Fingerprint;
use crate::key::private_dir;

/// What a server asks of the record of the clients it knows.
pub trait Peers: Send + Sync {
    fn knows(&self, client: &Fingerprint) -> bool;
    /// Records `client` under `name`, replacing what was recorded for it.
    fn enroll(&self, client: Fingerprint, name: &str) -> io::Result<()>;
}

/// A client a server knows, as it is recorded.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Peer {
    pub name: String,
    /// When it paired, in milliseconds since the Unix epoch; unknown of one
    /// that paired before this was kept.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub paired_ms: Option<u64>,
    /// When it last was linked, as `paired_ms` is written.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linked_ms: Option<u64>,
}

/// What servers once recorded each client of their own user under, with a new
/// key every time one linked.
const OWN_USER: &str = "this machine";

/// The known clients, kept in a JSON file readable by the server's user alone
/// and written whole on every change.
pub struct PeerFile {
    path: PathBuf,
    peers: Mutex<BTreeMap<Fingerprint, Peer>>,
}

impl PeerFile {
    pub fn open(path: impl Into<PathBuf>) -> io::Result<Self> {
        let path = path.into();
        let mut peers: BTreeMap<Fingerprint, Peer> = match std::fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error))?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => BTreeMap::new(),
            Err(error) => return Err(error),
        };
        // No such key links again, and a device that paired under that name
        // since has when it did.
        peers.retain(|_, peer| peer.name != OWN_USER || peer.paired_ms.is_some());
        Ok(Self {
            path,
            peers: Mutex::new(peers),
        })
    }

    pub fn list(&self) -> BTreeMap<Fingerprint, Peer> {
        self.peers.lock().unwrap().clone()
    }

    /// Keeps that `client` is linked now, if it is known.
    pub fn linked(&self, client: &Fingerprint) -> io::Result<()> {
        let mut peers = self.peers.lock().unwrap();
        let mut after = peers.clone();
        let Some(peer) = after.get_mut(client) else {
            return Ok(());
        };
        peer.linked_ms = Some(now_ms());
        write(&self.path, &after)?;
        *peers = after;
        Ok(())
    }

    /// Forgets `client`; it must pair again to link.
    pub fn forget(&self, client: &Fingerprint) -> io::Result<bool> {
        let mut peers = self.peers.lock().unwrap();
        if !peers.contains_key(client) {
            return Ok(false);
        }
        let mut after = peers.clone();
        after.remove(client);
        write(&self.path, &after)?;
        *peers = after;
        Ok(true)
    }
}

impl Peers for PeerFile {
    fn knows(&self, client: &Fingerprint) -> bool {
        self.peers.lock().unwrap().contains_key(client)
    }

    fn enroll(&self, client: Fingerprint, name: &str) -> io::Result<()> {
        // Known only once on disk, so a key whose record failed to write is
        // not admitted either.
        let mut peers = self.peers.lock().unwrap();
        let mut after = peers.clone();
        after.insert(
            client,
            Peer {
                name: name.into(),
                paired_ms: Some(now_ms()),
                linked_ms: None,
            },
        );
        write(&self.path, &after)?;
        *peers = after;
        Ok(())
    }
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .try_into()
        .unwrap_or(u64::MAX)
}

/// Writes `value` to `path` whole, so a reader sees the old file or the new
/// one, never a part.
pub(crate) fn write(path: &Path, value: &impl Serialize) -> io::Result<()> {
    let dir = path.parent().unwrap_or(Path::new("."));
    private_dir(dir)?;
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer_pretty(&mut file, value)?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Identity;

    #[test]
    fn an_enrolled_client_is_known_after_the_file_is_read_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("state/peers.json");
        let client = Identity::generate().fingerprint();
        let peers = PeerFile::open(&path).unwrap();
        assert!(!peers.knows(&client));
        peers.enroll(client, "laptop").unwrap();
        let again = PeerFile::open(&path).unwrap();
        assert!(again.knows(&client));
        assert_eq!(again.list()[&client].name, "laptop");
    }

    #[test]
    fn when_a_client_paired_and_last_linked_is_kept() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peers.json");
        let client = Identity::generate().fingerprint();
        let before = now_ms();
        let peers = PeerFile::open(&path).unwrap();
        peers.enroll(client, "laptop").unwrap();
        assert_eq!(peers.list()[&client].linked_ms, None);

        peers.linked(&client).unwrap();

        let kept = PeerFile::open(&path).unwrap().list()[&client].clone();
        let times = before..=now_ms();
        assert!(times.contains(&kept.paired_ms.unwrap()));
        assert!(times.contains(&kept.linked_ms.unwrap()));
    }

    #[test]
    fn a_client_that_is_not_known_is_not_recorded_by_linking() {
        let dir = tempfile::tempdir().unwrap();
        let peers = PeerFile::open(dir.path().join("peers.json")).unwrap();
        peers.linked(&Identity::generate().fingerprint()).unwrap();
        assert!(peers.list().is_empty());
    }

    #[test]
    fn keys_once_recorded_for_the_servers_own_user_are_dropped_and_devices_stay() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peers.json");
        let [own, phone, named_alike] = [(); 3].map(|()| Identity::generate().fingerprint());
        std::fs::write(
            &path,
            format!(
                r#"{{"{own}":{{"name":"this machine"}},"{phone}":{{"name":"iPhone"}},
                "{named_alike}":{{"name":"this machine","paired_ms":1}}}}"#
            ),
        )
        .unwrap();

        let peers = PeerFile::open(&path).unwrap();

        assert!(!peers.knows(&own));
        assert!(peers.knows(&phone));
        assert!(peers.knows(&named_alike));
    }

    #[cfg(unix)]
    #[test]
    fn a_client_whose_record_failed_to_write_is_not_known() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        std::fs::create_dir(&state).unwrap();
        let peers = PeerFile::open(state.join("peers.json")).unwrap();
        std::fs::set_permissions(&state, std::fs::Permissions::from_mode(0o500)).unwrap();
        let client = Identity::generate().fingerprint();
        let enrolled = peers.enroll(client, "laptop");
        std::fs::set_permissions(&state, std::fs::Permissions::from_mode(0o700)).unwrap();
        assert!(enrolled.is_err());
        assert!(!peers.knows(&client));
    }

    #[test]
    fn a_forgotten_client_is_not_known() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("peers.json");
        let client = Identity::generate().fingerprint();
        let peers = PeerFile::open(&path).unwrap();
        peers.enroll(client, "phone").unwrap();
        assert!(peers.forget(&client).unwrap());
        assert!(!peers.forget(&client).unwrap());
        assert!(!PeerFile::open(&path).unwrap().knows(&client));
    }
}
