//! The processes a running session's agent started, read and stopped only
//! through the host the session's record names.

use super::*;

use adroit_protocol::sessions::SessionProcess;

impl Sessions {
    pub(super) async fn processes(&self, id: &str) -> Result<SessionsReply, String> {
        let (id, host) = self.running_host(id)?;
        let table = tokio::task::spawn_blocking(adroit_processes::snapshot)
            .await
            .map_err(|error| error.to_string())?
            .map_err(|error| error.to_string())?;
        let processes = adroit_processes::started_by(&table, host)
            .into_iter()
            .map(|one| SessionProcess {
                pid: one.pid,
                started: one.started,
                name: one.name,
                command: one.command,
                memory: one.memory,
            })
            .collect();
        Ok(SessionsReply::Processes { id, processes })
    }

    pub(super) async fn stop_process(
        &self,
        id: &str,
        pid: u32,
        started: u64,
    ) -> Result<SessionsReply, String> {
        let (id, host) = self.running_host(id)?;
        let stopped =
            tokio::task::spawn_blocking(move || adroit_processes::stop(host, pid, started))
                .await
                .map_err(|error| error.to_string())?
                .map_err(|error| error.to_string())?;
        if !stopped {
            return Err("the process has ended, or the session's agent did not start it".into());
        }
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
                if let Some(sleep) = processes.iter().find(|one| one.name == "sleep") {
                    break sleep.clone();
                }
                assert!(std::time::Instant::now() < deadline, "{processes:?}");
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        assert!(
            sessions
                .stop_process("s1", started.pid, started.started + 1)
                .await
                .is_err(),
            "a pid with another start names another process"
        );
        assert!(
            sessions.stop_process("s1", agent.id(), 0).await.is_err(),
            "the agent is stopped with its session"
        );
        assert_eq!(
            sessions
                .stop_process("s1", started.pid, started.started)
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
    async fn refuses_a_session_whose_recorded_host_is_another_process() {
        let (sessions, _dir) = super::super::tests::sessions(Vec::new());
        record(&sessions, std::process::id(), Some("a-reused-pid".into()));
        assert!(sessions.processes("s1").await.is_err());
        assert!(sessions.processes("missing").await.is_err());
        assert!(sessions.processes("../s1").await.is_err());
    }
}
