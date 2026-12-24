//! Generation-fenced native writers. Provider commands remain opaque ACP data.
use super::*;
use std::io::Read;
use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt};
use std::os::unix::process::CommandExt;

use acp_adapter::acp::v1::schema::CreateTerminalRequest;
use adroit_protocol::session::host;
use sha2::Digest;

const MAX_REQUEST: usize = 32 << 20;
const WAIT: Duration = Duration::from_secs(20);

fn key(agent: &str, session: &str) -> String {
    hex::encode(sha2::Sha256::digest(format!("{agent}\0{session}")))
}

pub(super) fn lock_file(dir: &Path, agent: &str, session: &str) -> io::Result<File> {
    let locks = dir.join(".resume-locks");
    std::fs::create_dir_all(&locks)?;
    std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(locks.join(key(agent, session)))
}

/// A lock taken on a file. It is let go by unlocking rather than by closing
/// the file: a process being started holds a copy of every open file until it
/// runs its program, and the lock with it.
pub(super) struct Held(File);

impl Held {
    pub(super) fn take(file: File) -> Result<Self, std::fs::TryLockError> {
        file.try_lock()?;
        Ok(Self(file))
    }

    /// `file`, whose lock is taken already.
    pub(super) fn locked(file: File) -> Self {
        Self(file)
    }

    /// The file as a process being started holds it.
    #[cfg(test)]
    pub(super) fn copied(&self) -> File {
        self.0.try_clone().unwrap()
    }
}

impl Drop for Held {
    fn drop(&mut self) {
        let _ = self.0.unlock();
    }
}

fn folder(dir: &Path) -> PathBuf {
    dir.join(".native-tui")
}
fn marker_path(dir: &Path, agent: &str, session: &str) -> PathBuf {
    folder(dir).join(format!("{}.json", key(agent, session)))
}
fn request_path(dir: &Path, marker: &Marker) -> PathBuf {
    folder(dir).join(format!(
        "{}.{}.request.json",
        key(&marker.agent, &marker.session),
        marker.generation
    ))
}

#[derive(Serialize, Deserialize)]
struct Process {
    pid: u32,
    identity: String,
}

impl Process {
    fn current() -> io::Result<Self> {
        let pid = std::process::id();
        Ok(Self {
            pid,
            identity: crate::process::identity(pid)?,
        })
    }
    fn alive(&self) -> bool {
        crate::process::identity(self.pid).is_ok_and(|identity| identity == self.identity)
    }

    fn group_alive(&self) -> bool {
        match crate::process::identity(self.pid) {
            Ok(identity) => identity == self.identity,
            Err(_) => group_runs(self.pid),
        }
    }
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
enum Phase {
    Reserved,
    HandedOff,
    Running,
    Revoked,
}

#[derive(Serialize, Deserialize)]
struct Marker {
    version: u32,
    agent: String,
    session: String,
    source: String,
    cwd: String,
    generation: String,
    tag: String,
    terminal: Option<String>,
    phase: Phase,
    owner: Process,
    old_host: Process,
    runner: Option<Process>,
}

impl Marker {
    fn validate(&self, agent: &str, session: &str) -> io::Result<()> {
        let generation = self.generation.len() == 32
            && self.generation.bytes().all(|byte| byte.is_ascii_hexdigit());
        let terminal = self
            .terminal
            .as_ref()
            .is_none_or(|id| id.len() == 32 && id.bytes().all(|byte| byte.is_ascii_hexdigit()));
        let phase = match self.phase {
            Phase::Reserved | Phase::Revoked => self.runner.is_none(),
            Phase::HandedOff => self.runner.is_none() && self.terminal.is_some(),
            Phase::Running => self.runner.is_some() && self.terminal.is_some(),
        };
        if self.version != 1
            || self.agent != agent
            || self.session != session
            || self.session.is_empty()
            || self.session.len() > 1024
            || self.source.is_empty()
            || self.source.len() > 128
            || !self
                .source
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            || !generation
            || !terminal
            || !phase
            || self.tag != format!("adroit.native:{}", self.generation)
            || !Path::new(&self.cwd).is_absolute()
            || self.owner.pid == 0
            || self.owner.identity.is_empty()
            || self.old_host.pid == 0
            || self.old_host.identity.is_empty()
            || self
                .runner
                .as_ref()
                .is_some_and(|runner| runner.pid == 0 || runner.identity.is_empty())
        {
            return Err(io::Error::other(
                "the native conversation reservation does not match",
            ));
        }
        Ok(())
    }

    fn occupied(&self) -> bool {
        match &self.runner {
            Some(runner) => runner.group_alive(),
            None => self.phase != Phase::Revoked && self.owner.alive(),
        }
    }
}

#[derive(Serialize, Deserialize)]
struct Request {
    version: u32,
    agent: String,
    session: String,
    generation: String,
    terminal: CreateTerminalRequest,
}

#[derive(Serialize, Deserialize)]
struct TerminalAssociation {
    agent: String,
    session: String,
    terminal: String,
}

fn association_path(dir: &Path, source: &str) -> PathBuf {
    dir.join(format!("{source}.native-terminal.json"))
}

fn read<T: serde::de::DeserializeOwned>(path: &Path, limit: usize) -> io::Result<T> {
    let mut bytes = Vec::new();
    File::open(path)?
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() > limit {
        return Err(io::Error::other("the private native record is too large"));
    }
    serde_json::from_slice(&bytes)
        .map_err(|_| io::Error::other("the private native record does not read"))
}

fn durable(path: &Path, value: &impl Serialize) -> io::Result<()> {
    write_record(path, value)?;
    File::open(
        path.parent()
            .ok_or_else(|| io::Error::other("the native record has no folder"))?,
    )?
    .sync_all()
}

fn touch_source(dir: &Path, source: &str) -> io::Result<()> {
    let path = dir.join(format!("{source}.json"));
    let saved: serde_json::Value = match read(&path, 16 << 20) {
        Ok(saved) => saved,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    durable(&path, &saved)
}

fn remove(path: &Path) -> io::Result<()> {
    match std::fs::remove_file(path) {
        Ok(()) => File::open(path.parent().unwrap())?.sync_all(),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    }
}

fn revoke(dir: &Path, marker: &Marker) -> io::Result<()> {
    remove(&marker_path(dir, &marker.agent, &marker.session))?;
    remove(&request_path(dir, marker))
}

pub(super) fn before_resume(dir: &Path, agent: &str, session: &str) -> io::Result<()> {
    let path = marker_path(dir, agent, session);
    let mut marker: Marker = match read(&path, 64 << 10) {
        Ok(marker) => marker,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    marker.validate(agent, session)?;
    if marker.occupied() {
        return Err(io::Error::other(
            "the native terminal interface still owns this conversation",
        ));
    }
    if marker.old_host.group_alive() {
        // A commit may have reached the old host just as its controller died.
        // Revocation prevents native execution, but is not proof the old ACP
        // process group has ended. An existing host may still be reused.
        marker.phase = Phase::Revoked;
        marker.runner = None;
        durable(&path, &marker)?;
        remove(&request_path(dir, &marker))?;
        return Ok(());
    }
    revoke(dir, &marker)
}

pub(super) fn before_launch(dir: &Path, agent: &str, session: &str) -> io::Result<()> {
    before_resume(dir, agent, session)?;
    let marker: Marker = match read(&marker_path(dir, agent, session), 64 << 10) {
        Ok(marker) => marker,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(error) => return Err(error),
    };
    if marker.old_host.group_alive() {
        return Err(io::Error::other(
            "the previous ACP writer is still stopping",
        ));
    }
    revoke(dir, &marker)
}

/// Whether a terminal here still owns the conversation `session`.
pub(super) fn owned(dir: &Path, session: &str) -> io::Result<bool> {
    let entries = match std::fs::read_dir(folder(dir)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let path = entry?.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if !name.ends_with(".json") || name.ends_with(".request.json") {
            continue;
        }
        let marker: Marker = match read(&path, 64 << 10) {
            Ok(marker) => marker,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        if marker.session == session && marker.occupied() {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn keeps_source(dir: &Path, source: &str) -> io::Result<bool> {
    let entries = match std::fs::read_dir(folder(dir)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error),
    };
    for entry in entries {
        let path = entry?.path();
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if !name.ends_with(".json") || name.ends_with(".request.json") {
            continue;
        }
        let marker: Marker = match read(&path, 64 << 10) {
            Ok(marker) => marker,
            Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
            Err(error) => return Err(error),
        };
        marker.validate(&marker.agent, &marker.session)?;
        if marker.source == source {
            if path != marker_path(dir, &marker.agent, &marker.session) {
                return Err(io::Error::other(
                    "the native reservation path does not match",
                ));
            }
            let lease = lock_file(dir, &marker.agent, &marker.session)?;
            let _held = match Held::take(lease) {
                Ok(held) => held,
                Err(std::fs::TryLockError::WouldBlock) => return Ok(true),
                Err(error) => return Err(io::Error::other(error.to_string())),
            };
            let current: Marker = match read(&path, 64 << 10) {
                Ok(current) => current,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
                Err(error) => return Err(error),
            };
            current.validate(&marker.agent, &marker.session)?;
            if current.source != source {
                return Err(io::Error::other("the native source changed"));
            }
            if current.occupied() || current.old_host.group_alive() {
                return Ok(true);
            }
            // A native turn changed the conversation outside Adroit's log.
            // Start its ordinary retention period when completion is observed.
            touch_source(dir, source)?;
            revoke(dir, &current)?;
            return Ok(false);
        }
    }
    Ok(false)
}

/// A stopped ACP writer reserved for a native terminal. Dropping an
/// unregistered handoff revokes delayed terminal launches before releasing it.
pub struct NativeHandoff {
    // Drop the conversation lock before releasing the source's wake lock.
    _lease: Held,
    _wake: Held,
    dir: PathBuf,
    marker: Marker,
    registered: bool,
    committing: bool,
}

impl std::fmt::Debug for NativeHandoff {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("NativeHandoff(<private>)")
    }
}

impl NativeHandoff {
    pub fn cwd(&self) -> &str {
        &self.marker.cwd
    }
    pub fn tag(&self) -> &str {
        &self.marker.tag
    }

    /// The owned helper, not a shell string or a provider-specific command.
    pub fn terminal_command(&self, program: &Path) -> Result<Vec<String>, String> {
        let request = request_path(&self.dir, &self.marker);
        Ok(vec![
            program
                .to_str()
                .ok_or("the native runner path is not UTF-8")?
                .into(),
            "native-tui".into(),
            "--request".into(),
            request
                .to_str()
                .ok_or("the private native request path is not UTF-8")?
                .into(),
        ])
    }

    /// Authorizes the runner only after its terminal is durably identified.
    /// The helper waits for this guard's lock to be dropped before executing.
    pub fn registered(&mut self, terminal: &str) -> Result<(), String> {
        if terminal.len() != 32 || !terminal.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("the native terminal id does not read".into());
        }
        self.marker.terminal = Some(terminal.into());
        self.marker.phase = Phase::HandedOff;
        durable(
            &marker_path(&self.dir, &self.marker.agent, &self.marker.session),
            &self.marker,
        )
        .map_err(|error| error.to_string())?;
        durable(
            &association_path(&self.dir, &self.marker.source),
            &TerminalAssociation {
                agent: self.marker.agent.clone(),
                session: self.marker.session.clone(),
                terminal: terminal.into(),
            },
        )
        .map_err(|_| "the native terminal association could not be saved")?;
        self.registered = true;
        Ok(())
    }
}

impl Drop for NativeHandoff {
    fn drop(&mut self) {
        if !self.registered {
            if self.committing && self.marker.old_host.group_alive() {
                self.marker.phase = Phase::Revoked;
                self.marker.terminal = None;
                let _ = durable(
                    &marker_path(&self.dir, &self.marker.agent, &self.marker.session),
                    &self.marker,
                );
                let _ = remove(&request_path(&self.dir, &self.marker));
            } else {
                let _ = revoke(&self.dir, &self.marker);
            }
        }
    }
}

fn validate(terminal: &CreateTerminalRequest, session: &str, cwd: &str) -> io::Result<()> {
    let expected = Path::new(cwd)
        .canonicalize()
        .map_err(|_| io::Error::other("the native working directory is unavailable"))?;
    let valid = !terminal.command.is_empty()
        && !terminal.command.contains('\0')
        && terminal.session_id.0.as_ref() == session
        && terminal.args.iter().all(|arg| !arg.contains('\0'))
        && terminal.env.iter().all(|env| {
            !env.name.is_empty() && !env.name.contains(['\0', '=']) && !env.value.contains('\0')
        })
        && terminal.cwd.as_ref().is_some_and(|path| {
            path.is_absolute() && path.canonicalize().is_ok_and(|path| path == expected)
        });
    if !valid {
        return Err(io::Error::other(
            "the native terminal descriptor does not match its conversation",
        ));
    }
    Ok(())
}

async fn reply(
    reader: &mut BufReader<tokio::net::unix::OwnedReadHalf>,
) -> Result<host::Reply, String> {
    let mut line = Vec::new();
    loop {
        let available = reader
            .fill_buf()
            .await
            .map_err(|_| "the native control connection could not be read")?;
        if available.is_empty() {
            return Err("the host ended without confirming its native handoff".into());
        }
        let end = available.iter().position(|byte| *byte == b'\n');
        let count = end.map_or(available.len(), |end| end + 1);
        if line.len() + count > MAX_REQUEST {
            return Err("the native control reply is too large".into());
        }
        line.extend_from_slice(&available[..count]);
        reader.consume(count);
        if end.is_some() {
            break;
        }
    }
    let body = line
        .strip_prefix(&[host::CONTROL])
        .ok_or("the host sent no private native reply")?;
    serde_json::from_slice(body).map_err(|_| "the private native reply does not read".into())
}

async fn send(
    writer: &mut tokio::net::unix::OwnedWriteHalf,
    request: &host::Request,
) -> Result<(), String> {
    writer
        .write_all(
            &adroit_protocol::session::line(request)
                .map_err(|_| "the native request could not be encoded")?,
        )
        .await
        .map_err(|_| "the native control connection could not be written".to_string())
}

impl Sessions {
    /// The terminal durably associated with this source, even after it ends.
    /// Reading status never revokes a generation or releases its writer.
    pub fn native_terminal(&self, id: &str) -> Result<Option<String>, String> {
        let id = self.resolve(id)?;
        if crate::relay::socket_for(&self.dir, &format!("session/{id}")).is_none() {
            return Err("invalid session id".into());
        }
        let record: Record = read(&self.dir.join(format!("{id}.json")), 16 << 20)
            .map_err(|_| "the native source record does not read")?;
        if record.id != id {
            return Err("the native source record does not match".into());
        }
        let Some(session) = sleeping::native(&self.dir, &id) else {
            return Ok(None);
        };
        let association: TerminalAssociation =
            match read(&association_path(&self.dir, &id), 64 << 10) {
                Ok(association) => association,
                Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(None),
                Err(_) => return Err("the native terminal association does not read".into()),
            };
        if association.agent != record.agent
            || association.session != session
            || association.terminal.len() != 32
            || !association
                .terminal
                .bytes()
                .all(|byte| byte.is_ascii_hexdigit())
        {
            return Err("the native terminal association does not match".into());
        }
        Ok(Some(association.terminal))
    }

    /// Revokes a failed or closed terminal's generation. A live native group
    /// cannot be displaced, even if its supervising runner has already died.
    pub async fn cancel_native(&self, id: &str, terminal: &str) -> Result<(), String> {
        if terminal.len() != 32 || !terminal.bytes().all(|byte| byte.is_ascii_hexdigit()) {
            return Err("the native terminal id does not read".into());
        }
        let id = self.resolve(id)?;
        if crate::relay::socket_for(&self.dir, &format!("session/{id}")).is_none() {
            return Err("invalid session id".into());
        }
        let record: Record = read(&self.dir.join(format!("{id}.json")), 16 << 20)
            .map_err(|_| "the native source record does not read")?;
        if record.id != id {
            return Err("the native source record does not match".into());
        }
        let session =
            sleeping::native(&self.dir, &id).ok_or("the source has no native identity")?;
        let _lease = self
            .resume_lock(&record.agent, &session)
            .map_err(|_| "the native conversation is busy")?;
        if self
            .native_terminal(&id)?
            .is_some_and(|found| found != terminal)
        {
            return Err("this terminal does not own the native association".into());
        }
        let path = marker_path(&self.dir, &record.agent, &session);
        let mut marker: Marker = match read(&path, 64 << 10) {
            Ok(marker) => marker,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                return remove(&association_path(&self.dir, &id))
                    .map_err(|error| error.to_string());
            }
            Err(_) => return Err("the native reservation does not read".into()),
        };
        marker
            .validate(&record.agent, &session)
            .map_err(|error| error.to_string())?;
        if marker.source != id || marker.terminal.as_deref() != Some(terminal) {
            return Err("this terminal does not own the native reservation".into());
        }
        if marker.runner.as_ref().is_some_and(Process::group_alive) {
            return Err("the native terminal still has running processes".into());
        }
        if marker.old_host.group_alive() {
            marker.phase = Phase::Revoked;
            marker.runner = None;
            durable(&path, &marker).map_err(|error| error.to_string())?;
            remove(&request_path(&self.dir, &marker)).map_err(|error| error.to_string())
        } else {
            touch_source(&self.dir, &id).map_err(|error| error.to_string())?;
            revoke(&self.dir, &marker).map_err(|error| error.to_string())?;
            remove(&association_path(&self.dir, &id)).map_err(|error| error.to_string())
        }
    }

    /// Stops an idle ACP writer at a privately acknowledged input boundary,
    /// reserving its conversation until a terminal runner takes over or is revoked.
    pub async fn prepare_native(&self, id: &str) -> Result<NativeHandoff, String> {
        tokio::time::timeout(WAIT, self.prepare_native_inner(id))
            .await
            .map_err(|_| "the native handoff did not finish in time".to_string())?
    }

    async fn prepare_native_inner(&self, id: &str) -> Result<NativeHandoff, String> {
        let id = self.resolve(id)?;
        if crate::relay::socket_for(&self.dir, &format!("session/{id}")).is_none() {
            return Err("invalid session id".into());
        }
        let path = self.dir.join(format!("{id}.json"));
        let mut record: Record =
            read(&path, 16 << 20).map_err(|_| "the session record does not read")?;
        if sleeping::retained(&self.dir, &record).is_some() {
            self.wake(&id).await?;
        }
        let wake = self.wake_lock(&id).await?;
        self.recover_wake(&id).await?;
        record = read(&path, 16 << 20).map_err(|_| "the session record does not read")?;
        if record.id != id {
            return Err("the native source record does not match".into());
        }
        let session =
            sleeping::native(&self.dir, &id).ok_or("the session has no saved native identity")?;
        let lease = self
            .resume_lock(&record.agent, &session)
            .map_err(|error| error.to_string())?;
        before_resume(&self.dir, &record.agent, &session).map_err(|error| error.to_string())?;
        let pid = record
            .pid
            .ok_or("the session has no owned host process group")?;
        let identity = record
            .pid_identity
            .as_ref()
            .ok_or("the session has no host process identity")?;
        if crate::process::identity(pid).as_ref().ok() != Some(identity) {
            return Err("the original session host is no longer running".into());
        }
        let connection = UnixStream::connect(self.socket(&id))
            .await
            .map_err(|_| "the session is not running")?;
        let (reader, mut writer) = connection.into_split();
        let mut reader = BufReader::new(reader);
        send(&mut writer, &host::Request::NativeTui).await?;
        let (epoch, terminal) = match reply(&mut reader).await? {
            host::Reply::NativeTuiReady { epoch, terminal } => (epoch, terminal),
            host::Reply::NativeTuiRefused { reason } => return Err(reason),
            _ => return Err("the host did not prepare a native continuation".into()),
        };
        let terminal: CreateTerminalRequest = serde_json::from_value(terminal.0)
            .map_err(|_| "the native terminal descriptor does not read")?;
        validate(&terminal, &session, &record.cwd).map_err(|error| error.to_string())?;
        let generation = uuid::Uuid::now_v7().simple().to_string();
        let marker = Marker {
            version: 1,
            agent: record.agent.clone(),
            session: session.clone(),
            source: id.clone(),
            cwd: terminal
                .cwd
                .as_ref()
                .and_then(|path| path.to_str())
                .ok_or("the native working directory is not UTF-8")?
                .into(),
            tag: format!("adroit.native:{generation}"),
            generation,
            terminal: None,
            phase: Phase::Reserved,
            owner: Process::current().map_err(|error| error.to_string())?,
            old_host: Process {
                pid,
                identity: identity.clone(),
            },
            runner: None,
        };
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(folder(&self.dir))
            .map_err(|error| error.to_string())?;
        let mut handoff = NativeHandoff {
            _lease: lease,
            _wake: wake,
            dir: self
                .dir
                .canonicalize()
                .map_err(|_| "the private session folder is unavailable")?,
            marker,
            registered: false,
            committing: false,
        };
        let request = Request {
            version: 1,
            agent: record.agent.clone(),
            session,
            generation: handoff.marker.generation.clone(),
            terminal,
        };
        if serde_json::to_vec(&request)
            .map_err(|_| "the private native request could not be encoded")?
            .len()
            > MAX_REQUEST
        {
            return Err("the private native request is too large".into());
        }
        durable(&request_path(&self.dir, &handoff.marker), &request)
            .map_err(|error| error.to_string())?;
        durable(
            &marker_path(&self.dir, &record.agent, &handoff.marker.session),
            &handoff.marker,
        )
        .map_err(|error| error.to_string())?;
        handoff.committing = true;
        send(&mut writer, &host::Request::CommitNativeTui { epoch }).await?;
        match reply(&mut reader).await? {
            host::Reply::NativeTuiCommitted { epoch: committed } if committed == epoch => {}
            host::Reply::NativeTuiRefused { reason } => return Err(reason),
            _ => return Err("the host did not commit its native handoff".into()),
        }
        while group_runs(pid) {
            if crate::process::identity(pid).is_ok_and(|current| current != *identity) {
                break;
            }
            end_group(pid);
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        record.stopped = true;
        record.released = true;
        record.mcp_secret = None;
        durable(&path, &record).map_err(|error| error.to_string())?;
        for suffix in ["sleeping.json", "checkpoint.json", "waking.json"] {
            sleeping::remove(&self.dir, &id, suffix).map_err(|error| error.to_string())?;
        }
        Ok(handoff)
    }
}

/// Runs only in the dedicated terminal helper, before starting a runtime.
/// A native child inherits the terminal, but never a shell-joined command.
pub fn run_native_tui(path: &Path) -> Result<(), String> {
    let request: Request =
        read(path, MAX_REQUEST).map_err(|_| "the private native request does not read")?;
    let dir = path
        .parent()
        .and_then(Path::parent)
        .ok_or("the native request has no session folder")?;
    let lease =
        lock_file(dir, &request.agent, &request.session).map_err(|error| error.to_string())?;
    lease.lock().map_err(|error| error.to_string())?;
    let marker_file = marker_path(dir, &request.agent, &request.session);
    let mut marker: Marker =
        read(&marker_file, 64 << 10).map_err(|_| "this native launch was revoked")?;
    marker
        .validate(&request.agent, &request.session)
        .map_err(|_| "the native reservation does not read")?;
    if request.version != 1
        || marker.version != 1
        || marker.agent != request.agent
        || marker.session != request.session
        || marker.generation != request.generation
        || marker.phase != Phase::HandedOff
        || request_path(dir, &marker) != path
    {
        return Err("this native launch is no longer authorized".into());
    }
    validate(&request.terminal, &request.session, &marker.cwd)
        .map_err(|error| error.to_string())?;
    if marker.old_host.group_alive() {
        return Err("the previous ACP writer has not ended".into());
    }
    let process = Process::current().map_err(|error| error.to_string())?;
    if unsafe { libc::getpgrp() } != process.pid as libc::pid_t
        || unsafe { libc::isatty(libc::STDIN_FILENO) } != 1
    {
        return Err("the native runner must own its terminal process group".into());
    }
    marker.runner = Some(process);
    marker.phase = Phase::Running;
    durable(&marker_file, &marker).map_err(|error| error.to_string())?;
    remove(path).map_err(|error| error.to_string())?;
    let mut command = std::process::Command::new(&request.terminal.command);
    command
        .args(&request.terminal.args)
        .current_dir(request.terminal.cwd.as_ref().unwrap());
    for env in &request.terminal.env {
        command.env(&env.name, &env.value);
    }
    // The terminal sends Ctrl+C to the entire group. The wrapper must stay
    // alive while the native interface handles it; the child starts with the
    // ordinary dispositions so the wrapper's choice never disables its keys.
    unsafe {
        libc::signal(libc::SIGINT, libc::SIG_IGN);
        libc::signal(libc::SIGQUIT, libc::SIG_IGN);
        command.pre_exec(|| {
            libc::signal(libc::SIGINT, libc::SIG_DFL);
            libc::signal(libc::SIGQUIT, libc::SIG_DFL);
            Ok(())
        });
    }
    let status = command
        .status()
        .map_err(|error| format!("the native interface could not start: {error}"))?;
    drop(lease);
    if status.success() {
        Ok(())
    } else {
        Err(format!("the native interface ended with {status}"))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn abandoned_marker() -> Marker {
        Marker {
            version: 1,
            agent: "test".into(),
            session: "native".into(),
            source: "source".into(),
            cwd: std::env::temp_dir().to_str().unwrap().into(),
            generation: "0123456789abcdef0123456789abcdef".into(),
            tag: "adroit.native:0123456789abcdef0123456789abcdef".into(),
            terminal: None,
            phase: Phase::Reserved,
            owner: Process {
                pid: 1,
                identity: "departed owner".into(),
            },
            old_host: Process {
                pid: 1,
                identity: "departed host".into(),
            },
            runner: None,
        }
    }

    #[test]
    fn malformed_generations_are_refused_without_revoking_any_private_record() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(folder(dir.path())).unwrap();
        let mut marker = abandoned_marker();
        marker.generation = "../not-a-generation".into();
        let path = marker_path(dir.path(), &marker.agent, &marker.session);
        durable(&path, &marker).unwrap();
        assert!(before_resume(dir.path(), "test", "native").is_err());
        assert!(path.exists());
    }

    #[test]
    fn an_abandoned_generation_is_revoked_before_acp_can_resume() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(folder(dir.path())).unwrap();
        let marker = abandoned_marker();
        let path = marker_path(dir.path(), &marker.agent, &marker.session);
        let request = request_path(dir.path(), &marker);
        durable(&path, &marker).unwrap();
        std::fs::write(&request, "private request").unwrap();
        before_resume(dir.path(), "test", "native").unwrap();
        assert!(!path.exists());
        assert!(!request.exists());
    }

    #[test]
    fn a_crashed_preparation_keeps_the_previous_group_reserved_until_it_has_ended() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(folder(dir.path())).unwrap();
        let marker = abandoned_marker();
        let mut saved = serde_json::to_value(&marker).unwrap();
        saved["old_host"] = serde_json::to_value(Process::current().unwrap()).unwrap();
        let path = marker_path(dir.path(), "test", "native");
        durable(&path, &saved).unwrap();
        before_resume(dir.path(), "test", "native").unwrap();
        assert!(
            path.exists(),
            "a possible old ACP writer must remain reserved after its coordinator dies"
        );
        assert!(before_launch(dir.path(), "test", "native").is_err());
        let mut revoked: Marker = read(&path, 64 << 10).unwrap();
        revoked.old_host.identity = "a different process generation".into();
        durable(&path, &revoked).unwrap();
        before_launch(dir.path(), "test", "native").unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn an_unresolvable_working_directory_is_not_treated_as_a_matching_one() {
        let dir = tempfile::tempdir().unwrap();
        let missing = dir.path().join("missing");
        let terminal = CreateTerminalRequest::new("native", "agent").cwd(missing.clone());
        assert!(validate(&terminal, "native", missing.to_str().unwrap()).is_err());
    }
}

#[cfg(test)]
mod process_tests {
    use super::*;
    use std::io::BufRead;

    struct OwnedGroup {
        child: std::process::Child,
        group: Option<u32>,
    }
    impl OwnedGroup {
        fn stop(&mut self) {
            if let Some(group) = self.group.take() {
                end_group(group);
            }
            let _ = self.child.wait();
        }
    }
    impl Drop for OwnedGroup {
        fn drop(&mut self) {
            self.stop();
        }
    }

    #[test]
    fn a_native_child_outliving_its_runner_still_excludes_an_acp_writer() {
        let child = std::process::Command::new("perl")
            .args(["-e", "$|=1; my $child=fork(); die $! unless defined $child; if (!$child) { sleep 30; exit 0; } print qq($child\\n); sleep 30;"])
            .process_group(0).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null())
            .spawn().unwrap();
        let pid = child.id();
        let mut owned = OwnedGroup {
            child,
            group: Some(pid),
        };
        let identity = crate::process::identity(pid).unwrap();
        let mut line = String::new();
        std::io::BufReader::new(owned.child.stdout.take().unwrap())
            .read_line(&mut line)
            .unwrap();
        assert!(line.trim().parse::<u32>().unwrap() > 0);
        owned.child.kill().unwrap();
        owned.child.wait().unwrap();
        assert!(
            group_runs(pid),
            "the runner died but its native child still owns the group"
        );
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(folder(dir.path())).unwrap();
        let marker = Marker {
            version: 1,
            agent: "test".into(),
            session: "native".into(),
            source: "source".into(),
            cwd: std::env::temp_dir().to_str().unwrap().into(),
            generation: "0123456789abcdef0123456789abcdef".into(),
            tag: "adroit.native:0123456789abcdef0123456789abcdef".into(),
            terminal: Some("00000000000000000000000000000000".into()),
            phase: Phase::Running,
            owner: Process {
                pid: 1,
                identity: "departed owner".into(),
            },
            old_host: Process {
                pid: 1,
                identity: "departed ACP host".into(),
            },
            runner: Some(Process { pid, identity }),
        };
        let path = marker_path(dir.path(), "test", "native");
        durable(&path, &marker).unwrap();
        assert!(before_resume(dir.path(), "test", "native").is_err());
        assert!(path.exists());
        owned.stop();
        for _ in 0..100 {
            if !group_runs(pid) {
                break;
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(!group_runs(pid));
        before_resume(dir.path(), "test", "native").unwrap();
        assert!(!path.exists());
    }
}
