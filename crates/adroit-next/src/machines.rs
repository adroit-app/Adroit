//! The other machines this computer's command line was paired with, kept in
//! its state folder with the key it pairs and links with, and reaching one of
//! them in place of this machine's own server.

use std::path::Path;
use std::sync::OnceLock;
use std::time::Duration;

use adroit_link::{
    Connection, Fingerprint, PairError, PairingCode, byte_stream, device_identity,
    reach as reach_at, with_port,
};
use serde::{Deserialize, Serialize};

const CATALOG: &str = "machines.toml";

/// A machine besides this one.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Machine {
    /// What this computer calls it.
    pub(crate) name: String,
    /// Where it links paired devices: a host and a port.
    pub(crate) address: String,
    /// The fingerprint of its key.
    pub(crate) server: Fingerprint,
}

#[derive(Default, Serialize, Deserialize)]
struct Catalog {
    #[serde(default)]
    machines: Vec<Machine>,
}

fn read(state: &Path) -> Result<Catalog, String> {
    let path = state.join(CATALOG);
    match std::fs::read_to_string(&path) {
        Ok(text) => toml::from_str(&text).map_err(|e| format!("{}: {e}", path.display())),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Catalog::default()),
        Err(e) => Err(format!("{}: {e}", path.display())),
    }
}

fn write(state: &Path, catalog: &Catalog) -> Result<(), String> {
    let text = toml::to_string(catalog).map_err(|e| e.to_string())?;
    let path = state.join(CATALOG);
    let kept = state.join(format!(".{CATALOG}.new"));
    std::fs::write(&kept, text).map_err(|e| format!("{}: {e}", kept.display()))?;
    std::fs::rename(&kept, &path).map_err(|e| format!("{}: {e}", path.display()))
}

pub(crate) fn list(state: &Path) -> Result<Vec<Machine>, String> {
    Ok(read(state)?.machines)
}

/// The machine called `name`.
pub(crate) fn named(state: &Path, name: &str) -> Result<Machine, String> {
    list(state)?
        .into_iter()
        .find(|machine| machine.name == name)
        .ok_or_else(|| {
            format!("no machine is called {name}: `adroit-next machine list` lists them")
        })
}

/// Keeps `machine`. One kept already under its key takes the new address and
/// keeps its name; a name another machine has is refused.
pub(crate) fn keep(state: &Path, machine: Machine) -> Result<Machine, String> {
    let mut catalog = read(state)?;
    if let Some(kept) = catalog
        .machines
        .iter_mut()
        .find(|kept| kept.server == machine.server)
    {
        kept.address = machine.address;
        let kept = kept.clone();
        write(state, &catalog)?;
        return Ok(kept);
    }
    if catalog
        .machines
        .iter()
        .any(|kept| kept.name == machine.name)
    {
        return Err(format!("another machine is called {}", machine.name));
    }
    catalog.machines.push(machine.clone());
    write(state, &catalog)?;
    Ok(machine)
}

pub(crate) fn rename(state: &Path, name: &str, to: &str) -> Result<(), String> {
    let mut catalog = read(state)?;
    if name != to && catalog.machines.iter().any(|kept| kept.name == to) {
        return Err(format!("another machine is called {to}"));
    }
    let machine = catalog
        .machines
        .iter_mut()
        .find(|kept| kept.name == name)
        .ok_or_else(|| format!("no machine is called {name}"))?;
    machine.name = to.to_string();
    write(state, &catalog)
}

pub(crate) fn remove(state: &Path, name: &str) -> Result<(), String> {
    let mut catalog = read(state)?;
    let before = catalog.machines.len();
    catalog.machines.retain(|kept| kept.name != name);
    if catalog.machines.len() == before {
        return Err(format!("no machine is called {name}"));
    }
    write(state, &catalog)
}

/// What a machine is called unless the user names it: its host.
pub(crate) fn host_name(address: &str) -> String {
    let address = address.trim_start_matches('[');
    let host = address
        .rsplit_once(':')
        .filter(|(_, port)| port.parse::<u16>().is_ok())
        .map_or(address, |(host, _)| host);
    let host = host.trim_end_matches(']');
    if host.parse::<std::net::IpAddr>().is_ok() {
        return host.to_string();
    }
    host.split('.').next().unwrap_or(host).to_string()
}

/// Pairs with the machine at `address`, showing `code` through `told` once
/// the machine opens pairing, and keeps it under `name`.
pub(crate) async fn add(
    state: &Path,
    address: &str,
    name: Option<&str>,
    told: impl Fn(&PairingCode),
) -> Result<Machine, String> {
    let identity = device_identity(state)?;
    let address = with_port(address);
    let code = PairingCode::generate();
    told(&code);
    let device = format!("{} (command line)", local_host());
    let server = loop {
        let stream = reach_at(&address)
            .await
            .map_err(|e| format!("cannot reach {address}: {e}"))?;
        let (read, write) = byte_stream(stream);
        match adroit_link::pair(read, write, &identity, &device, &code, || {}).await {
            Ok(server) => break server,
            // Asked again until the user opens pairing on the machine.
            Err(PairError::Closed | PairError::Busy) => {
                tokio::time::sleep(Duration::from_secs(2)).await;
            }
            Err(e) => return Err(format!("not paired with {address}: {e}")),
        }
    };
    keep(
        state,
        Machine {
            name: name.map_or_else(|| host_name(&address), str::to_string),
            address,
            server,
        },
    )
}

fn local_host() -> String {
    let mut name = [0u8; 256];
    // SAFETY: the buffer is as long as the length given.
    let done = unsafe { libc::gethostname(name.as_mut_ptr().cast(), name.len()) } == 0;
    let end = name.iter().position(|b| *b == 0).unwrap_or(name.len());
    done.then(|| String::from_utf8_lossy(&name[..end]).into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| "this computer".into())
}

/// The name of the machine `session` and `terminal` commands act on in place
/// of this machine's own server, set once from `--machine` before they run.
static ELSEWHERE: OnceLock<String> = OnceLock::new();

/// Makes the commands that follow act on the machine called `name`, looked
/// up among those kept in the state folder each command names.
pub(crate) fn reach(name: &str) {
    let _ = ELSEWHERE.set(name.to_string());
}

/// The name of the machine the commands act on, if not this one: reading
/// this computer's own folders would not describe it.
pub(crate) fn elsewhere() -> Option<&'static str> {
    ELSEWHERE.get().map(String::as_str)
}

/// Links to the machine the commands act on elsewhere, if any, with the key
/// and the machines kept in `state`.
pub(crate) async fn link_elsewhere(state: &Path) -> Option<Result<Connection, String>> {
    let name = elsewhere()?;
    Some(
        async {
            let machine = named(state, name)?;
            let identity = device_identity(state)?;
            let stream = reach_at(&machine.address).await.map_err(|e| {
                format!("cannot reach {} at {}: {e}", machine.name, machine.address)
            })?;
            let (read, write) = byte_stream(stream);
            adroit_link::connect(read, write, &identity, machine.server)
                .await
                .map_err(|e| format!("{} did not admit this computer: {e}", machine.name))
        }
        .await,
    )
}

#[cfg(test)]
mod tests {
    use adroit_link::Identity;

    use super::*;

    fn machine(name: &str, address: &str, key: u8) -> Machine {
        Machine {
            name: name.into(),
            address: address.into(),
            server: Identity::from_secret([key; 32]).fingerprint(),
        }
    }

    #[test]
    fn machines_are_kept_renamed_and_removed_by_name() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path();
        assert_eq!(list(state).unwrap(), vec![]);
        keep(state, machine("build", "build.example:7413", 1)).unwrap();
        keep(state, machine("pi", "pi.example:7413", 2)).unwrap();
        rename(state, "build", "build box").unwrap();
        assert_eq!(
            named(state, "build box").unwrap().address,
            "build.example:7413"
        );
        assert!(named(state, "build").is_err());
        remove(state, "pi").unwrap();
        assert_eq!(
            list(state).unwrap(),
            vec![machine("build box", "build.example:7413", 1)]
        );
        assert!(remove(state, "pi").is_err());
    }

    #[test]
    fn pairing_again_moves_a_kept_machine_and_names_stay_distinct() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path();
        keep(state, machine("build", "old.example:7413", 1)).unwrap();
        let kept = keep(state, machine("other name", "new.example:7413", 1)).unwrap();
        assert_eq!(kept, machine("build", "new.example:7413", 1));
        assert!(keep(state, machine("build", "pi.example:7413", 2)).is_err());
        keep(state, machine("pi", "pi.example:7413", 2)).unwrap();
        assert!(rename(state, "pi", "build").is_err());
    }

    #[test]
    fn a_machine_is_called_by_its_host_unless_named() {
        assert_eq!(host_name("build.tail.ts.net:7413"), "build");
        assert_eq!(host_name("10.0.0.2:7413"), "10.0.0.2");
    }
}
