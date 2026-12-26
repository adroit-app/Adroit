//! The processes a running session's agent started, read and stopped only
//! through the host the session's record names.

use super::*;

use std::collections::HashMap;
use std::sync::Mutex;

use adroit_processes::Process;
use adroit_protocol::sessions::SessionProcess;

const GONE: &str = "the process has ended, or the session's agent did not start it";

/// Those each session's user asked to end, by session: one that ignores it
/// can outlive the process that started it, and with it its place under the
/// session's host.
#[derive(Clone, Default)]
pub struct Asked(Arc<Mutex<HashMap<String, Vec<Process>>>>);

impl Asked {
    pub(super) fn of(&self, id: &str) -> Vec<Process> {
        self.lock().get(id).cloned().unwrap_or_default()
    }

    fn add(&self, id: &str, told: Vec<Process>) {
        let mut all = self.lock();
        let asked = all.entry(id.to_owned()).or_default();
        asked.retain(|one| !told.contains(one));
        asked.extend(told);
    }

    /// Forgets those of session `id` that `running` no longer holds.
    fn keep(&self, id: &str, running: &[adroit_processes::Entry]) {
        let mut all = self.lock();
        let Some(asked) = all.get_mut(id) else {
            return;
        };
        asked.retain(|one| running.iter().any(|entry| Process::from(entry) == *one));
        if asked.is_empty() {
            all.remove(id);
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Vec<Process>>> {
        self.0.lock().unwrap_or_else(|held| held.into_inner())
    }
}

/// What the agents of `host` run now, and those of `known` still running,
/// with what they started. A process table that cannot be read must not keep
/// a session from closing, so then it is what was known.
pub(super) async fn left_running(host: u32, known: Vec<Process>) -> Vec<Process> {
    let before = known.clone();
    tokio::task::spawn_blocking(move || adroit_processes::running(host, &known))
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or(before)
}

/// Ends those of `known` still running, with what they started, and tells
/// them; none once nothing is left that can be ended.
pub(super) async fn end_left(host: u32, known: Vec<Process>) -> Vec<Process> {
    tokio::task::spawn_blocking(move || adroit_processes::end(host, &known))
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default()
}

impl Sessions {
    pub(super) async fn processes(&self, id: &str) -> Result<SessionsReply, String> {
        let (id, host) = self.running_host(id)?;
        let table = tokio::task::spawn_blocking(adroit_processes::snapshot)
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())?;
        self.asked.keep(&id, &table);
        let processes = adroit_processes::started_by(&table, host, &self.asked.of(&id))
            .into_iter()
            .map(|one| SessionProcess {
                pid: one.pid,
                started: one.started,
                name: one.name,
                command: one.command,
                memory: one.memory,
                parent: one.parent,
                cpu_time: one.cpu_time,
            })
            .collect();
        Ok(SessionsReply::Processes { id, processes })
    }

    pub(super) async fn process_details(
        &self,
        id: &str,
        pid: u32,
        started: u64,
    ) -> Result<SessionsReply, String> {
        let (id, host) = self.running_host(id)?;
        let asked = self.asked.of(&id);
        let process = Process { pid, started };
        let details =
            tokio::task::spawn_blocking(move || adroit_processes::details(host, &asked, process))
                .await
                .map_err(|error| error.to_string())?
                .map_err(|error| error.to_string())?
                .ok_or(GONE)?;
        Ok(SessionsReply::ProcessDetails {
            id,
            pid,
            folder: details.folder,
            ports: details.ports,
        })
    }

    pub(super) async fn stop_process(
        &self,
        id: &str,
        pid: u32,
        started: u64,
        how: Stop,
    ) -> Result<SessionsReply, String> {
        let (id, host) = self.running_host(id)?;
        let asked = self.asked.of(&id);
        let process = Process { pid, started };
        let told =
            tokio::task::spawn_blocking(move || adroit_processes::stop(host, &asked, process, how))
                .await
                .map_err(|error| error.to_string())?
                .map_err(|error| error.to_string())?;
        if told.is_empty() {
            return Err(GONE.into());
        }
        self.asked.add(&id, told);
        Ok(SessionsReply::ProcessStopped { id, pid })
    }

    /// The session's host, while it is the very process its record names.
    fn running_host(&self, id: &str) -> Result<(String, u32), String> {
        let id = self.resolve(id)?;
        let missing = || format!("there is no running session {id}");
        // A session id is a UUID's hex; anything else could step outside the
        // sessions folder.
        if id.is_empty() || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
            return Err(missing());
        }
        let record: Record = std::fs::read(self.dir.join(format!("{id}.json")))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .ok_or_else(missing)?;
        let host = record.pid.ok_or_else(missing)?;
        let identity = crate::process::identity(host).map_err(|_| missing())?;
        if record.pid_identity.as_deref() != Some(identity.as_str()) {
            return Err(missing());
        }
        Ok((id, host))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn record(sessions: &Sessions, pid: u32, identity: Option<String>) {
        let mut record: Record = serde_json::from_value(serde_json::json!({
            "id": "s1", "agent": "claude", "cwd": "/w", "started": 0,
        }))
        .unwrap();
        record.pid = Some(pid);
        record.pid_identity = identity;
        write_record(&sessions.dir.join("s1.json"), &record).unwrap();
    }

    #[tokio::test]
    async fn lists_and_stops_only_what_the_agent_of_the_named_host_started() {
        let (sessions, _dir) = super::super::tests::sessions(Vec::new());
        // This test process plays the host; the shell is its agent.
        let mut agent = std::process::Command::new("sh")
            .args(["-c", "sleep 30 & wait"])
            .spawn()
            .unwrap();
        let host = std::process::id();
        record(
            &sessions,
            host,
            Some(crate::process::identity(host).unwrap()),
        );
        let started = {
            let deadline = std::time::Instant::now() + Duration::from_secs(5);
            loop {
                let SessionsReply::Processes { processes, .. } =
                    sessions.processes("s1").await.unwrap()
                else {
                    panic!("not a process list");
                };
                // The tests running beside this one have the same host.
                if let Some(sleep) = processes
                    .iter()
                    .find(|one| one.name == "sleep" && one.parent == Some(agent.id()))
                {
                    break sleep.clone();
                }
                assert!(std::time::Instant::now() < deadline, "{processes:?}");
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        assert!(
            sessions
                .stop_process("s1", started.pid, started.started + 1, Stop::default())
                .await
                .is_err(),
            "a pid with another start names another process"
        );
        assert!(
            sessions
                .stop_process("s1", agent.id(), 0, Stop::default())
                .await
                .is_err(),
            "the agent is stopped with its session"
        );
        assert_eq!(
            sessions
                .stop_process("s1", started.pid, started.started, Stop::default())
                .await
                .unwrap(),
            SessionsReply::ProcessStopped {
                id: "s1".into(),
                pid: started.pid
            }
        );
        assert!(agent.wait().unwrap().success());
    }

    #[tokio::test]
    async fn tells_where_a_process_works_and_forces_one_that_ignores_being_asked() {
        let (sessions, dir) = super::super::tests::sessions(Vec::new());
        let folder = std::fs::canonicalize(dir.path()).unwrap();
        // The agent's child ignores SIGTERM, says so once it does, and ends by
        // itself in the end, so a failure here leaves nothing running.
        let mut agent = std::process::Command::new("sh")
            .args([
                "-c",
                "sh -c 'trap \"\" TERM; echo ready; n=0; while [ $n -lt 100 ]; do sleep 0.1; n=$((n+1)); done' & wait",
            ])
            .current_dir(&folder)
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut ready = String::new();
        std::io::BufRead::read_line(
            &mut std::io::BufReader::new(agent.stdout.as_mut().unwrap()),
            &mut ready,
        )
        .unwrap();
        let host = std::process::id();
        record(
            &sessions,
            host,
            Some(crate::process::identity(host).unwrap()),
        );
        let SessionsReply::Processes { processes, .. } = sessions.processes("s1").await.unwrap()
        else {
            panic!("not a process list");
        };
        let stubborn = processes
            .iter()
            .find(|one| one.parent == Some(agent.id()))
            .unwrap()
            .clone();
        let SessionsReply::ProcessDetails {
            folder: works_in, ..
        } = sessions
            .process_details("s1", stubborn.pid, stubborn.started)
            .await
            .unwrap()
        else {
            panic!("not a process's details");
        };
        assert_eq!(works_in.as_deref(), folder.to_str());
        assert!(
            sessions
                .process_details("s1", stubborn.pid, stubborn.started + 1)
                .await
                .is_err(),
            "a pid with another start names another process"
        );
        let stop = |force| {
            sessions.stop_process(
                "s1",
                stubborn.pid,
                stubborn.started,
                Stop {
                    force,
                    with_children: false,
                },
            )
        };
        stop(false).await.unwrap();
        tokio::time::sleep(Duration::from_millis(200)).await;
        assert!(
            agent.try_wait().unwrap().is_none(),
            "it ignored being asked"
        );
        stop(true).await.unwrap();
        tokio::task::spawn_blocking(move || agent.wait())
            .await
            .unwrap()
            .unwrap();
    }

    #[tokio::test]
    async fn forces_one_that_ignored_being_asked_with_the_process_that_started_it() {
        let (sessions, _dir) = super::super::tests::sessions(Vec::new());
        let mut agent = std::process::Command::new("sh")
            .args([
                "-c",
                "sh -c 'sh -c \"trap : TERM; echo ready; n=0; while [ \\$n -lt 100 ]; do sleep 0.1; n=\\$((n+1)); done\" & wait' & wait",
            ])
            .stdout(std::process::Stdio::piped())
            .spawn()
            .unwrap();
        let mut ready = String::new();
        std::io::BufRead::read_line(
            &mut std::io::BufReader::new(agent.stdout.as_mut().unwrap()),
            &mut ready,
        )
        .unwrap();
        let host = std::process::id();
        record(
            &sessions,
            host,
            Some(crate::process::identity(host).unwrap()),
        );
        let listed = async || {
            let SessionsReply::Processes { processes, .. } =
                sessions.processes("s1").await.unwrap()
            else {
                panic!("not a process list");
            };
            processes
        };
        let before = listed().await;
        let parent = before
            .iter()
            .find(|one| one.parent == Some(agent.id()))
            .unwrap();
        let stubborn = before
            .iter()
            .find(|one| one.parent == Some(parent.pid))
            .unwrap();
        let asked = Stop {
            force: false,
            with_children: true,
        };
        sessions
            .stop_process("s1", parent.pid, parent.started, asked)
            .await
            .unwrap();
        tokio::task::spawn_blocking(move || agent.wait())
            .await
            .unwrap()
            .unwrap();
        let outlived = listed().await;
        assert!(
            outlived.iter().any(|one| one.pid == stubborn.pid),
            "{outlived:?}"
        );
        let force = Stop {
            force: true,
            with_children: true,
        };
        sessions
            .stop_process("s1", stubborn.pid, stubborn.started, force)
            .await
            .unwrap();
        let deadline = std::time::Instant::now() + Duration::from_secs(5);
        while listed().await.iter().any(|one| one.pid == stubborn.pid) {
            assert!(std::time::Instant::now() < deadline, "it never ended");
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    #[tokio::test]
    async fn refuses_a_session_whose_recorded_host_is_another_process() {
        let (sessions, _dir) = super::super::tests::sessions(Vec::new());
        record(&sessions, std::process::id(), Some("a-reused-pid".into()));
        assert!(sessions.processes("s1").await.is_err());
        assert!(sessions.processes("missing").await.is_err());
        assert!(sessions.processes("../s1").await.is_err());
    }
}
