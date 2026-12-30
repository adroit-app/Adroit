//! A sleeping record can wake only its own private checkpoint and host launch.

use super::*;

pub(super) fn native(dir: &Path, id: &str) -> Option<String> {
    let metadata: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dir.join(format!("{id}.host.json"))).ok()?).ok()?;
    metadata["hello"]["session"].as_str().map(str::to_string)
}

pub(super) fn remove(dir: &Path, id: &str, suffix: &str) -> io::Result<()> {
    match std::fs::remove_file(dir.join(format!("{id}.{suffix}"))) {
        Ok(()) => File::open(dir)?.sync_all(),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

#[derive(Serialize, Deserialize)]
struct Waking {
    version: u32,
    prior: Record,
    replacement: String,
}

fn journal(dir: &Path, id: &str) -> Option<Waking> {
    use std::io::Read;
    let mut bytes = Vec::new();
    File::open(dir.join(format!("{id}.waking.json")))
        .ok()?
        .take(16 * 1024 * 1024 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > 16 * 1024 * 1024 {
        return None;
    }
    let journal: Waking = serde_json::from_slice(&bytes).ok()?;
    (journal.version == 1
        && journal.prior.id == id
        && !journal.replacement.is_empty()
        && journal.replacement.len() <= 128)
        .then_some(journal)
}

pub(super) fn retained(
    dir: &Path,
    record: &Record,
) -> Option<adroit_protocol::session::host::Sleeping> {
    kept(dir, record).or_else(|| {
        if record.stopped || record.released {
            return None;
        }
        let journal = journal(dir, &record.id)?;
        if record.host_instance.as_deref() != Some(&journal.replacement) {
            return None;
        }
        kept(dir, &journal.prior)
    })
}

pub(super) fn departed(record: &Record) -> bool {
    match (record.pid, record.pid_identity.as_deref()) {
        (Some(pid), Some(saved)) => match crate::process::identity(pid) {
            Ok(identity) => identity != saved,
            Err(_) => !group_runs(pid),
        },
        (None, _) => record.launch_barrier,
        (Some(_), None) => record.launch_barrier,
    }
}

async fn lock(file: File) -> Result<Held, String> {
    let deadline = tokio::time::Instant::now() + Duration::from_secs(50);
    loop {
        match file.try_lock() {
            Ok(()) => return Ok(Held::locked(file)),
            Err(std::fs::TryLockError::WouldBlock) => {}
            Err(error) => return Err(error.to_string()),
        }
        if tokio::time::Instant::now() >= deadline {
            return Err("the session is busy changing its host".into());
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

/// The lock on a session's log, taken to see that no host holds it. It is let
/// go by unlocking rather than by closing the file: a process being started
/// holds a copy of every open file until it runs its program, and the lock
/// with it.
struct Lease(File);

impl Lease {
    fn take(dir: &Path, id: &str, held: &str) -> Result<Self, String> {
        let file = std::fs::OpenOptions::new()
            .read(true)
            .write(true)
            .open(dir.join(format!("{id}.lease")))
            .map_err(|e| e.to_string())?;
        file.try_lock().map_err(|_| held.to_string())?;
        Ok(Self(file))
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

impl Sessions {
    pub(crate) async fn wait_woken(&self, id: &str) -> io::Result<()> {
        loop {
            let record: Record =
                serde_json::from_slice(&std::fs::read(self.dir.join(format!("{id}.json")))?)?;
            if record.stopped || record.released {
                return Err(io::Error::other("the session was stopped"));
            }
            if kept(&self.dir, &record).is_none() && ready(&self.socket(id)).await {
                return Ok(());
            }
            tokio::time::sleep(Duration::from_millis(100)).await;
        }
    }

    pub(crate) fn entry_limit(&self, id: &str) -> io::Result<usize> {
        let record: Record =
            serde_json::from_slice(&std::fs::read(self.dir.join(format!("{id}.json")))?)?;
        if record.id != id {
            return Err(io::Error::other("invalid session record"));
        }
        usize::try_from(record.max_entry.unwrap_or(self.max_entry)).map_err(io::Error::other)
    }

    /// Whether a launch-bound checkpoint keeps this conversation asleep.
    pub fn is_sleeping(&self, id: &str) -> bool {
        if crate::relay::socket_for(&self.dir, &format!("session/{id}")).is_none() {
            return false;
        }
        std::fs::read(self.dir.join(format!("{id}.json")))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Record>(&bytes).ok())
            .is_some_and(|record| record.id == id && retained(&self.dir, &record).is_some())
    }

    pub(super) async fn wake_lock(&self, id: &str) -> Result<Held, String> {
        use std::os::unix::fs::OpenOptionsExt;
        let dir = self.dir.join(".wake-locks");
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(dir.join(id))
            .map_err(|e| e.to_string())?;
        lock(file).await
    }

    pub(super) async fn recover_wake(&self, id: &str) -> Result<(), String> {
        let Some(journal) = journal(&self.dir, id) else {
            return Ok(());
        };
        let path = self.dir.join(format!("{id}.json"));
        let current: Record =
            serde_json::from_slice(&std::fs::read(&path).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
        if current.stopped
            || current.released
            || !self.dir.join(format!("{id}.sleeping.json")).exists()
            || current.host_instance == journal.prior.host_instance
            || kept(&self.dir, &current).is_some()
        {
            return remove(&self.dir, id, "waking.json").map_err(|e| e.to_string());
        }
        if current.id != journal.prior.id
            || current.agent != journal.prior.agent
            || current.cwd != journal.prior.cwd
            || current.host_instance.as_deref() != Some(&journal.replacement)
        {
            return Err("the interrupted wake no longer names this launch".into());
        }
        let remaining = current
            .start_timeout_ms
            .unwrap_or(45_000)
            .saturating_sub(now().saturating_sub(current.host_started.unwrap_or(0)));
        let deadline = tokio::time::Instant::now() + Duration::from_millis(remaining);
        loop {
            if ready(&self.socket(id)).await {
                return remove(&self.dir, id, "waking.json").map_err(|e| e.to_string());
            }
            if departed(&current) && gone(&self.socket(id)) {
                break;
            }
            if tokio::time::Instant::now() >= deadline {
                return Err("the interrupted wake still owns its agent".into());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        let _lease = Lease::take(&self.dir, id, "the interrupted wake still owns its log")?;
        if kept(&self.dir, &journal.prior).is_none() {
            return Err("the interrupted wake lost its saved checkpoint".into());
        }
        write_record(&path, &journal.prior).map_err(|e| e.to_string())?;
        remove(&self.dir, id, "waking.json").map_err(|e| e.to_string())
    }

    /// Restores a parked conversation in place, with a fresh launch credential.
    pub async fn wake(&self, id: &str) -> Result<Session, String> {
        self.wake_or_refuse(id).await.map_err(String::from)
    }

    /// `wake`, saying apart a refusal that waits for a sign-in.
    pub(super) async fn wake_or_refuse(&self, id: &str) -> Result<Session, Refusal> {
        let sessions = self.clone();
        let id = id.to_string();
        // A stream reset drops its waiter, never startup supervision or rollback.
        tokio::spawn(async move { sessions.wake_inner(&id).await })
            .await
            .map_err(|error| format!("the wake operation failed: {error}"))?
    }

    async fn wake_inner(&self, id: &str) -> Result<Session, Refusal> {
        let id = self.resolve(id)?;
        if crate::relay::socket_for(&self.dir, &format!("session/{id}")).is_none() {
            return Err("invalid session id".into());
        }
        let _changing = self.wake_lock(&id).await?;
        self.recover_wake(&id).await?;
        self.wake_locked(&id).await
    }

    /// `wake`, by a caller that holds the wake lock of `id` and recovered it.
    pub(super) async fn wake_locked(&self, id: &str) -> Result<Session, Refusal> {
        let id = id.to_string();
        let path = self.dir.join(format!("{id}.json"));
        let read = || -> Result<Record, String> {
            serde_json::from_slice::<Record>(&std::fs::read(&path).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())
                .and_then(|record| {
                    if record.id == id {
                        Ok(record)
                    } else {
                        Err("invalid session record".into())
                    }
                })
        };
        let old = read()?;
        let Some(marker) = kept(&self.dir, &old) else {
            if !old.stopped && !old.released && ready(&self.socket(&id)).await {
                let code = crate::codes::lookup(&self.dir, &id).map_err(|e| e.to_string())?;
                return Ok(session(
                    old,
                    status(&self.socket(&id)).await,
                    &self.dir,
                    code,
                    self.groups().as_ref(),
                ));
            }
            return Err("the session has no valid sleeping checkpoint".into());
        };
        let _native = lock(
            self.resume_lock_file(&old.agent, &marker.session)
                .map_err(|e| e.to_string())?,
        )
        .await?;
        native::before_resume(&self.dir, &old.agent, &marker.session)
            .map_err(|error| error.to_string())?;
        let current = read()?;
        if kept(&self.dir, &current).as_ref() != Some(&marker) {
            return Err("the sleeping session changed while waiting to wake".into());
        }
        wait_ended(&self.dir, &old).await?;
        drop(Lease::take(
            &self.dir,
            &id,
            "the previous host still owns the log",
        )?);
        if self
            .running_resume(&old.agent, &marker.session)
            .await
            .map_err(|e| e.to_string())?
            .is_some()
        {
            return Err("another host is writing the agent session".into());
        }
        native::before_launch(&self.dir, &old.agent, &marker.session)
            .map_err(|error| error.to_string())?;
        directory(&old.cwd)?;
        let agent = &self.kept_agent(&old)?;
        let replacement = uuid::Uuid::now_v7().simple().to_string();
        let waking = Waking {
            version: 1,
            prior: old.clone(),
            replacement: replacement.clone(),
        };
        write_record(&self.dir.join(format!("{id}.waking.json")), &waking)
            .map_err(|e| e.to_string())?;
        File::open(&self.dir)
            .and_then(|file| file.sync_all())
            .map_err(|e| e.to_string())?;
        let mut record = Record {
            launch: Some(agent.clone()),
            checkpoint_cwd: None,
            ..old.clone()
        };
        let checkpoint = self.dir.join(format!("{id}.checkpoint.json"));
        if let Err(error) = self
            .launch(
                &mut record,
                agent,
                Some(&marker.session),
                Some(Restored {
                    file: &checkpoint,
                    instance: &replacement,
                    cwd: old.checkpoint_cwd.as_deref(),
                }),
                &[],
            )
            .await
        {
            if kept(&self.dir, &record).is_some() {
                remove(&self.dir, &id, "waking.json").map_err(|e| e.to_string())?;
                let code = crate::codes::lookup(&self.dir, &id).map_err(|e| e.to_string())?;
                return Ok(session(
                    record,
                    None,
                    &self.dir,
                    code,
                    self.groups().as_ref(),
                ));
            }
            write_record(&path, &old).map_err(|e| {
                let reason = error.reason.as_str();
                format!("{reason}; the sleeping record could not be restored: {e}")
            })?;
            remove(&self.dir, &id, "waking.json").map_err(|e| e.to_string())?;
            return Err(error);
        }
        // The old marker is inert under the new instance. Unlinking it here
        // could race a replacement that has already published its next sleep.
        remove(&self.dir, &id, "waking.json").map_err(|e| e.to_string())?;
        let code = crate::codes::lookup(&self.dir, &id).map_err(|e| e.to_string())?;
        Ok(session(
            record,
            status(&self.socket(&id)).await,
            &self.dir,
            code,
            self.groups().as_ref(),
        ))
    }
}

pub(super) async fn wait_ended(dir: &Path, record: &Record) -> Result<(), String> {
    let deadline = tokio::time::Instant::now() + RELEASE;
    loop {
        // Historical PIDs are never signal targets. A reused PID cannot still
        // lead the old group; an ambiguous surviving group is not safe.
        if departed(record) && gone(&dir.join(format!("{}.sock", record.id))) {
            return Ok(());
        }
        if tokio::time::Instant::now() >= deadline {
            return Err("the previous sleeping host has not safely ended".into());
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

pub(super) fn kept(
    dir: &Path,
    record: &Record,
) -> Option<adroit_protocol::session::host::Sleeping> {
    use std::io::Read;
    if record.stopped || record.released {
        return None;
    }
    let mut bytes = Vec::new();
    File::open(dir.join(format!("{}.sleeping.json", record.id)))
        .ok()?
        .take(16 * 1024 + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() > 16 * 1024 {
        return None;
    }
    let marker: adroit_protocol::session::host::Sleeping = serde_json::from_slice(&bytes).ok()?;
    marker.validate().ok()?;
    if record.host_instance.as_deref() != Some(&marker.instance)
        || !dir.join(format!("{}.checkpoint.json", record.id)).is_file()
    {
        return None;
    }
    let metadata: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dir.join(format!("{}.host.json", record.id))).ok()?)
            .ok()?;
    (metadata["hello"]["session"].as_str() == Some(&marker.session)).then_some(marker)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn an_unadmitted_launch_cannot_have_started_an_agent() {
        let mut record: Record =
            serde_json::from_value(json!({"id":"s1","cwd":"/work","agent":"fake","started":1}))
                .unwrap();
        assert!(!departed(&record));
        record.launch_barrier = true;
        assert!(departed(&record));
        record.pid = Some(std::process::id());
        assert!(departed(&record));
        record.pid_identity = Some(crate::process::identity(std::process::id()).unwrap());
        assert!(!departed(&record));
    }

    #[tokio::test]
    async fn a_new_sleep_cycle_supersedes_a_leftover_wake_journal() {
        let (sessions, _dir) = super::super::tests::sessions(Vec::new());
        let current: Record = serde_json::from_value(
            json!({"id":"s1","cwd":"/work","agent":"fake","started":1,"host_instance":"new"}),
        )
        .unwrap();
        let mut prior = current.clone();
        prior.host_instance = Some("old".into());
        write_record(&sessions.dir.join("s1.json"), &current).unwrap();
        write_record(
            &sessions.dir.join("s1.waking.json"),
            &Waking {
                version: 1,
                prior,
                replacement: "new".into(),
            },
        )
        .unwrap();
        std::fs::write(sessions.dir.join("s1.checkpoint.json"), "{}").unwrap();
        std::fs::write(
            sessions.dir.join("s1.host.json"),
            json!({"hello":{"session":"native"}}).to_string(),
        )
        .unwrap();
        std::fs::write(
            sessions.dir.join("s1.sleeping.json"),
            json!({"version":1,"session":"native","through":9,"instance":"new"}).to_string(),
        )
        .unwrap();
        sessions.recover_wake("s1").await.unwrap();
        assert!(!sessions.dir.join("s1.waking.json").exists());
        assert!(kept(&sessions.dir, &current).is_some());
    }

    #[test]
    fn a_sleeping_record_kept_in_an_older_shape_wakes_as_the_machine_now_sets_its_agent_up() {
        let (sessions, dir) = super::super::tests::sessions(Vec::new());
        let older: Record = serde_json::from_value(json!({
            "id": "s1", "cwd": dir.path().display().to_string(), "agent": "claude", "started": 1,
            "launch": {"adapter": "claude", "home": "/accounts/work"}
        }))
        .unwrap();
        assert_eq!(older.launch, None);
        assert_eq!(
            sessions.kept_agent(&older).unwrap(),
            sessions.agents["claude"]
        );

        let gone = Record {
            agent: "gone".into(),
            ..older
        };
        assert!(sessions.kept_agent(&gone).is_err());
    }

    #[test]
    fn a_sleep_marker_must_match_the_record_launch_and_native_identity() {
        let dir = tempfile::tempdir().unwrap();
        let mut record: Record = serde_json::from_value(
            json!({"id":"s1","cwd":"/work","agent":"fake","started":1,"host_instance":"launch"}),
        )
        .unwrap();
        std::fs::write(
            dir.path().join("s1.sleeping.json"),
            json!({"version":1,"session":"native","through":42,"instance":"launch"}).to_string(),
        )
        .unwrap();
        std::fs::write(dir.path().join("s1.checkpoint.json"), "{}").unwrap();
        std::fs::write(
            dir.path().join("s1.host.json"),
            json!({"hello":{"session":"native"}}).to_string(),
        )
        .unwrap();
        assert!(kept(dir.path(), &record).is_some());
        record.host_instance = Some("replacement".into());
        assert!(kept(dir.path(), &record).is_none());
        record.host_instance = Some("launch".into());
        record.stopped = true;
        assert!(kept(dir.path(), &record).is_none());
        record.stopped = false;
        std::fs::write(
            dir.path().join("s1.host.json"),
            json!({"hello":{"session":"other"}}).to_string(),
        )
        .unwrap();
        assert!(kept(dir.path(), &record).is_none());
    }

    #[test]
    fn a_log_let_go_is_free_though_a_process_being_started_holds_a_copy_of_its_file() {
        let dir = tempfile::tempdir().unwrap();
        File::create(dir.path().join("s1.lease")).unwrap();
        let lease = Lease::take(dir.path(), "s1", "held").unwrap();
        let _inherited = lease.0.try_clone().unwrap();
        assert_eq!(
            Lease::take(dir.path(), "s1", "held").err().as_deref(),
            Some("held")
        );
        drop(lease);
        assert!(Lease::take(dir.path(), "s1", "held").is_ok());
    }

    #[tokio::test]
    async fn stopping_a_sleeping_record_revokes_its_checkpoint_without_reaching_a_host() {
        let (sessions, _dir) = super::super::tests::sessions(Vec::new());
        let record: Record = serde_json::from_value(json!({
            "id":"s1", "cwd":"/work", "agent":"fake", "started":1,
            "host_instance":"launch", "mcp_secret":"old-secret",
            "pid":4294967295u32, "pid_identity":"missing",
        }))
        .unwrap();
        write_record(&sessions.dir.join("s1.json"), &record).unwrap();
        std::fs::write(
            sessions.dir.join("s1.sleeping.json"),
            json!({"version":1,"session":"native","through":42,"instance":"launch"}).to_string(),
        )
        .unwrap();
        std::fs::write(sessions.dir.join("s1.checkpoint.json"), "{}").unwrap();
        std::fs::write(
            sessions.dir.join("s1.host.json"),
            json!({"hello":{"session":"native"}}).to_string(),
        )
        .unwrap();
        sessions.end("s1", false).await.unwrap();
        let stopped: Record =
            serde_json::from_slice(&std::fs::read(sessions.dir.join("s1.json")).unwrap()).unwrap();
        assert!(stopped.stopped);
        assert!(stopped.mcp_secret.is_none());
        assert!(!sessions.dir.join("s1.sleeping.json").exists());
        assert!(!sessions.dir.join("s1.checkpoint.json").exists());
        assert!(sessions.wake("s1").await.is_err());
    }
}
