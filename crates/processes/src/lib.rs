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
    /// The processor time it has used since it started, in milliseconds, over
    /// every core.
    pub cpu_time: u64,
}

/// What is read of one process only when it is asked for: finding its ports
/// goes through every socket of the machine.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Details {
    /// The folder it works in; none when the machine does not tell.
    pub folder: Option<String>,
    /// The TCP ports it listens on, in order.
    pub ports: Vec<u16>,
}

/// One process, told from a later one of the same pid by when it started.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Process {
    pub pid: u32,
    pub started: u64,
}

impl From<&Entry> for Process {
    fn from(entry: &Entry) -> Self {
        Self {
            pid: entry.pid,
            started: entry.started,
        }
    }
}

/// How a process is stopped.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Stop {
    /// End it at once, rather than ask it to end, which it may ignore.
    pub force: bool,
    /// Stop what it started as well.
    pub with_children: bool,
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
/// what it started in turn. Of those `asked` to end, one that outlived the
/// process that started it is no longer under the host, and is told last.
pub fn started_by(table: &[Entry], host: u32, asked: &[Process]) -> Vec<Entry> {
    let mut found = Vec::new();
    let mut seen = std::collections::HashSet::from([host]);
    let agents = sorted_children(table, host)
        .into_iter()
        .filter(|child| !keeps_awake(child))
        .map(|agent| (agent.pid, false));
    let outlived = table
        .iter()
        .filter(|one| asked.contains(&Process::from(*one)))
        .map(|one| (one.pid, true));
    let mut stack: Vec<(u32, bool)> = agents.chain(outlived).collect();
    stack.reverse();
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

/// The processes stopping `process` stops: itself, then, `with_children`, what
/// it started. Empty unless it is still one [`started_by`] tells.
pub fn to_stop(
    table: &[Entry],
    host: u32,
    asked: &[Process],
    process: Process,
    with_children: bool,
) -> Vec<Process> {
    if !is_started_by(table, host, asked, process) {
        return Vec::new();
    }
    let mut found = vec![process];
    let mut at = 0;
    while with_children && at < found.len() {
        for child in sorted_children(table, found[at].pid) {
            if !found.iter().any(|one| one.pid == child.pid) {
                found.push(child.into());
            }
        }
        at += 1;
    }
    found
}

fn is_started_by(table: &[Entry], host: u32, asked: &[Process], process: Process) -> bool {
    started_by(table, host, asked)
        .iter()
        .any(|one| Process::from(one) == process)
}

/// The machine's process table now.
pub fn snapshot() -> std::io::Result<Vec<Entry>> {
    use sysinfo::{ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System, UpdateKind};
    let mut system = System::new().map_err(std::io::Error::other)?;
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing()
            .with_cmd(UpdateKind::Always)
            .with_memory()
            .with_cpu(),
    );
    Ok(system
        .processes()
        .iter()
        // A thread of the agent, signalled, would end the agent.
        .filter(|(_, process)| process.thread_kind().is_none())
        // One that has ended stays in the table until its parent asks how.
        .filter(|(_, process)| process.status() != ProcessStatus::Zombie)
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
            cpu_time: process.accumulated_cpu_time(),
        })
        .collect())
}

/// Stops `process` as `how` says, and tells every process that was told to
/// end; none when [`started_by`] does not tell it any more.
pub fn stop(
    host: u32,
    asked: &[Process],
    process: Process,
    how: Stop,
) -> std::io::Result<Vec<Process>> {
    let told = to_stop(&snapshot()?, host, asked, process, how.with_children);
    let Some((first, children)) = told.split_first() else {
        return Ok(told);
    };
    signal(first.pid, how.force)?;
    for child in children {
        // Many end with the process that started them.
        match signal(child.pid, how.force) {
            Err(error) if !gone(&error) => return Err(error),
            _ => {}
        }
    }
    Ok(told)
}

/// What the agents of `host` started runs now, and those of `known` that
/// outlived the process that started them, with what they started.
pub fn running(host: u32, known: &[Process]) -> std::io::Result<Vec<Process>> {
    let table = snapshot()?;
    Ok(started_by(&table, host, known)
        .iter()
        .map(Process::from)
        .collect())
}

/// Ends at once those of `known` still running and what they started, and
/// tells them; none once all have ended. One this user may not signal is
/// left out, as waiting for it would never be over.
pub fn end(host: u32, known: &[Process]) -> std::io::Result<Vec<Process>> {
    // A process that starts another between being listed and being killed
    // leaves it with nothing to find it by, so all are halted first: one that
    // is halted starts nothing.
    let mut halted: Vec<Process> = Vec::new();
    let mut found = running(host, known)?;
    loop {
        found.retain(|one| !halted.contains(one) && halt(one.pid).is_ok());
        if found.is_empty() {
            break;
        }
        halted.append(&mut found);
        // Those halted already must not be left so.
        found = running(host, &halted).unwrap_or_default();
    }
    halted.retain(|one| signal(one.pid, true).is_ok());
    Ok(halted)
}

/// What `process` works in and listens on, while [`started_by`] tells it.
pub fn details(host: u32, asked: &[Process], process: Process) -> std::io::Result<Option<Details>> {
    if !is_started_by(&snapshot()?, host, asked, process) {
        return Ok(None);
    }
    Ok(Some(Details {
        folder: folder(process.pid)?,
        ports: ports(process.pid),
    }))
}

/// How much earlier than it did a process may be told to have begun: Linux
/// counts it from a boot time that is rounded too.
const ROUNDED: std::time::Duration = std::time::Duration::from_secs(5);

/// The name of a process that works in `folder` or names it in its command,
/// as an editor does. One of this user's that began since `folder` was made
/// and hides where it works is an error; those of others are not known.
pub fn working_in(folder: impl AsRef<std::path::Path>) -> std::io::Result<Option<String>> {
    working_in_among(folder.as_ref(), |_| true)
}

fn working_in_among(
    named: &std::path::Path,
    looked_at: impl Fn(u32) -> bool,
) -> std::io::Result<Option<String>> {
    use sysinfo::{
        Pid, Process, ProcessRefreshKind, ProcessStatus, ProcessesToUpdate, System, UpdateKind,
    };
    let real = std::fs::canonicalize(named)?;
    // Older ones that hide it, as a key agent does, run on most machines and
    // would have every folder taken for used. Where the machine does not tell
    // when it was made, any may have begun since.
    let made = std::fs::metadata(&real)?
        .created()
        .ok()
        .and_then(|at| at.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |at| at.saturating_sub(ROUNDED).as_secs());
    let told = ProcessRefreshKind::nothing()
        .with_cmd(UpdateKind::Always)
        .with_cwd(UpdateKind::Always)
        .with_user(UpdateKind::Always);
    let mut system = System::new().map_err(std::io::Error::other)?;
    system.refresh_processes_specifics(ProcessesToUpdate::All, true, told);
    let uses = |process: &Process| {
        process.cwd().is_some_and(|cwd| cwd.starts_with(&real))
            || process.cmd().iter().any(|part| {
                let part = part.to_string_lossy();
                [named, &real]
                    .iter()
                    .any(|folder| names(&part, &folder.to_string_lossy()))
            })
    };
    let used = system
        .processes()
        .values()
        .find(|process| looked_at(process.pid().as_u32()) && uses(process));
    if let Some(process) = used {
        return Ok(Some(process.name().to_string_lossy().into_owned()));
    }
    let unread = || std::io::Error::other("where a process works cannot be read");
    let own = system
        .process(Pid::from_u32(std::process::id()))
        .filter(|own| own.cwd().is_some())
        .and_then(|own| own.user_id().cloned())
        .ok_or_else(unread)?;
    let hides = |process: &Process| {
        process.cwd().is_none()
            && process.user_id() == Some(&own)
            && process.start_time() >= made
            && process.thread_kind().is_none()
            && process.status() != ProcessStatus::Zombie
    };
    let hidden: Vec<Pid> = system
        .processes()
        .iter()
        .filter(|(pid, process)| looked_at(pid.as_u32()) && hides(process))
        .map(|(pid, _)| *pid)
        .collect();
    // One that was ending as it was read is gone by the second look, or is
    // seen to be ending still.
    system.refresh_processes_specifics(ProcessesToUpdate::Some(&hidden), true, told);
    let hides = |pid: Pid| system.process(pid).is_some_and(hides) && !ending(pid.as_u32());
    if hidden.into_iter().any(hides) {
        return Err(unread());
    }
    Ok(None)
}

/// Whether the process `pid` is ending or gone. One that is ending has given up
/// its folder some time before Linux shows it as a zombie.
#[cfg(target_os = "linux")]
fn ending(pid: u32) -> bool {
    match std::fs::read(format!("/proc/{pid}/stat")) {
        Ok(stat) => exiting(&String::from_utf8_lossy(&stat)),
        Err(error) => error.kind() == std::io::ErrorKind::NotFound || gone(&error),
    }
}

#[cfg(not(target_os = "linux"))]
fn ending(_pid: u32) -> bool {
    false
}

/// Whether Linux's line `stat` of a process marks it as exiting.
#[cfg(target_os = "linux")]
fn exiting(stat: &str) -> bool {
    // The name before the last parenthesis may hold spaces and parentheses.
    stat.rsplit_once(')')
        .and_then(|(_, rest)| rest.split_whitespace().nth(6))
        .and_then(|flags| flags.parse::<i64>().ok())
        .is_some_and(|flags| flags & i64::from(libc::PF_EXITING) != 0)
}

/// Whether `text` names `folder` or something in it, rather than another
/// whose name begins the same.
fn names(text: &str, folder: &str) -> bool {
    text.match_indices(folder).any(|(at, _)| {
        !text[at + folder.len()..]
            .starts_with(|next: char| next.is_alphanumeric() || matches!(next, '-' | '_'))
    })
}

fn folder(pid: u32) -> std::io::Result<Option<String>> {
    use sysinfo::{Pid, ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let pid = Pid::from_u32(pid);
    let mut system = System::new().map_err(std::io::Error::other)?;
    system.refresh_processes_specifics(
        ProcessesToUpdate::Some(&[pid]),
        true,
        ProcessRefreshKind::nothing().with_cwd(UpdateKind::Always),
    );
    Ok(system
        .process(pid)
        .and_then(|process| process.cwd())
        .map(|cwd| cwd.to_string_lossy().into_owned()))
}

/// None where the machine does not tell them: what else is known of the
/// process is still worth telling.
fn ports(pid: u32) -> Vec<u16> {
    let mut ports: Vec<u16> = listeners::get_all()
        .map(|all| {
            all.into_iter()
                .filter(|one| {
                    one.process.pid == pid
                        && one.protocol == listeners::Protocol::TCP
                        && one.state == listeners::SocketState::Listen
                })
                .map(|one| one.socket.port())
                .collect()
        })
        .unwrap_or_default();
    ports.sort_unstable();
    ports.dedup();
    ports
}

#[cfg(unix)]
fn gone(error: &std::io::Error) -> bool {
    error.raw_os_error() == Some(libc::ESRCH)
}

#[cfg(not(unix))]
fn gone(_error: &std::io::Error) -> bool {
    false
}

#[cfg(unix)]
fn signal(pid: u32, force: bool) -> std::io::Result<()> {
    let pid = libc::pid_t::try_from(pid).map_err(std::io::Error::other)?;
    send(pid, if force { libc::SIGKILL } else { libc::SIGTERM })
}

/// Keeps a process from running on until it is ended.
#[cfg(unix)]
fn halt(pid: u32) -> std::io::Result<()> {
    send(
        libc::pid_t::try_from(pid).map_err(std::io::Error::other)?,
        libc::SIGSTOP,
    )
}

#[cfg(not(unix))]
fn halt(pid: u32) -> std::io::Result<()> {
    signal(pid, true)
}

#[cfg(unix)]
fn send(pid: libc::pid_t, signal: libc::c_int) -> std::io::Result<()> {
    // SAFETY: kill only sends a signal; the pid was just checked to name the
    // process meant.
    if unsafe { libc::kill(pid, signal) } == -1 {
        return Err(std::io::Error::last_os_error());
    }
    Ok(())
}

#[cfg(not(unix))]
fn signal(_pid: u32, _force: bool) -> std::io::Result<()> {
    Err(std::io::Error::new(
        std::io::ErrorKind::Unsupported,
        "stopping a process is not supported here",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_each_port_a_process_listens_on() {
        let bound: Vec<_> = (0..2)
            .map(|_| std::net::TcpListener::bind("127.0.0.1:0").unwrap())
            .collect();
        let found = ports(std::process::id());
        assert!(found.is_sorted(), "{found:?}");
        for one in bound {
            let port = one.local_addr().unwrap().port();
            assert!(found.contains(&port), "{port} is not in {found:?}");
        }
    }

    #[test]
    fn tells_no_port_a_process_only_connects_from() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let client = std::net::TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let from = client.local_addr().unwrap().port();
        let found = ports(std::process::id());
        assert!(!found.contains(&from), "{from} is in {found:?}");
    }

    #[cfg(unix)]
    #[test]
    fn tells_a_process_that_works_in_a_folder_or_names_it() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("fix");
        let inner = folder.join("src");
        std::fs::create_dir_all(&inner).unwrap();
        std::fs::create_dir(dir.path().join("fix-2")).unwrap();
        let run = |cwd: &std::path::Path, named: &std::path::Path| {
            std::process::Command::new("sh")
                .args(["-c", "read line; exit", "sh"])
                .arg(named)
                .current_dir(cwd)
                .stdin(std::process::Stdio::piped())
                .spawn()
                .unwrap()
        };
        let elsewhere = dir.path();
        let beside = dir.path().join("fix-2");
        for (cwd, named, uses) in [
            (folder.as_path(), elsewhere, true),
            (&inner, elsewhere, true),
            (elsewhere, folder.as_path(), true),
            (elsewhere, &inner.join("main.rs"), true),
            (elsewhere, elsewhere, false),
            (&beside, &beside, false),
        ] {
            let mut child = run(cwd, named);
            let told = working_in_among(&folder, |pid| pid == child.id()).unwrap();
            child.kill().unwrap();
            child.wait().unwrap();
            assert_eq!(told.is_some(), uses, "{cwd:?} {named:?}: {told:?}");
        }
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_process_that_hides_where_it_works_is_not_taken_for_one_that_works_elsewhere() {
        use std::io::Read;
        let prctl = libc::SYS_prctl;
        let hide = format!("syscall({prctl}, 4, 0) == 0 or die; $| = 1; print 1; <STDIN>");
        let run = |cwd: &std::path::Path| {
            let mut child = std::process::Command::new("perl")
                .args(["-e", &hide])
                .current_dir(cwd)
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .spawn()
                .unwrap();
            let mut hidden = [0];
            let told = child.stdout.as_mut().unwrap();
            told.read_exact(&mut hidden).unwrap();
            child
        };
        let dir = tempfile::tempdir().unwrap();
        let mut child = run(dir.path());

        let told = working_in_among(dir.path(), |pid| pid == child.id());

        child.kill().unwrap();
        child.wait().unwrap();
        assert!(told.is_err(), "{told:?}");
    }

    #[cfg(target_os = "linux")]
    #[test]
    fn a_process_that_is_ending_is_known_before_it_is_a_zombie() {
        assert!(exiting("71 (a) b (c) R 1 71 71 0 -1 4194308 90 0 0 0"));
        assert!(!exiting("71 (a) b (c) R 1 71 71 0 -1 4194304 90 0 0 0"));
        let mut child = std::process::Command::new("sleep")
            .arg("60")
            .spawn()
            .unwrap();
        let running = ending(child.id());
        child.kill().unwrap();
        child.wait().unwrap();
        assert!(!running);
        assert!(ending(child.id()));
    }

    #[test]
    fn counts_the_processor_time_used_since_the_process_started() {
        let used = || {
            let pid = std::process::id();
            let table = snapshot().unwrap();
            table.iter().find(|one| one.pid == pid).unwrap().cpu_time
        };
        let before = used();
        let until = std::time::Instant::now() + std::time::Duration::from_millis(300);
        while std::time::Instant::now() < until {
            std::hint::black_box(0);
        }
        assert!(used() >= before + 100);
    }
}
