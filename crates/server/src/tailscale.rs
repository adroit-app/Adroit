//! The address `tailscale serve` gives the frames of web page tabs for
//! browsers on other devices, turned on and off by the user.
//!
//! This is all of Adroit that knows Tailscale. It changes the machine's serve
//! configuration only when the user turns this on or off, never through
//! Funnel, and never an entry it did not make.

use std::io::{self, Read, Seek};
use std::net::IpAddr;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;

use adroit_protocol::server::{Advice, SitesAccess};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::process::Command;

/// How long a command may take. One that waits for the user never ends.
const ANSWERS: Duration = Duration::from_secs(20);
/// How long a port of the machine may take to answer before it counts as free.
const CONNECTS: Duration = Duration::from_millis(300);
/// The ports offered, the one a browser looks at on its own first.
const PORTS: std::ops::Range<u16> = 8443..8464;
/// The macOS app, whose program is the command line too.
const APP: &str = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

/// Where the command line may be on this machine: on the PATH, or where it is
/// installed for shells whose PATH a service does not have. `ADROIT_TAILSCALE`
/// names one to use and no other, which a check needs to keep to its stand-in.
pub fn programs() -> Vec<PathBuf> {
    if let Some(program) = std::env::var_os("ADROIT_TAILSCALE") {
        return vec![program.into()];
    }
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .chain(
            [
                "/usr/local/bin",
                "/opt/homebrew/bin",
                "/run/current-system/sw/bin",
                "/usr/bin",
                "/usr/sbin",
            ]
            .map(PathBuf::from),
        )
        .map(|folder| folder.join("tailscale"))
        .chain([PathBuf::from(APP)])
        .collect()
}

/// An entry of the serve configuration Adroit made, kept to tell it from
/// those it did not.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Entry {
    host: String,
    port: u16,
    target: String,
}

/// The entry as it is kept.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Kept {
    #[serde(flatten)]
    entry: Entry,
    /// Whether it was found in the configuration, rather than only asked for.
    made: bool,
}

impl Entry {
    fn address(&self) -> String {
        match self.port {
            443 => format!("https://{}", self.host),
            port => format!("https://{}:{port}", self.host),
        }
    }
}

/// Why Tailscale does not do what is asked.
enum Trouble {
    Missing,
    NotRunning,
    SignedOut,
    Unapproved,
    Disconnected,
    Starting,
    NoHttps,
    Denied { command: String },
    RootOnly { command: String },
    NoPort,
    Asks { link: String },
    NoAnswer,
    Failed(String),
}

impl Trouble {
    fn advice(self) -> Advice {
        let linux = cfg!(target_os = "linux");
        let text = |text: &str| Advice {
            text: text.into(),
            ..Default::default()
        };
        match self {
            Self::Missing => Advice {
                link: Some("https://tailscale.com/download".into()),
                ..text(
                    "Tailscale is not installed on the machine. It gives the machine the second address, which only your own devices reach. Install it there and sign in, then turn this on again.",
                )
            },
            Self::NotRunning if linux => Advice {
                command: Some("sudo systemctl start tailscaled".into()),
                ..text("Tailscale is not running on the machine. Start it there, then try again:")
            },
            Self::NotRunning => text(
                "Tailscale is not running on the machine. Open the Tailscale app there, then try again.",
            ),
            Self::SignedOut if linux => Advice {
                command: Some("sudo tailscale up".into()),
                ..text("Tailscale is not signed in on the machine. Sign in there, then try again:")
            },
            Self::SignedOut => text(
                "Tailscale is not signed in on the machine. Open the Tailscale app there and sign in, then try again.",
            ),
            Self::Unapproved => Advice {
                link: Some("https://login.tailscale.com/admin/machines".into()),
                ..text(
                    "The machine waits for an admin of your Tailscale network to approve it. Once it is approved, try again.",
                )
            },
            Self::Disconnected if linux => Advice {
                command: Some("sudo tailscale up".into()),
                ..text(
                    "Tailscale is disconnected on the machine. Connect it there, then try again:",
                )
            },
            Self::Disconnected => text(
                "Tailscale is disconnected on the machine. Connect it in the Tailscale app there, then try again.",
            ),
            Self::Starting => {
                text("Tailscale is still starting on the machine. Try again in a moment.")
            }
            Self::NoHttps => Advice {
                link: Some("https://login.tailscale.com/admin/dns".into()),
                ..text(
                    "HTTPS is not enabled for your Tailscale network. An admin of it enables MagicDNS and then HTTPS Certificates on the page below. The names of machines that use it are then listed publicly, as those of all HTTPS certificates are. Then try again.",
                )
            },
            Self::Denied { command } => Advice {
                command: Some(command),
                ..text(
                    "Tailscale lets only an administrator change this on the machine, and Adroit does not run as one. Run this there once to allow your user, then try again:",
                )
            },
            Self::RootOnly { command } => Advice {
                command: Some(command),
                ..text(
                    "Tailscale lets only root change this, because it also shares a folder or a socket of the machine. Adroit does not run as root. Run this there yourself; what it makes then counts as set up outside Adroit:",
                )
            },
            Self::NoPort => text(
                "Every port Adroit would use for this is taken on the machine. Free one of 8443 and those after it, or give the address of an HTTPS proxy of your own in the settings.",
            ),
            Self::Asks { link } => Advice {
                link: Some(link),
                ..text("Tailscale wants this allowed first. Open this page, then try again:")
            },
            Self::NoAnswer => {
                text("Tailscale did not answer in time on the machine. Try again in a moment.")
            }
            Self::Failed(reason) => text(&format!("Tailscale did not do it: {reason}")),
        }
    }
}

/// What a command printed, and whether it succeeded.
struct Ran {
    success: bool,
    out: String,
    err: String,
}

async fn run(program: &Path, args: &[&str], patience: Duration) -> Result<Ran, Trouble> {
    let failed = |error: io::Error| Trouble::Failed(error.to_string());
    // Files, so that what it printed before it was given up is read too.
    let mut out = tempfile::tempfile().map_err(failed)?;
    let mut err = tempfile::tempfile().map_err(failed)?;
    let mut child = Command::new(program)
        .args(args)
        // Without it the app's own program may open its window instead.
        .env("TAILSCALE_BE_CLI", "1")
        .stdin(Stdio::null())
        .stdout(out.try_clone().map_err(failed)?)
        .stderr(err.try_clone().map_err(failed)?)
        .kill_on_drop(true)
        .spawn()
        .map_err(failed)?;
    let ended = tokio::time::timeout(patience, child.wait()).await;
    let read = |file: &mut std::fs::File| {
        let mut text = Vec::new();
        file.rewind()
            .and_then(|()| file.read_to_end(&mut text))
            .map_err(failed)?;
        Ok(String::from_utf8_lossy(&text).into_owned())
    };
    let (out, err) = (read(&mut out)?, read(&mut err)?);
    match ended {
        Ok(status) => Ok(Ran {
            success: status.map_err(failed)?.success(),
            out,
            err,
        }),
        Err(_) => {
            let _ = child.kill().await;
            Err(asks(&format!("{out}\n{err}")).unwrap_or(Trouble::NoAnswer))
        }
    }
}

/// The page Tailscale asks the user to open, in what it printed.
fn asks(printed: &str) -> Option<Trouble> {
    printed
        .split_whitespace()
        .find(|word| word.starts_with("https://login.tailscale.com/"))
        .map(|link| Trouble::Asks { link: link.into() })
}

/// Why the command of `args` failed, by what it printed.
fn why(program: &Path, args: &[&str], ran: &Ran) -> Trouble {
    let said = if ran.err.trim().is_empty() {
        &ran.out
    } else {
        &ran.err
    };
    let lower = said.to_lowercase();
    if lower.contains("failed to connect to local tailscale")
        || lower.contains("is tailscale running")
    {
        return Trouble::NotRunning;
    }
    // Allowing the user to change it does not help with these.
    if lower.contains("requires root") || lower.contains("must be root") {
        return Trouble::RootOnly {
            command: format!("sudo {} {}", called(program), args.join(" ")),
        };
    }
    if lower.contains("access denied") || lower.contains("--operator=") {
        let user = said
            .split_once("--operator=")
            .and_then(|(_, rest)| rest.split(['\'', ' ', '\n']).next())
            .filter(|user| {
                !user.is_empty()
                    && user
                        .chars()
                        .all(|one| one.is_ascii_alphanumeric() || "$._-".contains(one))
            })
            .unwrap_or("$USER");
        return Trouble::Denied {
            command: format!("sudo {} set --operator={user}", called(program)),
        };
    }
    let reason = said.trim();
    Trouble::Failed(if reason.is_empty() {
        "it gave no reason".into()
    } else {
        reason.chars().take(400).collect()
    })
}

/// How the user runs `program` in a shell.
fn called(program: &Path) -> &str {
    if program == Path::new(APP) {
        APP
    } else {
        "tailscale"
    }
}

/// How Tailscale stands on the machine.
struct Seen {
    program: PathBuf,
    /// Why it gives no address now, if it does not.
    trouble: Option<Trouble>,
    /// The name of the machine on its tailnet; empty while it is not on one.
    host: String,
    addresses: Vec<IpAddr>,
    https: bool,
    config: Value,
}

impl Seen {
    /// The serve configuration, and those that last as long as a command in
    /// some terminal does.
    fn configs(&self) -> impl Iterator<Item = (&Value, bool)> {
        let passing = self.config["Foreground"].as_object();
        std::iter::once((&self.config, true)).chain(
            passing
                .into_iter()
                .flat_map(|sessions| sessions.values().map(|one| (one, false))),
        )
    }

    /// The entries that lead a whole address over HTTPS somewhere, and whether
    /// each lasts.
    fn entries(&self) -> Vec<(Entry, bool)> {
        let mut found = Vec::new();
        for (config, lasts) in self.configs() {
            for (at, web) in config["Web"].as_object().into_iter().flatten() {
                let Some((host, port)) = at.rsplit_once(':') else {
                    continue;
                };
                let (Ok(port), Some(target)) =
                    (port.parse(), web["Handlers"]["/"]["Proxy"].as_str())
                else {
                    continue;
                };
                // One of a name the machine had before is answered no more.
                let named = self.host.is_empty() || host.eq_ignore_ascii_case(&self.host);
                if named && config["TCP"][port_key(port)]["HTTPS"] == true {
                    found.push((
                        Entry {
                            host: host.into(),
                            port,
                            target: target.into(),
                        },
                        lasts,
                    ));
                }
            }
        }
        found
    }

    /// Whether anything of the configuration is at `port`.
    fn uses(&self, port: u16) -> bool {
        let ends = format!(":{port}");
        self.configs().any(|(config, _)| {
            !config["TCP"][port_key(port)].is_null()
                || ["Web", "AllowFunnel"].iter().any(|part| {
                    config[*part]
                        .as_object()
                        .is_some_and(|part| part.keys().any(|at| at.ends_with(&ends)))
                })
        })
    }

    /// Whether the entry is open to the whole internet.
    fn public(&self, entry: &Entry) -> bool {
        self.configs().any(|(config, _)| {
            config["AllowFunnel"][format!("{}:{}", entry.host, entry.port)] == true
        })
    }

    /// A port nothing of the configuration is at, and nothing on the machine
    /// answers at, which an entry would hide from the tailnet.
    async fn free_port(&self) -> Option<u16> {
        for port in PORTS {
            if self.uses(port) {
                continue;
            }
            let mut taken = false;
            for address in &self.addresses {
                let connects = tokio::net::TcpStream::connect((*address, port));
                taken |= matches!(tokio::time::timeout(CONNECTS, connects).await, Ok(Ok(_)));
            }
            if !taken {
                return Some(port);
            }
        }
        None
    }
}

fn port_key(port: u16) -> String {
    port.to_string()
}

/// Whether two targets are the same place.
fn leads_to(target: &str, port: u16) -> bool {
    let plain = target
        .strip_prefix("http://")
        .unwrap_or(target)
        .trim_end_matches('/');
    plain == format!("127.0.0.1:{port}") || plain == format!("localhost:{port}")
}

/// How it stands, and what to do with that.
struct Standing {
    access: SitesAccess,
    /// The entry Adroit made, while it is there.
    ours: Option<Entry>,
    /// How Tailscale stands, while it lets anything be changed.
    seen: Option<Seen>,
}

/// What gives the frames' port an address for browsers elsewhere.
pub(crate) struct Tailscale {
    programs: Vec<PathBuf>,
    kept: PathBuf,
    port: Option<u16>,
    /// Held through each look and change, so that neither sees the other half
    /// done.
    turn: tokio::sync::Mutex<()>,
    patience: Duration,
}

impl Tailscale {
    /// Uses the first of `programs` that answers, and keeps what it makes in
    /// the folder `state`, for the frames at `port`.
    pub(crate) fn new(programs: Vec<PathBuf>, state: &Path, port: Option<u16>) -> Self {
        Self {
            programs,
            kept: state.join("sites-access.json"),
            port,
            turn: Default::default(),
            patience: ANSWERS,
        }
    }

    /// The address turned on here, without a look at whether it is still
    /// there.
    pub(crate) fn turned_on_at(&self) -> Option<String> {
        let kept = self.read_kept()?;
        leads_to(&kept.entry.target, self.port?).then(|| kept.entry.address())
    }

    /// How it stands now, `given` being the address the settings name.
    pub(crate) async fn access(&self, given: Option<String>) -> SitesAccess {
        let _turn = self.turn.lock().await;
        self.stand(given).await.access
    }

    /// Turns it on or off, and tells how it then stands.
    pub(crate) async fn set(&self, on: bool, given: Option<String>) -> SitesAccess {
        let _turn = self.turn.lock().await;
        let stands = self.stand(given.clone()).await;
        let changed = if on {
            if stands.access.given.is_some() || stands.access.on {
                return stands.access;
            }
            self.turn_on(&stands).await
        } else {
            self.turn_off(&stands).await
        };
        let Some(result) = changed else {
            return stands.access;
        };
        let mut now = self.stand(given).await.access;
        if now.on != on {
            now.advice = match result {
                Err(trouble) => Some(trouble.advice()),
                // Another entry may be there still, which it then tells of.
                Ok(()) => now.advice.or_else(|| {
                    Some(Trouble::Failed("it changed nothing, and did not say why".into()).advice())
                }),
            };
        }
        now
    }

    /// Makes an entry; none when `stands` tells already why it cannot be.
    async fn turn_on(&self, stands: &Standing) -> Option<Result<(), Trouble>> {
        let (seen, port) = (stands.seen.as_ref()?, self.port?);
        Some(
            async {
                if !seen.https {
                    return Err(Trouble::NoHttps);
                }
                let at = seen.free_port().await.ok_or(Trouble::NoPort)?;
                let entry = Entry {
                    host: seen.host.clone(),
                    port: at,
                    target: format!("http://127.0.0.1:{port}"),
                };
                // Before it is made, as one made and not known would be taken
                // for the user's.
                self.keep(&entry, false)
                    .map_err(|error| Trouble::Failed(error.to_string()))?;
                let https = format!("--https={at}");
                let args = ["serve", "--bg", &https, &entry.target];
                let ran = run(&seen.program, &args, self.patience).await?;
                if !ran.success {
                    return Err(why(&seen.program, &args, &ran));
                }
                // It may ask and end as if it were done.
                asks(&format!("{}\n{}", ran.out, ran.err)).map_or(Ok(()), Err)
            }
            .await,
        )
    }

    /// Takes away the entry Adroit made, and nothing else at its port.
    async fn turn_off(&self, stands: &Standing) -> Option<Result<(), Trouble>> {
        let (seen, ours) = (stands.seen.as_ref()?, stands.ours.as_ref()?);
        let https = format!("--https={}", ours.port);
        // Without the path it would take every path at the port away.
        let args = ["serve", https.as_str(), "--set-path=/", "off"];
        Some(match run(&seen.program, &args, self.patience).await {
            Ok(ran) if ran.success => Ok(()),
            Ok(ran) => Err(why(&seen.program, &args, &ran)),
            Err(trouble) => Err(trouble),
        })
    }

    async fn stand(&self, given: Option<String>) -> Standing {
        let kept = self.read_kept();
        let mut stands = Standing {
            access: SitesAccess {
                given,
                ..Default::default()
            },
            ours: None,
            seen: None,
        };
        let access = &mut stands.access;
        let mut seen = match self.look().await {
            Ok(seen) => seen,
            Err(trouble) => {
                // What was turned on is there again once Tailscale runs.
                if let (Some(kept), Trouble::NotRunning | Trouble::NoAnswer) =
                    (kept.filter(|kept| kept.made), &trouble)
                {
                    access.on = true;
                    access.made_here = true;
                    access.address = Some(kept.entry.address());
                }
                access.advice = Some(trouble.advice());
                return stands;
            }
        };
        let entries = seen.entries();
        let ours = kept
            .as_ref()
            .map(|kept| &kept.entry)
            .filter(|kept| entries.iter().any(|(one, lasts)| *lasts && one == *kept));
        match (&kept, ours) {
            (Some(kept), None) if seen.host.eq_ignore_ascii_case(&kept.entry.host) => {
                let _ = std::fs::remove_file(&self.kept);
            }
            (Some(kept), Some(ours)) if !kept.made => {
                let _ = self.keep(ours, true);
            }
            _ => {}
        }
        let found = match ours {
            Some(ours) => Some((ours.clone(), true)),
            None => self.port.and_then(|port| {
                entries
                    .into_iter()
                    .find(|(one, _)| leads_to(&one.target, port))
            }),
        };
        stands.ours = ours.cloned();
        access.made_here = ours.is_some();
        if let Some((entry, lasts)) = found {
            access.on = true;
            access.address = Some(entry.address());
            let stale = !self.port.is_some_and(|port| leads_to(&entry.target, port));
            access.advice = warn(&seen, &entry, lasts, access.made_here, stale);
        } else if self.port.is_none() {
            access.advice = Some(Advice {
                text: "Adroit's server on the machine serves nothing to show web pages in: it admits no browsers, or the port it uses for that was taken when it started. Restart it once the port is free.".into(),
                ..Default::default()
            });
        } else if !seen.https && seen.trouble.is_none() {
            access.advice = Some(Trouble::NoHttps.advice());
        }
        match seen.trouble.take() {
            Some(trouble) => access.advice = Some(trouble.advice()),
            None => stands.seen = Some(seen),
        }
        stands
    }

    async fn look(&self) -> Result<Seen, Trouble> {
        let mut first = None;
        for program in self.programs.iter().filter(|program| program.is_file()) {
            match look_with(program, self.patience).await {
                Ok(seen) => return Ok(seen),
                Err(trouble) => first = first.or(Some(trouble)),
            }
        }
        Err(first.unwrap_or(Trouble::Missing))
    }

    fn read_kept(&self) -> Option<Kept> {
        serde_json::from_slice(&std::fs::read(&self.kept).ok()?).ok()
    }

    fn keep(&self, entry: &Entry, made: bool) -> io::Result<()> {
        let kept = Kept {
            entry: entry.clone(),
            made,
        };
        let folder = self.kept.parent().unwrap_or(Path::new("."));
        let file = tempfile::NamedTempFile::new_in(folder)?;
        serde_json::to_writer(&file, &kept)?;
        file.persist(&self.kept)?;
        Ok(())
    }
}

/// What to know of an entry that is there.
fn warn(seen: &Seen, entry: &Entry, lasts: bool, made_here: bool, stale: bool) -> Option<Advice> {
    let removed = || {
        lasts.then(|| {
            format!(
                "{} serve --https={} --set-path=/ off",
                called(&seen.program),
                entry.port
            )
        })
    };
    let (text, command) = match (seen.public(entry), made_here) {
        (true, true) => (
            "This address was opened to the whole internet with Tailscale Funnel, which Adroit does not do. Turn this off and on again to have it on your own Tailscale network alone.",
            None,
        ),
        (true, false) => (
            "This address is open to the whole internet with Tailscale Funnel, which Adroit did not set up. It was made outside Adroit, so Adroit leaves it as it is. To remove it, run this on the machine, then turn this on here:",
            removed(),
        ),
        (false, true) if stale => (
            "This address leads to a port Adroit uses no more. Turn this off and on again to mend it.",
            None,
        ),
        (false, true) => return None,
        (false, false) if lasts => (
            "This was set up outside Adroit, so Adroit leaves it as it is. To remove it, run this on the machine:",
            removed(),
        ),
        (false, false) => (
            "This was set up outside Adroit, by a command that still runs in a terminal of the machine. It ends with that command.",
            None,
        ),
    };
    Some(Advice {
        text: text.into(),
        command,
        link: None,
    })
}

/// How Tailscale stands, by the command line `program`.
async fn look_with(program: &Path, patience: Duration) -> Result<Seen, Trouble> {
    let status = printed(program, &["status", "--json", "--peers=false"], patience).await?;
    let config = printed(program, &["serve", "status", "--json"], patience).await?;
    let own = &status["Self"];
    Ok(Seen {
        program: program.into(),
        trouble: match status["BackendState"].as_str().unwrap_or_default() {
            "Running" => None,
            "NeedsLogin" => Some(Trouble::SignedOut),
            "NeedsMachineAuth" => Some(Trouble::Unapproved),
            "Stopped" => Some(Trouble::Disconnected),
            _ => Some(Trouble::Starting),
        },
        host: own["DNSName"]
            .as_str()
            .unwrap_or_default()
            .trim_end_matches('.')
            .into(),
        addresses: status["TailscaleIPs"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|one| one.as_str()?.parse().ok())
            .collect(),
        https: status["CertDomains"]
            .as_array()
            .is_some_and(|domains| !domains.is_empty()),
        config,
    })
}

async fn printed(program: &Path, args: &[&str], patience: Duration) -> Result<Value, Trouble> {
    let ran = run(program, args, patience).await?;
    if !ran.success {
        return Err(why(program, args, &ran));
    }
    serde_json::from_str(&ran.out)
        .map_err(|_| Trouble::Failed("what it printed is not understood".into()))
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    const OURS: u16 = 7415;
    const HOST: &str = "mac.tail1234.ts.net";

    struct Machine(tempfile::TempDir);

    impl Machine {
        fn new() -> Self {
            let machine = Self(tempfile::tempdir().unwrap());
            let stand_in = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/fixtures/tailscale");
            std::os::unix::fs::symlink(stand_in, machine.0.path().join("tailscale")).unwrap();
            machine.write("host", HOST);
            machine.stands("Running", json!([HOST]));
            machine.serves(Value::Null);
            machine
        }

        fn write(&self, name: &str, text: &str) {
            std::fs::write(self.0.path().join(name), text).unwrap();
        }

        fn stands(&self, state: &str, domains: Value) {
            let status = json!({
                "BackendState": state,
                "CertDomains": domains,
                "TailscaleIPs": ["127.0.0.1"],
                "Self": {"DNSName": format!("{HOST}.")},
            });
            self.write("status", &status.to_string());
        }

        fn serves(&self, config: Value) {
            self.write("config", &config.to_string());
        }

        fn config(&self) -> String {
            std::fs::read_to_string(self.0.path().join("config")).unwrap()
        }

        fn ran(&self) -> String {
            std::fs::read_to_string(self.0.path().join("log")).unwrap_or_default()
        }

        fn at(&self, port: Option<u16>) -> Tailscale {
            let program = self.0.path().join("tailscale");
            Tailscale::new(vec![program], self.0.path(), port)
        }

        fn tailscale(&self) -> Tailscale {
            self.at(Some(OURS))
        }
    }

    fn entry(port: u16, target: &str) -> Value {
        json!({
            "TCP": {port.to_string(): {"HTTPS": true}},
            "Web": {format!("{HOST}:{port}"): {"Handlers": {"/": {"Proxy": target}}}},
        })
    }

    fn advice(access: &SitesAccess) -> &str {
        access.advice.as_ref().map_or("", |advice| &advice.text)
    }

    fn port_of(access: &SitesAccess) -> u16 {
        let address = access.address.as_deref().unwrap();
        address.rsplit_once(':').unwrap().1.parse().unwrap()
    }

    #[tokio::test]
    async fn turned_on_it_is_served_on_the_tailnet_and_turned_off_it_is_gone() {
        let machine = Machine::new();
        let off = machine.tailscale().access(None).await;
        assert_eq!(off, SitesAccess::default());

        let on = machine.tailscale().set(true, None).await;
        assert!(on.on && on.made_here, "{on:?}");
        assert_eq!(on.advice, None);
        let port = port_of(&on);
        assert!(PORTS.contains(&port));
        assert_eq!(
            machine.ran(),
            format!("serve --bg --https={port} http://127.0.0.1:{OURS}\n")
        );
        let again = machine.tailscale();
        assert_eq!(again.access(None).await, on);
        assert_eq!(again.turned_on_at(), on.address);

        assert_eq!(again.set(false, None).await, SitesAccess::default());
        assert!(
            machine
                .ran()
                .ends_with(&format!("serve --https={port} --set-path=/ off\n"))
        );
        assert_eq!(again.turned_on_at(), None);
    }

    #[tokio::test]
    async fn a_port_in_use_is_left_to_whom_it_is() {
        let machine = Machine::new();
        let mut config = entry(8443, "http://127.0.0.1:3000");
        config["AllowFunnel"] = json!({format!("{HOST}:8444"): true});
        config["Foreground"] = json!({"some session": entry(8445, "http://127.0.0.1:4000")});
        config["TCP"]["8446"] = json!({"TCPForward": "127.0.0.1:22"});
        // Another program may hold it already, which does as well.
        let _listens = std::net::TcpListener::bind("127.0.0.1:8447");
        machine.serves(config);
        let on = machine.tailscale().set(true, None).await;
        assert!(on.made_here && port_of(&on) > 8447, "{on:?}");
    }

    #[tokio::test]
    async fn what_was_made_by_hand_shows_and_is_never_taken_away() {
        let machine = Machine::new();
        let made = entry(8450, "http://localhost:7415/");
        machine.serves(made.clone());
        let tailscale = machine.tailscale();
        for access in [
            tailscale.access(None).await,
            tailscale.set(true, None).await,
            tailscale.set(false, None).await,
        ] {
            assert!(access.on && !access.made_here);
            assert_eq!(
                access.address.as_deref(),
                Some("https://mac.tail1234.ts.net:8450")
            );
            assert_eq!(
                access.advice.unwrap().command.as_deref(),
                Some("tailscale serve --https=8450 --set-path=/ off")
            );
        }
        assert_eq!(machine.ran(), "");
        assert_eq!(machine.config(), made.to_string());

        machine.serves(json!({"Foreground": {"some session": made}}));
        let passing = tailscale.access(None).await;
        assert!(passing.on && !passing.made_here);
        assert_eq!(passing.advice.unwrap().command, None);
    }

    #[tokio::test]
    async fn what_was_removed_or_replaced_by_hand_is_off_and_no_longer_adroits() {
        for instead in [Value::Null, entry(8443, "http://127.0.0.1:3000")] {
            let machine = Machine::new();
            let tailscale = machine.tailscale();
            let port = port_of(&tailscale.set(true, None).await);
            machine.serves(instead);
            assert!(!tailscale.set(false, None).await.on);
            assert_eq!(machine.ran().lines().count(), 1, "nothing is taken away");
            // Made again by hand, it is the user's.
            machine.serves(entry(port, &format!("http://127.0.0.1:{OURS}")));
            assert!(!tailscale.access(None).await.made_here);
        }
    }

    #[tokio::test]
    async fn one_made_for_a_port_used_no_more_can_be_turned_off_and_on_again() {
        let machine = Machine::new();
        let made = machine.tailscale().set(true, None).await;
        let moved = machine.at(Some(7500));
        assert_eq!(moved.turned_on_at(), None);
        let stale = moved.access(None).await;
        assert!(stale.on && stale.made_here && advice(&stale).contains("no more"));
        assert_eq!(stale.address, made.address);
        assert!(!moved.set(false, None).await.on);
        assert_eq!(moved.set(true, None).await.advice, None);
        assert!(machine.config().contains("127.0.0.1:7500"));
    }

    #[tokio::test]
    async fn it_says_when_the_address_was_opened_to_everyone() {
        let machine = Machine::new();
        let mut config = entry(8443, "http://127.0.0.1:7415");
        config["AllowFunnel"] = json!({format!("{HOST}:8443"): true});
        machine.serves(config);
        let access = machine.tailscale().access(None).await;
        assert!(advice(&access).contains("whole internet"));
    }

    #[tokio::test]
    async fn the_address_the_settings_give_goes_before_it() {
        let machine = Machine::new();
        let given = Some("https://pages.example.net".to_string());
        let tailscale = machine.tailscale();
        let access = tailscale.set(true, given.clone()).await;
        assert_eq!((access.on, &access.given), (false, &given));
        assert_eq!(machine.ran(), "");
        // What was turned on before can still be turned off.
        tailscale.set(true, None).await;
        assert!(!tailscale.set(false, given).await.on);
    }

    #[tokio::test]
    async fn nothing_is_made_while_the_frames_are_served_nowhere() {
        let machine = Machine::new();
        let access = machine.at(None).set(true, None).await;
        assert!(!access.on && advice(&access).contains("serves nothing"));
        assert_eq!(machine.ran(), "");
    }

    #[tokio::test]
    async fn it_says_what_is_missing_on_the_machine() {
        let machine = Machine::new();
        let missing = Tailscale::new(
            vec![machine.0.path().join("nowhere")],
            machine.0.path(),
            Some(OURS),
        );
        assert!(advice(&missing.set(true, None).await).contains("not installed"));

        let tailscale = machine.tailscale();
        for (state, says) in [
            ("NeedsLogin", "not signed in"),
            ("NeedsMachineAuth", "approve"),
            ("Stopped", "disconnected"),
            ("Starting", "starting"),
            ("NoState", "starting"),
        ] {
            machine.stands(state, Value::Null);
            let access = tailscale.set(true, None).await;
            assert!(!access.on && advice(&access).contains(says), "{access:?}");
        }
        machine.stands("Running", Value::Null);
        let access = tailscale.set(true, None).await;
        assert!(!access.on && advice(&access).contains("HTTPS is not enabled"));
        assert_eq!(machine.ran(), "", "the command would wait for the user");
    }

    #[tokio::test]
    async fn what_was_turned_on_is_still_while_tailscale_does_not_run() {
        let machine = Machine::new();
        let tailscale = machine.tailscale();
        tailscale.set(true, None).await;
        machine.write(
            "down",
            "failed to connect to local Tailscale service; is Tailscale running?",
        );
        for access in [
            tailscale.access(None).await,
            tailscale.set(false, None).await,
        ] {
            assert!(access.on && access.made_here);
            assert!(advice(&access).contains("not running"));
        }
    }

    #[tokio::test]
    async fn a_user_it_denies_is_told_the_command_that_allows_them() {
        for (says, command) in [
            (
                "sending serve config: Access denied: serve config denied\n\nUse 'sudo tailscale serve --bg'.\nTo not require root, use 'sudo tailscale set --operator=$USER' once.",
                "sudo tailscale set --operator=$USER",
            ),
            (
                "Access denied\n\nWrite access requires membership in the admin group.\nAn administrator can grant full CLI access to this user with 'tailscale set --operator=ann'.",
                "sudo tailscale set --operator=ann",
            ),
        ] {
            let machine = Machine::new();
            machine.write("refuses", says);
            let tailscale = machine.tailscale();
            let access = tailscale.set(true, None).await;
            assert!(!access.on);
            assert_eq!(access.advice.unwrap().command.as_deref(), Some(command));
            assert_eq!(tailscale.turned_on_at(), None);
        }
    }

    #[tokio::test]
    async fn a_user_who_would_have_to_be_root_is_told_the_command_itself() {
        let machine = Machine::new();
        let tailscale = machine.tailscale();
        let port = port_of(&tailscale.set(true, None).await);
        machine.write(
            "refuses",
            "error: Access denied: serve config denied\n\nServing a path or Unix socket requires root. Run this command with sudo.",
        );
        let given = Some("https://pages.example.net".to_string());
        let access = tailscale.set(false, given).await;
        assert!(access.on && access.made_here);
        assert_eq!(
            access.advice.unwrap().command.unwrap(),
            format!("sudo tailscale serve --https={port} --set-path=/ off")
        );
    }

    #[tokio::test]
    async fn one_that_was_never_made_is_not_taken_for_one_that_waits_for_tailscale() {
        let machine = Machine::new();
        machine.write("stops", "failed to connect to local Tailscale service");
        let access = machine.tailscale().set(true, None).await;
        assert!(!access.on && advice(&access).contains("not running"));
    }

    #[tokio::test]
    async fn another_failure_is_told_as_it_was_said() {
        let machine = Machine::new();
        machine.write("refuses", "the moon is in the way");
        let access = machine.tailscale().set(true, None).await;
        assert!(!access.on && advice(&access).contains("the moon is in the way"));

        let machine = Machine::new();
        machine.write("idles", "");
        let access = machine.tailscale().set(true, None).await;
        assert!(!access.on && advice(&access).contains("changed nothing"));
    }

    #[tokio::test]
    async fn a_command_that_waits_for_the_user_is_given_up_and_its_page_told() {
        let machine = Machine::new();
        machine.write(
            "waits",
            "To enable, visit:\n\n\thttps://login.tailscale.com/f/serve?node=n1\n",
        );
        let mut tailscale = machine.tailscale();
        tailscale.patience = Duration::from_secs(5);
        for waits in [true, false] {
            if !waits {
                machine.write("idles", "");
            }
            let access = tailscale.set(true, None).await;
            assert!(!access.on);
            assert_eq!(
                access.advice.unwrap().link.as_deref(),
                Some("https://login.tailscale.com/f/serve?node=n1")
            );
        }
    }
}
