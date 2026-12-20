//! Machines finding each other on a local network: a server announces itself
//! over multicast DNS, and an app lists those it hears. What is heard only
//! suggests where to pair or link: a machine is trusted by its key alone.

use std::collections::{BTreeMap, HashMap};
use std::io;
use std::net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use mdns_sd::{IfKind, ServiceDaemon, ServiceEvent, ServiceInfo};

use crate::Fingerprint;
use crate::device::shown_name;

const SERVICE: &str = "_adroit-link._tcp.local.";
const NAME: &str = "name";
const KEY: &str = "key";
/// The most bytes of a name announced: a TXT string holds 255 with its key.
const LONGEST_NAME: usize = 200;

/// How often to try whether the network is still withheld.
const TRY_AGAIN: Duration = Duration::from_secs(2);

/// How long to wait for what speaks multicast DNS to end.
const LONGEST_END: Duration = Duration::from_secs(2);

/// What speaks multicast DNS, until this is dropped.
struct Daemon(ServiceDaemon);

impl Daemon {
    fn new() -> Result<Self, String> {
        ServiceDaemon::new().map(Self).map_err(|e| e.to_string())
    }
}

impl Drop for Daemon {
    fn drop(&mut self) {
        // Told to those listening, so they stop listing at once what it
        // announced. Waited for, since told after the same is announced anew
        // it would withdraw that.
        if let Ok(ended) = self.0.shutdown() {
            let _ = ended.recv_timeout(LONGEST_END);
        }
    }
}

/// Whether macOS withholds the local network from this program. It does until
/// the user allows the program, which it asks of them on the first try.
fn withheld() -> bool {
    // A message that neither asks nor tells anything.
    let empty = [0; 12];
    UdpSocket::bind((Ipv4Addr::UNSPECIFIED, 0))
        .and_then(|socket| socket.send_to(&empty, (Ipv4Addr::new(224, 0, 0, 251), 5353)))
        // Any other failure, as of a machine with no network yet, is left to
        // the daemon, which follows the machine's networks.
        .is_err_and(|error| error.kind() == io::ErrorKind::HostUnreachable)
}

/// What `make` makes once the network is no longer withheld. Not before:
/// macOS leaves the sockets opened before the user allowed the program deaf,
/// and what they announced would have to be withdrawn, which hides the same
/// announced again from those listening.
struct OnceAllowed<T>(Arc<Mutex<Held<T>>>);

struct Held<T> {
    made: Option<T>,
    /// Whether nobody holds it any more, so that none is made.
    dropped: bool,
}

impl<T: Send + 'static> OnceAllowed<T> {
    fn new(
        make: impl Fn() -> Result<T, String> + Send + 'static,
        withheld: impl Fn() -> bool + Send + 'static,
        every: Duration,
    ) -> Result<Self, String> {
        let waits = withheld();
        let held = Arc::new(Mutex::new(Held {
            made: if waits { None } else { Some(make()?) },
            dropped: false,
        }));
        if waits {
            let kept = Arc::downgrade(&held);
            std::thread::Builder::new()
                .name("nearby-waits".into())
                .spawn(move || {
                    loop {
                        std::thread::sleep(every);
                        let Some(held) = kept.upgrade() else { return };
                        if withheld() {
                            continue;
                        }
                        let mut held = held.lock().unwrap();
                        if held.dropped {
                            return;
                        }
                        if let Ok(made) = make() {
                            held.made = Some(made);
                            return;
                        }
                    }
                })
                .map_err(|e| e.to_string())?;
        }
        Ok(Self(held))
    }
}

impl<T> Drop for OnceAllowed<T> {
    fn drop(&mut self) {
        let mut held = self.0.lock().unwrap();
        held.dropped = true;
        held.made = None;
    }
}

/// A server's announcement, withdrawn when this is dropped.
pub struct Announced(#[expect(dead_code, reason = "held to be dropped")] OnceAllowed<Daemon>);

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
    let info = service(server, name, listens)?;
    let make = move || {
        let daemon = Daemon::new()?;
        // No other machine hears it there.
        let mut left_out = vec![IfKind::LoopbackV4, IfKind::LoopbackV6];
        if listens.is_ipv4() {
            // Nothing answers at the machine's IPv6 addresses.
            left_out.push(IfKind::IPv6);
        }
        daemon
            .0
            .disable_interface(left_out)
            .map_err(|e| e.to_string())?;
        daemon.0.register(info.clone()).map_err(|e| e.to_string())?;
        Ok(daemon)
    };
    OnceAllowed::new(make, withheld, TRY_AGAIN).map(|made| Some(Announced(made)))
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
    _daemon: OnceAllowed<Daemon>,
    heard: Arc<Mutex<BTreeMap<String, Found>>>,
}

impl Nearby {
    pub fn listen() -> Result<Self, String> {
        let heard = Arc::new(Mutex::new(BTreeMap::new()));
        let hears = heard.clone();
        let make = move || {
            let daemon = Daemon::new()?;
            let events = daemon.0.browse(SERVICE).map_err(|e| e.to_string())?;
            let hears = hears.clone();
            std::thread::Builder::new()
                .name("nearby".into())
                .spawn(move || {
                    // Ends with the daemon.
                    while let Ok(event) = events.recv() {
                        hear(&mut hears.lock().unwrap(), event);
                    }
                })
                .map_err(|e| e.to_string())?;
            Ok(daemon)
        };
        Ok(Self {
            _daemon: OnceAllowed::new(make, withheld, TRY_AGAIN)?,
            heard,
        })
    }

    /// Those heard so far and not withdrawn, by name.
    pub fn found(&self) -> Vec<Found> {
        let mut found: Vec<Found> = self.heard.lock().unwrap().values().cloned().collect();
        found.sort_by(|a, b| (&a.name, a.server).cmp(&(&b.name, b.server)));
        found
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
    use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};

    use super::*;
    use crate::Identity;

    const SOON: Duration = Duration::from_millis(5);

    /// What is made of a network withheld until `allowed` is set, counted in
    /// `made` while it is held.
    struct Made(Arc<AtomicUsize>);

    impl Drop for Made {
        fn drop(&mut self) {
            self.0.fetch_sub(1, Ordering::SeqCst);
        }
    }

    struct Network {
        allowed: Arc<AtomicBool>,
        makes: Arc<AtomicUsize>,
        held: Arc<AtomicUsize>,
    }

    impl Network {
        fn new(allowed: bool) -> Self {
            Self {
                allowed: Arc::new(AtomicBool::new(allowed)),
                makes: Arc::default(),
                held: Arc::default(),
            }
        }

        fn make(&self) -> impl Fn() -> Result<Made, String> + Send + 'static {
            let (makes, held) = (self.makes.clone(), self.held.clone());
            move || {
                makes.fetch_add(1, Ordering::SeqCst);
                held.fetch_add(1, Ordering::SeqCst);
                Ok(Made(held.clone()))
            }
        }

        fn made(&self) -> OnceAllowed<Made> {
            let allowed = self.allowed.clone();
            OnceAllowed::new(self.make(), move || !allowed.load(Ordering::SeqCst), SOON).unwrap()
        }

        /// How many were made, and how many of them are held.
        fn counts(&self) -> (usize, usize) {
            (
                self.makes.load(Ordering::SeqCst),
                self.held.load(Ordering::SeqCst),
            )
        }
    }

    fn until(what: impl Fn() -> bool) {
        let began = std::time::Instant::now();
        while !what() {
            assert!(began.elapsed() < Duration::from_secs(10), "never came");
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn nothing_is_made_until_the_network_is_allowed_and_then_once() {
        let network = Network::new(false);
        let made = network.made();
        std::thread::sleep(SOON * 10);
        assert_eq!(network.counts(), (0, 0));

        network.allowed.store(true, Ordering::SeqCst);
        until(|| network.counts() == (1, 1));
        std::thread::sleep(SOON * 10);
        assert_eq!(network.counts(), (1, 1));

        drop(made);
        assert_eq!(network.counts(), (1, 0));
    }

    #[test]
    fn it_is_made_at_once_on_a_network_already_allowed() {
        let network = Network::new(true);
        let _made = network.made();
        assert_eq!(network.counts(), (1, 1));
        std::thread::sleep(SOON * 10);
        assert_eq!(network.counts(), (1, 1));
    }

    #[test]
    fn what_is_dropped_just_as_the_network_is_allowed_is_not_made() {
        let network = Network::new(false);
        let tries = Arc::new(AtomicUsize::new(0));
        let owner: Arc<Mutex<Option<OnceAllowed<Made>>>> = Arc::default();
        let (tried, owned) = (tries.clone(), owner.clone());
        let made = OnceAllowed::new(
            network.make(),
            move || {
                // The second try is allowed, its owner gone meanwhile.
                let allowed = tried.load(Ordering::SeqCst) > 0;
                if allowed {
                    until(|| owned.lock().unwrap().take().is_some());
                }
                tried.fetch_add(1, Ordering::SeqCst);
                !allowed
            },
            SOON,
        );
        *owner.lock().unwrap() = Some(made.unwrap());
        until(|| tries.load(Ordering::SeqCst) == 2);
        std::thread::sleep(SOON * 10);

        assert_eq!(network.counts(), (0, 0));
    }

    #[test]
    fn what_was_dropped_is_not_made() {
        let network = Network::new(false);
        drop(network.made());
        network.allowed.store(true, Ordering::SeqCst);
        std::thread::sleep(SOON * 10);

        assert_eq!(network.counts(), (0, 0));
    }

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
