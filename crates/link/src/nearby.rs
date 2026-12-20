//! Machines finding each other on a local network: a server announces itself
//! over multicast DNS, and an app lists those it hears. What is heard only
//! suggests where to pair or link: a machine is trusted by its key alone.

use std::collections::{BTreeMap, HashMap};
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};

use mdns_sd::{IfKind, ServiceDaemon, ServiceEvent, ServiceInfo};

use crate::Fingerprint;
use crate::device::shown_name;

const SERVICE: &str = "_adroit-link._tcp.local.";
const NAME: &str = "name";
const KEY: &str = "key";
/// The most bytes of a name announced: a TXT string holds 255 with its key.
const LONGEST_NAME: usize = 200;

/// A server's announcement, withdrawn when this is dropped.
pub struct Announced(ServiceDaemon);

/// Announces on the local network that the server with the key `server`, on
/// the machine called `name`, links devices at `listens`. A server that
/// listens for this machine alone is not announced.
pub fn announce(
    server: &Fingerprint,
    name: &str,
    listens: SocketAddr,
) -> Result<Option<Announced>, String> {
    if listens.ip().is_loopback() {
        return Ok(None);
    }
    let daemon = ServiceDaemon::new().map_err(|e| e.to_string())?;
    let announced = Announced(daemon);
    // No other machine hears it there.
    let mut left_out = vec![IfKind::LoopbackV4, IfKind::LoopbackV6];
    if listens.is_ipv4() {
        // Nothing answers at the machine's IPv6 addresses.
        left_out.push(IfKind::IPv6);
    }
    announced
        .0
        .disable_interface(left_out)
        .map_err(|e| e.to_string())?;
    let info = service(server, name, listens)?;
    announced.0.register(info).map_err(|e| e.to_string())?;
    Ok(Some(announced))
}

impl Drop for Announced {
    fn drop(&mut self) {
        // Told to those listening, so they stop listing it at once.
        let _ = self.0.shutdown();
    }
}

fn service(server: &Fingerprint, name: &str, listens: SocketAddr) -> Result<ServiceInfo, String> {
    let key = server.to_string();
    // A name of its own: the machine's own host name is answered for by the
    // system, which would take a second answer for another machine's.
    let instance = format!("adroit-{}", &key[..16]);
    let host = format!("{instance}.local.");
    let mut end = name.len().min(LONGEST_NAME);
    while !name.is_char_boundary(end) {
        end -= 1;
    }
    let told = HashMap::from([
        (KEY.to_string(), key),
        (NAME.to_string(), name[..end].to_string()),
    ]);
    let info = if listens.ip().is_unspecified() {
        ServiceInfo::new(SERVICE, &instance, &host, "", listens.port(), told)
            .map(ServiceInfo::enable_addr_auto)
    } else {
        ServiceInfo::new(
            SERVICE,
            &instance,
            &host,
            listens.ip(),
            listens.port(),
            told,
        )
    };
    info.map_err(|e| e.to_string())
}

/// A server heard on the local network, as it tells of itself.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Found {
    pub server: Fingerprint,
    /// What its machine calls itself.
    pub name: String,
    /// Where it links devices, each an address and a port, the likeliest to
    /// be reached first.
    pub addresses: Vec<String>,
}

/// The servers heard on the local network, listened for until this is
/// dropped.
pub struct Nearby {
    daemon: ServiceDaemon,
    heard: Arc<Mutex<BTreeMap<String, Found>>>,
}

impl Nearby {
    pub fn listen() -> Result<Self, String> {
        let daemon = ServiceDaemon::new().map_err(|e| e.to_string())?;
        let events = daemon.browse(SERVICE).map_err(|e| e.to_string())?;
        let heard = Arc::new(Mutex::new(BTreeMap::new()));
        let hears = heard.clone();
        std::thread::Builder::new()
            .name("nearby".into())
            .spawn(move || {
                // Ends with the daemon.
                while let Ok(event) = events.recv() {
                    hear(&mut hears.lock().unwrap(), event);
                }
            })
            .map_err(|e| e.to_string())?;
        Ok(Self { daemon, heard })
    }

    /// Those heard so far and not withdrawn, by name.
    pub fn found(&self) -> Vec<Found> {
        let mut found: Vec<Found> = self.heard.lock().unwrap().values().cloned().collect();
        found.sort_by(|a, b| (&a.name, a.server).cmp(&(&b.name, b.server)));
        found
    }
}

impl Drop for Nearby {
    fn drop(&mut self) {
        let _ = self.daemon.shutdown();
    }
}

fn hear(heard: &mut BTreeMap<String, Found>, event: ServiceEvent) {
    match event {
        ServiceEvent::ServiceResolved(service) => {
            let found = read(
                service.get_property_val_str(KEY),
                service.get_property_val_str(NAME),
                service.get_addresses().iter().map(|one| one.to_ip_addr()),
                service.get_port(),
            );
            if let Some(found) = found {
                heard.insert(service.get_fullname().to_string(), found);
            }
        }
        ServiceEvent::ServiceRemoved(_, name) => {
            heard.remove(&name);
        }
        _ => {}
    }
}

/// What an announcement tells, if it names a server this can link to.
fn read(
    key: Option<&str>,
    name: Option<&str>,
    addresses: impl Iterator<Item = IpAddr>,
    port: u16,
) -> Option<Found> {
    let server = key?.parse().ok()?;
    let mut addresses: Vec<IpAddr> = addresses
        // A link-local IPv6 address names no machine without the interface
        // it was heard on, which is not kept with it.
        .filter(|one| match one {
            IpAddr::V4(one) => !one.is_loopback(),
            IpAddr::V6(one) => !one.is_loopback() && !one.is_unicast_link_local(),
        })
        .collect();
    // IPv4 first, but one a machine gave itself last: it reaches along one
    // cable only. Always in the same order.
    addresses.sort_by_key(|one| {
        let own = matches!(one, IpAddr::V4(one) if one.is_link_local());
        (own, *one)
    });
    let first = addresses.first()?;
    Some(Found {
        server,
        name: name
            .and_then(shown_name)
            .unwrap_or_else(|| first.to_string()),
        addresses: addresses
            .iter()
            .map(|one| SocketAddr::new(*one, port).to_string())
            .collect(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Identity;

    fn heard(key: &str, name: Option<&str>, addresses: &[&str]) -> Option<Found> {
        let addresses: Vec<IpAddr> = addresses.iter().map(|one| one.parse().unwrap()).collect();
        read(Some(key), name, addresses.into_iter(), 7413)
    }

    #[test]
    fn what_a_server_announces_reads_as_that_server() {
        let server = Identity::generate().fingerprint();
        let info = service(&server, "Studio", "192.168.1.5:7413".parse().unwrap())
            .unwrap()
            .as_resolved_service();
        let mut all = BTreeMap::new();

        let name = info.get_fullname().to_string();
        hear(&mut all, ServiceEvent::ServiceResolved(Box::new(info)));

        let found = Found {
            server,
            name: "Studio".into(),
            addresses: vec!["192.168.1.5:7413".into()],
        };
        assert_eq!(all.values().collect::<Vec<_>>(), [&found]);
        hear(&mut all, ServiceEvent::ServiceRemoved(SERVICE.into(), name));
        assert!(all.is_empty());
    }

    #[test]
    fn a_name_too_long_to_announce_is_cut_between_its_characters() {
        let server = Identity::generate().fingerprint();
        let long = "\u{3042}".repeat(100);
        let info = service(&server, &long, "192.168.1.5:7413".parse().unwrap()).unwrap();
        assert_eq!(
            info.get_property_val_str(NAME),
            Some("\u{3042}".repeat(66).as_str())
        );
    }

    #[test]
    fn the_likeliest_address_is_first_and_one_that_leads_elsewhere_is_left_out() {
        let key = Identity::generate().fingerprint().to_string();
        let at = |addresses: &[&str]| {
            heard(&key, Some("Studio"), addresses).map(|one| one.addresses.join(" "))
        };
        assert_eq!(
            at(&[
                "169.254.10.2",
                "fd00::5",
                "127.0.0.1",
                "192.168.1.5",
                "fe80::1"
            ])
            .as_deref(),
            Some("192.168.1.5:7413 [fd00::5]:7413 169.254.10.2:7413")
        );
        assert_eq!(at(&["fe80::1", "::1"]), None);
    }

    #[test]
    fn one_that_tells_no_key_is_not_listed_and_one_with_no_name_goes_by_its_address() {
        assert_eq!(heard("studio", Some("Studio"), &["192.168.1.5"]), None);
        let key = Identity::generate().fingerprint().to_string();
        assert_eq!(
            heard(&key, Some("\u{7}"), &["192.168.1.5"]).unwrap().name,
            "192.168.1.5"
        );
    }

    #[test]
    fn a_server_for_this_machine_alone_is_not_announced() {
        let server = Identity::generate().fingerprint();
        let announced = announce(&server, "Studio", "127.0.0.1:7413".parse().unwrap()).unwrap();
        assert!(announced.is_none());
    }
}
