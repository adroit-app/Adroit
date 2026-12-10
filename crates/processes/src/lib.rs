//! The processes a session's agent started, read from the machine's process
//! table, and stopping one of them.

use serde::{Deserialize, Serialize};

/// One process of the machine's process table.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub pid: u32,
    pub parent: Option<u32>,
    /// When it started, in seconds since the epoch: with `pid`, it names one
    /// process even after its pid is reused.
    pub started: u64,
    pub name: String,
    pub command: String,
    /// Resident memory, in bytes.
    pub memory: u64,
}

/// What a session host runs beside its agent to keep the machine awake
/// (`crates/session-host/src/awake.rs`): what these start is the host's.
const KEEPING_AWAKE: &[&str] = &["caffeinate", "systemd-inhibit", "gnome-session-inhibit"];

/// Read from the program it runs as well, since Linux cuts a process's name
/// short.
fn keeps_awake(entry: &Entry) -> bool {
    let program = entry.command.split_whitespace().next().unwrap_or_default();
    let program = program.rsplit('/').next().unwrap_or(program);
    KEEPING_AWAKE.contains(&program) || KEEPING_AWAKE.contains(&entry.name.as_str())
}

/// What the agents of the session host `host` started, each followed by
/// what it started in turn.
pub fn started_by(table: &[Entry], host: u32) -> Vec<Entry> {
    let mut found = Vec::new();
    let mut seen = std::collections::HashSet::from([host]);
    let mut stack: Vec<(u32, bool)> = sorted_children(table, host)
        .into_iter()
        .filter(|child| !keeps_awake(child))
        .rev()
        .map(|agent| (agent.pid, false))
        .collect();
    while let Some((pid, listed)) = stack.pop() {
        if !seen.insert(pid) {
            continue;
        }
        if listed && let Some(entry) = table.iter().find(|one| one.pid == pid) {
            found.push(entry.clone());
        }
        for child in sorted_children(table, pid).into_iter().rev() {
            stack.push((child.pid, true));
        }
    }
    found
}

fn sorted_children(table: &[Entry], parent: u32) -> Vec<&Entry> {
    let mut children: Vec<&Entry> = table
        .iter()
        .filter(|one| one.parent == Some(parent) && one.pid != parent)
        .collect();
    children.sort_by_key(|one| one.pid);
    children
}

/// Whether `pid`, started at `started`, is still a process the agents of
/// `host` started.
pub fn may_stop(table: &[Entry], host: u32, pid: u32, started: u64) -> bool {
    started_by(table, host)
        .iter()
        .any(|one| one.pid == pid && one.started == started)
}

/// The machine's process table now.
pub fn snapshot() -> std::io::Result<Vec<Entry>> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let mut system = System::new().map_err(std::io::Error::other)?;
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_cmd(UpdateKind::Always)
            .with_memory(),
    );
    Ok(system
        .processes()
        .iter()
        // A thread of the agent, signalled, would end the agent.
        .filter(|(_, process)| process.thread_kind().is_none())
        .map(|(pid, process)| Entry {
            pid: pid.as_u32(),
            parent: process.parent().map(|parent| parent.as_u32()),
            started: process.start_time(),
            name: process.name().to_string_lossy().into_owned(),
            command: process
                .cmd()
                .iter()
                .map(|part| part.to_string_lossy())
                .collect::<Vec<_>>()
                .join(" "),
            memory: process.memory(),
        })
        .collect())
}

/// Asks `pid` to end, if it is still the process the agents of `host`
/// started at `started`; false when it is not.
pub fn stop(host: u32, pid: u32, started: u64) -> std::io::Result<bool> {
    if !may_stop(&snapshot()?, host, pid, started) {
        return Ok(false);
    }
    terminate(pid)?;
    Ok(true)
}

#[cfg(unix)]
fn terminate(pid: u32) -> std::io::Result<()> {
    let pid = libc::pid_t::try_from(pid).map_err(std::io::Error::other)?;
    // SAFETY: kill only sends a signal; the pid was just checked to name the
    // process meant.
    if unsafe { libc::kill(pid, libc::SIGTERM) } == -1 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(unix))]
fn terminate(_pid: u32) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "stopping a process is not supported here",
    ))
}
