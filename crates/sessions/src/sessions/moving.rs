//! A workspace moved to another environment of the machine takes its
//! sessions along: each one's files, its conversation's code and its task
//! timeline go to the other environment's folder. A host is started with
//! its environment's variables and tools, so one that runs is put to sleep
//! first and woken there.
//!
//! A journal beside the sessions moved out of says where each goes and
//! under which code. A move cut short is finished from it, so no session is
//! left part in each folder.

use super::*;

use adroit_protocol::environments::MovedSession;
use adroit_protocol::session::host;

use crate::codes::Carried;

/// How long a host has to settle asleep once asked: its fences, its
/// agent's checkpoint and its relays' parking each take their time.
const SLEEP: Duration = Duration::from_secs(45);

/// The folder of the journals of the sessions moving out.
const JOURNALS: &str = ".moving";

#[derive(Serialize, Deserialize)]
struct Journal {
    version: u32,
    id: String,
    /// The workspace that moved, to take out of the tree it left.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    workspace: Option<String>,
    /// The sessions folder it goes to.
    to: PathBuf,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    carried: Option<Carried>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    from_correspondence: Option<PathBuf>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    to_correspondence: Option<PathBuf>,
    /// Why what waits for it where it was is not delivered.
    reason: String,
}

/// Whether the session `id` of `dir` is moving to another folder.
pub(super) fn journaled(dir: &Path, id: &str) -> bool {
    begun(dir).is_ok_and(|moves| {
        moves
            .iter()
            .any(|(_, journals)| journals.iter().any(|one| one.id == id))
    })
}

/// Begins moving every session of `journals` out of `dir` at once, in one
/// file: a move cut short is then finished for all of them or for none.
fn begin(dir: &Path, journals: &[Journal]) -> io::Result<PathBuf> {
    let Some(first) = journals.first() else {
        return Err(io::Error::other("there is nothing to move"));
    };
    let journals_dir = dir.join(JOURNALS);
    std::fs::create_dir_all(&journals_dir)?;
    let path = journals_dir.join(format!("{}.json", first.id));
    write_record(&path, &journals)?;
    File::open(&journals_dir)?.sync_all()?;
    Ok(path)
}

/// The moves out of `dir` begun and not yet finished, each with its file.
fn begun(dir: &Path) -> io::Result<Vec<(PathBuf, Vec<Journal>)>> {
    let entries = match std::fs::read_dir(dir.join(JOURNALS)) {
        Ok(entries) => entries,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error),
    };
    let mut moves = Vec::new();
    for entry in entries {
        let path = entry?.path();
        if path.extension().and_then(|ext| ext.to_str()) != Some("json") {
            continue;
        }
        let journals: Vec<Journal> = serde_json::from_slice(&std::fs::read(&path)?)?;
        if journals
            .iter()
            .any(|one| one.version != 1 || !plain(&one.id))
        {
            return Err(io::Error::other(format!(
                "{} is not a journal of this version",
                path.display()
            )));
        }
        moves.push((path, journals));
    }
    Ok(moves)
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Standing {
    Ended,
    Asleep,
    Running,
}

struct Leaving {
    record: Record,
    standing: Standing,
    code: Option<String>,
}

impl Sessions {
    /// Moves the workspace at `workspace` to the tree of `to`, the sessions
    /// of the environment called `to_name`, with every session working in
    /// it and those its conversations went on from. Nothing moves when one
    /// cannot: the refusal says which and why, in words for the user.
    pub async fn move_workspace(
        &self,
        to: &Sessions,
        workspace: impl AsRef<str>,
        to_name: impl AsRef<str>,
    ) -> Result<Vec<MovedSession>, String> {
        let (workspace, to_name) = (workspace.as_ref(), to_name.as_ref());
        if !Path::new(workspace).is_absolute() {
            return Err(format!("{workspace} is not an absolute path"));
        }
        let workspace = normalize(Path::new(workspace)).display().to_string();
        if self.dir == to.dir {
            return Err("the workspace is in that environment already".into());
        }
        self.finish_moves()
            .map_err(|error| format!("an earlier move could not be finished: {error}"))?;
        let ids = self.inside(&workspace).await?;
        let mut locks = Vec::new();
        for id in &ids {
            locks.push(self.wake_lock(id).await?);
            self.recover_wake(id).await?;
        }
        let leaving = self.leaving(&workspace, &ids, to, to_name).await?;
        let stores = match (&self.correspondence, &to.correspondence) {
            (Some(from), Some(to)) => Some((
                adroit_delegation::Store::open(from).map_err(|error| error.to_string())?,
                adroit_delegation::Store::open(to).map_err(|error| error.to_string())?,
            )),
            _ => None,
        };
        if let Some((from, _)) = &stores {
            for one in &leaving {
                let Some(code) = &one.code else { continue };
                if from
                    .delivering_to(code)
                    .map_err(|error| error.to_string())?
                {
                    return Err(format!(
                        "a message to {} is being handed over; try again in a moment",
                        self.named(&one.record, one.code.as_deref())
                    ));
                }
            }
        }
        let shown = crate::folders::list(&to.dir)
            .unwrap_or_default()
            .iter()
            .any(|folder| folder.workspace == workspace && !folder.hidden);
        to.add_folder(&workspace)?;
        let refused = |reason: String| {
            if !shown {
                // Only the tree is changed back; the refusal is what counts.
                let _ = crate::folders::hide(&to.dir, &workspace, now());
            }
            reason
        };
        for one in &leaving {
            match one.standing {
                Standing::Running => self.put_to_sleep(&one.record).await.map_err(|reason| {
                    refused(format!(
                        "{} could not be moved: {reason}",
                        self.named(&one.record, one.code.as_deref())
                    ))
                })?,
                Standing::Asleep => sleeping::wait_ended(&self.dir, &one.record)
                    .await
                    .map_err(refused)?,
                Standing::Ended => {}
            }
        }
        // Starts are held off only from here, not while the others sleep, so
        // one started meanwhile is told of here, before anything moves.
        locks.push(self.moves_lock(true).await.map_err(refused)?);
        if self.inside(&workspace).await.map_err(refused)? != ids {
            return Err(refused(
                "a session started there while it moved; move it again".into(),
            ));
        }

        let mut carried: BTreeMap<String, Carried> = BTreeMap::new();
        for code in leaving.iter().filter_map(|one| one.code.as_ref()) {
            if carried.contains_key(code) {
                continue;
            }
            let latest = leaving
                .iter()
                .filter(|one| one.code.as_ref() == Some(code))
                .map(|one| one.record.id.as_str())
                .max()
                .unwrap_or_default();
            let reserved = crate::codes::reserve(
                &self.dir,
                &to.dir,
                code,
                |code| stores.as_ref().map_or(Ok(false), |(_, to)| to.knows(code)),
                latest,
            )
            .map_err(|error| refused(format!("the codes could not be kept: {error}")))?;
            carried.insert(code.clone(), reserved);
        }
        let reason = format!("the conversation moved to the environment {to_name}");
        let journals: Vec<Journal> = leaving
            .iter()
            .map(|one| Journal {
                version: 1,
                workspace: Some(workspace.clone()),
                id: one.record.id.clone(),
                to: to.dir.clone(),
                carried: one
                    .code
                    .as_ref()
                    .and_then(|code| carried.get(code))
                    .cloned(),
                from_correspondence: stores.as_ref().and(self.correspondence.clone()),
                to_correspondence: stores.as_ref().and(to.correspondence.clone()),
                reason: reason.clone(),
            })
            .collect();
        // A workspace with no session moves as a folder, with nothing to journal.
        if !journals.is_empty() {
            let begun = begin(&self.dir, &journals)
                .map_err(|error| refused(format!("the move could not be begun: {error}")))?;
            // From here on the move is finished, now or when the server opens
            // this environment again.
            let unfinished = |error: io::Error| {
                format!("the move was begun and is finished when the server starts again: {error}")
            };
            for journal in &journals {
                carry(&self.dir, journal).map_err(unfinished)?;
            }
            leave_tree(&self.dir, &journals);
            finished(&begun).map_err(unfinished)?;
        } else {
            let _ = crate::folders::hide(&self.dir, &workspace, now());
        }
        drop(locks);
        for one in leaving
            .iter()
            .filter(|one| one.standing == Standing::Running)
        {
            // One that does not wake stays asleep there, to wake when opened.
            let _ = to.wake(&one.record.id).await;
        }
        Ok(journals
            .into_iter()
            .map(|journal| MovedSession {
                id: journal.id,
                code: journal.carried.as_ref().map(|carried| carried.to.clone()),
                was: journal
                    .carried
                    .filter(|carried| carried.to != carried.code)
                    .map(|carried| carried.code),
            })
            .collect())
    }

    /// Finishes every move out of this folder that was cut short, and names
    /// the sessions it finished moving.
    pub fn finish_moves(&self) -> io::Result<Vec<String>> {
        let mut moved = Vec::new();
        for (path, journals) in begun(&self.dir)? {
            for journal in &journals {
                carry(&self.dir, journal)?;
                moved.push(journal.id.clone());
            }
            leave_tree(&self.dir, &journals);
            finished(&path)?;
        }
        moved.sort();
        Ok(moved)
    }

    /// The sessions working in `workspace`, and those their conversations
    /// went on from wherever they worked, in the order they started.
    async fn inside(&self, workspace: &str) -> Result<Vec<String>, String> {
        let statuses = self.statuses().await.map_err(|error| error.to_string())?;
        let codes = crate::codes::by_session(&self.dir).map_err(|error| error.to_string())?;
        let shared: BTreeSet<&String> = statuses
            .iter()
            .filter(|(record, _)| in_workspace(record, workspace))
            .filter_map(|(record, _)| codes.get(&record.id))
            .collect();
        // The statuses come as their hosts answer, so they are put in the
        // order the sessions started for two readings to compare.
        let mut inside: Vec<(u64, String)> = statuses
            .iter()
            .filter(|(record, _)| {
                in_workspace(record, workspace)
                    || codes
                        .get(&record.id)
                        .is_some_and(|code| shared.contains(code))
            })
            .map(|(record, _)| (record.started, record.id.clone()))
            .collect();
        inside.sort();
        Ok(inside.into_iter().map(|(_, id)| id).collect())
    }

    /// How each session of `ids` stands, once nothing can wake it, or why
    /// one cannot go to `to`.
    async fn leaving(
        &self,
        workspace: &str,
        ids: &[String],
        to: &Sessions,
        to_name: &str,
    ) -> Result<Vec<Leaving>, String> {
        if self.inside(workspace).await? != ids {
            return Err("the sessions in the workspace changed as it was moved; try again".into());
        }
        let codes = crate::codes::by_session(&self.dir).map_err(|error| error.to_string())?;
        let configured = to.configured()?;
        let mut leaving = Vec::new();
        for (record, status) in self.statuses().await.map_err(|error| error.to_string())? {
            if !ids.contains(&record.id) {
                continue;
            }
            let code = codes.get(&record.id).cloned();
            let name = self.named(&record, code.as_deref());
            let native_elsewhere = native::keeps_source(&self.dir, &record.id)
                .map_err(|error| error.to_string())?
                || sleeping::native(&self.dir, &record.id)
                    .map(|session| native::owned(&self.dir, &session))
                    .transpose()
                    .map_err(|error| error.to_string())?
                    .unwrap_or(false);
            if native_elsewhere {
                return Err(format!(
                    "{name} goes on in its agent's own interface; bring it back to Adroit first"
                ));
            }
            let standing = if record.stopped || record.released {
                Standing::Ended
            } else if sleeping::retained(&self.dir, &record).is_some() {
                Standing::Asleep
            } else if status.is_some() {
                if record.pid.is_none() {
                    return Err(format!(
                        "{name} was started by an earlier version and cannot sleep; stop it first"
                    ));
                }
                Standing::Running
            } else if host_may_run(&record) {
                return Err(format!("{name} is still starting; try again once it runs"));
            } else {
                Standing::Ended
            };
            let Some(profile) = configured.agents.get(&record.agent) else {
                return Err(format!(
                    "the environment {to_name} has no profile {} for {name}; set one up there first",
                    record.agent
                ));
            };
            // One that goes on there wakes as it was launched, which the
            // profile there must be for its conversation to be the same.
            if standing != Standing::Ended
                && record.launch.as_ref().is_some_and(|saved| saved != profile)
            {
                return Err(format!(
                    "the profile {} is set up otherwise in the environment {to_name}, so {name} cannot go on there",
                    record.agent
                ));
            }
            leaving.push(Leaving {
                record,
                standing,
                code,
            });
        }
        // Carried in the order they started, a conversation's code names its
        // latest session where it goes, as it did where it was.
        leaving.sort_by_key(|one| ids.iter().position(|id| *id == one.record.id));
        Ok(leaving)
    }

    /// The lock that keeps sessions from starting in this folder while a move
    /// out of it settles which sessions go, or a worktree is deleted: a start
    /// shares it until its session is recorded, those hold it `alone`.
    pub(super) async fn moves_lock(&self, alone: bool) -> Result<Held, String> {
        use std::os::unix::fs::OpenOptionsExt;
        let file = std::fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .mode(0o600)
            .open(self.dir.join(".moving.lock"))
            .map_err(|error| error.to_string())?;
        let deadline = tokio::time::Instant::now() + SLEEP + SLEEP;
        loop {
            let taken = if alone {
                file.try_lock()
            } else {
                file.try_lock_shared()
            };
            match taken {
                Ok(()) => return Ok(Held::locked(file)),
                Err(std::fs::TryLockError::WouldBlock) => {}
                Err(error) => return Err(error.to_string()),
            }
            if tokio::time::Instant::now() >= deadline {
                return Err(if alone {
                    "sessions kept starting there; try again in a moment".into()
                } else {
                    "the workspaces were moving for too long; try again".into()
                });
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// Asks the host of `record` to sleep now, and answers once it has ended
    /// asleep; or why it would not, in words for the user.
    pub(super) async fn put_to_sleep(&self, record: &Record) -> Result<(), String> {
        tokio::time::timeout(SLEEP, ask_to_sleep(&self.socket(&record.id), false))
            .await
            .map_err(|_| "it did not go to sleep in time".to_string())??;
        let path = self.dir.join(format!("{}.json", record.id));
        let deadline = tokio::time::Instant::now() + RELEASE;
        loop {
            let current: Record = std::fs::read(&path)
                .ok()
                .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                .ok_or("its record could not be read")?;
            if sleeping::kept(&self.dir, &current).is_some() {
                return sleeping::wait_ended(&self.dir, &current).await;
            }
            if tokio::time::Instant::now() >= deadline {
                return Err("it said it slept but kept no place to wake from".into());
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    }

    /// The session as the user knows it: by its name, or else its code.
    fn named(&self, record: &Record, code: Option<&str>) -> String {
        match (crate::labels::title(&self.dir, &record.id), code) {
            (Some(title), _) => format!("the session \u{201c}{title}\u{201d}"),
            (None, Some(code)) => format!("the session {code}"),
            (None, None) => format!("the session {}", record.id),
        }
    }
}

/// Takes the workspaces of `journals` out of the tree of `dir`. Only the
/// tree's offer is lost when it fails, which must not fail the move.
fn leave_tree(dir: &Path, journals: &[Journal]) {
    let workspaces: BTreeSet<&String> = journals
        .iter()
        .filter_map(|one| one.workspace.as_ref())
        .collect();
    for workspace in workspaces {
        let _ = crate::folders::hide(dir, workspace, now());
    }
}

fn in_workspace(record: &Record, workspace: &str) -> bool {
    normalize(&crate::workspace::place(Path::new(&record.cwd)).workspace)
        .display()
        .to_string()
        == workspace
}

pub(super) fn plain(id: &str) -> bool {
    !id.is_empty() && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
}

/// Asks the host listening on `socket` to sleep, and answers once it says
/// it has, or with `after_turn`, that it will.
pub(super) async fn ask_to_sleep(socket: &Path, after_turn: bool) -> Result<(), String> {
    ask_host(socket, &host::Request::Sleep { after_turn })
        .await
        .map(|_| ())
}

/// Tells the host listening on `socket` that its agent needs the user once
/// its turn is over, or no longer does when not `needed`.
pub(super) async fn await_user(socket: &Path, needed: bool) -> Result<(), String> {
    let request = host::Request::AwaitUser { withdrawn: !needed };
    match (ask_host(socket, &request).await?, needed) {
        (host::Reply::AwaitsUser, true) | (host::Reply::AwaitWithdrawn, false) => Ok(()),
        _ => Err("its host is of an older version, which cannot take that back".into()),
    }
}

/// Has the host listening on `socket` show a script's progress.
pub(super) async fn show_progress(
    socket: &Path,
    request: &host::Request,
) -> Result<host::Shown, String> {
    match ask_host(socket, request).await? {
        host::Reply::Progress(shown) => Ok(shown),
        _ => Err("its host answered something other than the progress row".into()),
    }
}

/// Has the host listening on `socket` ask the user to allow something, for as
/// long as they take; none when the question was withdrawn.
pub(super) async fn ask_user(
    socket: &Path,
    title: String,
    description: String,
) -> Result<Option<bool>, String> {
    match ask_host(socket, &host::Request::Ask { title, description }).await? {
        host::Reply::Allowed { allowed } => Ok(Some(allowed)),
        host::Reply::AskRefused { .. } => Ok(None),
        _ => Err("its host answered something other than what the user chose".into()),
    }
}

/// What the host listening on `socket` answers `request`, or why it refuses.
async fn ask_host(socket: &Path, request: &host::Request) -> Result<host::Reply, String> {
    let stream = UnixStream::connect(socket)
        .await
        .map_err(|_| "it is no longer running".to_string())?;
    let (read, mut write) = stream.into_split();
    let request = adroit_protocol::session::line(request).map_err(|error| error.to_string())?;
    write
        .write_all(&request)
        .await
        .map_err(|error| error.to_string())?;
    let mut lines = BufReader::new(read).lines();
    while let Some(line) = lines.next_line().await.map_err(|error| error.to_string())? {
        let Some(control) = line.strip_prefix(char::from(host::CONTROL)) else {
            continue;
        };
        match serde_json::from_str(control) {
            Ok(
                reply @ (host::Reply::Slept
                | host::Reply::SleepPlanned
                | host::Reply::AwaitsUser
                | host::Reply::AwaitWithdrawn
                | host::Reply::Progress(_)
                | host::Reply::Allowed { .. }
                | host::Reply::AskRefused { .. }),
            ) => return Ok(reply),
            Ok(
                host::Reply::SleepRefused { reason }
                | host::Reply::AwaitUserRefused { reason }
                | host::Reply::ProgressRefused { reason },
            ) => return Err(reason),
            _ => {}
        }
    }
    Err("its host ended without an answer".into())
}

/// Moves the session of `journal` out of the folder `from`. Each step is
/// done again harmlessly once done, so a move cut short anywhere is
/// finished by carrying it again. Its record goes last: until it does, the
/// session is where it was.
fn carry(from: &Path, journal: &Journal) -> io::Result<()> {
    let (id, to) = (journal.id.as_str(), journal.to.as_path());
    let file = |dir: &Path, ext: &str| dir.join(format!("{id}.{ext}"));
    if !to.is_dir() {
        return Err(io::Error::other(format!(
            "{} to move the session {id} to is gone",
            to.display()
        )));
    }
    if let Some(carried) = &journal.carried {
        crate::codes::take_in(to, id, carried)?;
        if let (Some(from), Some(to)) = (&journal.from_correspondence, &journal.to_correspondence) {
            adroit_delegation::Store::open(from)?.move_timeline(
                &adroit_delegation::Store::open(to)?,
                &carried.code,
                &carried.to,
                !carried.behind,
            )?;
        }
    }
    for ext in FILES
        .iter()
        .copied()
        .filter(|ext| !matches!(*ext, "json" | "sock"))
        .chain([BLOBS])
    {
        rename_if_there(&file(from, ext), &file(to, ext))?;
    }
    match std::fs::remove_file(file(from, "sock")) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    File::open(to)?.sync_all()?;
    rename_if_there(&file(from, "json"), &file(to, "json"))?;
    File::open(to)?.sync_all()?;
    if let Some(carried) = &journal.carried {
        crate::codes::let_go(from, id, carried)?;
        if let Some(from) = &journal.from_correspondence {
            adroit_delegation::Store::open(from)?.settle_departed(
                &carried.code,
                now(),
                &journal.reason,
            )?;
        }
    }
    Ok(())
}

/// Ends the move of the journal `path`, every session of it carried.
fn finished(path: &Path) -> io::Result<()> {
    match std::fs::remove_file(path) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => Err(error),
        _ => Ok(()),
    }
}

fn rename_if_there(from: &Path, to: &Path) -> io::Result<()> {
    match std::fs::rename(from, to) {
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
        moved => moved,
    }
}

#[cfg(test)]
mod tests {
    use super::super::tests::{Around, fake_host, parked, sessions, workspace};
    use super::*;

    fn around(
        dir: &tempfile::TempDir,
        account: &str,
    ) -> Option<Arc<dyn crate::surroundings::Surroundings>> {
        Some(Arc::new(Around {
            claims: dir.path().into(),
            others: Vec::new(),
            variables: vec![("ACCOUNT".into(), account.into())],
        }))
    }

    /// The files in `dir` that are a session's own, by their names.
    fn files_of(dir: &Path, id: &str) -> Vec<String> {
        let mut names: Vec<String> = std::fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            // What the stand-in host leaves beside its socket is no session's.
            .filter(|name| name.starts_with(id) && !name.contains(".sock."))
            .collect();
        names.sort();
        names
    }

    fn shown(dir: &Path, workspace: &str) -> bool {
        crate::folders::list(dir)
            .unwrap()
            .iter()
            .any(|folder| folder.workspace == workspace && !folder.hidden)
    }

    #[tokio::test]
    async fn a_sleeping_session_moves_with_all_its_files_and_its_code() {
        let (home, dir) = sessions(fake_host());
        let (work, _work) = sessions(fake_host());
        let cwd = workspace(&dir);
        let started = home.start(&cwd, "claude", None).await.unwrap();
        parked(&home, &started).await;
        home.rename(&started.id, "Planning", false).await.unwrap();
        std::fs::create_dir(home.dir.join(format!("{}.blobs", started.id))).unwrap();
        std::fs::write(home.dir.join(format!("{}.blobs/image", started.id)), "png").unwrap();
        let before = files_of(&home.dir, &started.id);

        let moved = home.move_workspace(&work, &cwd, "Work").await.unwrap();

        assert_eq!(
            moved,
            vec![MovedSession {
                id: started.id.clone(),
                code: started.code.clone(),
                was: None
            }]
        );
        assert!(home.list().await.unwrap().is_empty());
        assert!(files_of(&home.dir, &started.id).is_empty());
        assert_eq!(
            files_of(&work.dir, &started.id),
            before
                .into_iter()
                .filter(|name| !name.ends_with(".sock"))
                .collect::<Vec<_>>()
        );
        let there = work.list().await.unwrap();
        assert_eq!(there.len(), 1);
        assert_eq!(there[0].id, started.id);
        assert_eq!(there[0].code, started.code);
        assert_eq!(there[0].title.as_deref(), Some("Planning"));
        assert_eq!(there[0].state, Some(SessionState::Sleeping));
        assert!(shown(&work.dir, &cwd));
        assert!(!shown(&home.dir, &cwd));
    }

    #[tokio::test]
    async fn a_running_session_is_put_to_sleep_moved_and_woken_with_the_variables_of_where_it_went()
    {
        let (mut home, dir) = sessions(fake_host());
        let (mut work, work_dir) = sessions(fake_host());
        home.surroundings = around(&dir, "home");
        work.surroundings = around(&work_dir, "work");
        let cwd = workspace(&dir);
        let started = home.start(&cwd, "claude", None).await.unwrap();
        let told = |sessions: &Sessions| {
            std::fs::read_to_string(sessions.dir.join(format!("{}.sock.account", started.id)))
                .unwrap()
        };
        assert_eq!(told(&home), "home");

        home.move_workspace(&work, &cwd, "Work").await.unwrap();

        assert!(home.list().await.unwrap().is_empty());
        let there = work.list().await.unwrap();
        assert_eq!(there.len(), 1);
        assert_eq!(there[0].id, started.id);
        assert!(there[0].running, "{:?}", there[0].state);
        assert_eq!(told(&work), "work");
    }

    #[tokio::test]
    async fn a_code_given_where_it_goes_is_replaced_and_kept_from_being_given_again_where_it_was() {
        let (home, dir) = sessions(fake_host());
        let (work, _work) = sessions(fake_host());
        let cwd = workspace(&dir);
        let started = home.start(&cwd, "claude", None).await.unwrap();
        let code = started.code.clone().unwrap();
        let other = Carried {
            code: code.clone(),
            to: code.clone(),
            keys: Vec::new(),
            behind: false,
        };
        crate::codes::take_in(&work.dir, "other", &other).unwrap();

        let moved = home.move_workspace(&work, &cwd, "Work").await.unwrap();

        assert_eq!(moved[0].was.as_deref(), Some(code.as_str()));
        assert!(moved[0].code.as_ref().is_some_and(|given| *given != code));
        assert_eq!(work.list().await.unwrap()[0].code, moved[0].code);
        assert_eq!(
            crate::codes::resolve(&work.dir, &code).unwrap().as_deref(),
            Some("other")
        );
        let kept: serde_json::Value =
            serde_json::from_slice(&std::fs::read(home.dir.join(".codes.json")).unwrap()).unwrap();
        assert_eq!(kept["codes"][&code], serde_json::json!([]));
    }

    #[tokio::test]
    async fn a_session_that_will_not_sleep_leaves_every_session_where_it_was() {
        let (mut home, dir) = sessions(fake_host());
        let (work, _work) = sessions(fake_host());
        let cwd = workspace(&dir);
        let asleep = home.start(&cwd, "claude", None).await.unwrap();
        parked(&home, &asleep).await;
        home.host.push("--refuse-sleep".into());
        let busy = home.start(&cwd, "claude", None).await.unwrap();

        let refused = home.move_workspace(&work, &cwd, "Work").await;

        assert!(
            refused
                .as_ref()
                .is_err_and(|why| why.contains("its agent is working")),
            "{refused:?}"
        );
        let here: Vec<String> = home
            .list()
            .await
            .unwrap()
            .into_iter()
            .map(|session| session.id)
            .collect();
        assert_eq!(here, vec![asleep.id, busy.id]);
        assert!(work.list().await.unwrap().is_empty());
        assert!(!shown(&work.dir, &cwd));
    }

    #[tokio::test]
    async fn a_session_started_in_the_workspace_while_it_moves_keeps_every_session_where_it_was() {
        let (mut home, dir) = sessions(fake_host());
        let (work, _work) = sessions(fake_host());
        let cwd = workspace(&dir);
        home.host.push("--slow-sleep".into());
        let running = home.start(&cwd, "claude", None).await.unwrap();
        home.host.pop();

        let (refused, late) = tokio::join!(home.move_workspace(&work, &cwd, "Work"), async {
            tokio::time::sleep(Duration::from_millis(300)).await;
            home.start(&cwd, "claude", None).await.unwrap()
        });

        assert!(
            refused
                .as_ref()
                .is_err_and(|why| why.contains("started there")),
            "{refused:?}"
        );
        let mut here: Vec<String> = home
            .list()
            .await
            .unwrap()
            .into_iter()
            .map(|session| session.id)
            .collect();
        here.sort();
        let mut both = vec![running.id, late.id];
        both.sort();
        assert_eq!(here, both);
        assert!(work.list().await.unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_session_starts_only_once_a_move_has_settled_which_sessions_go() {
        let (home, dir) = sessions(fake_host());
        let cwd = workspace(&dir);
        let settling = home.moves_lock(true).await.unwrap();

        let starting = home.start(&cwd, "claude", None);
        tokio::pin!(starting);

        assert!(
            tokio::time::timeout(Duration::from_millis(500), &mut starting)
                .await
                .is_err()
        );
        assert!(home.list().await.unwrap().is_empty());
        drop(settling);
        starting.await.unwrap();
        assert_eq!(home.list().await.unwrap().len(), 1);
    }

    #[tokio::test]
    async fn continuing_a_sleeping_conversation_does_not_hold_off_a_move_that_holds_it() {
        let (home, dir) = sessions(fake_host());
        let cwd = workspace(&dir);
        let started = home.start(&cwd, "claude", None).await.unwrap();
        parked(&home, &started).await;
        let conversation = sleeping::native(&home.dir, &started.id).unwrap();
        let held = home.wake_lock(&started.id).await.unwrap();

        let (settled, _) = tokio::join!(
            async {
                tokio::time::sleep(Duration::from_millis(300)).await;
                let settled =
                    tokio::time::timeout(Duration::from_secs(5), home.moves_lock(true)).await;
                drop(held);
                settled
            },
            home.start(&cwd, "claude", Some(&conversation)),
        );

        assert!(settled.is_ok_and(|taken| taken.is_ok()));
    }

    #[tokio::test]
    async fn sessions_start_beside_one_another_still_starting() {
        let (home, dir) = sessions(fake_host());
        let cwd = workspace(&dir);
        let _another = home.moves_lock(false).await.unwrap();

        let started =
            tokio::time::timeout(Duration::from_secs(10), home.start(&cwd, "claude", None)).await;

        assert!(started.is_ok_and(|started| started.is_ok()));
    }

    #[tokio::test]
    async fn a_workspace_with_no_session_moves_as_a_folder() {
        let (home, dir) = sessions(fake_host());
        let (work, _work) = sessions(fake_host());
        let cwd = workspace(&dir);
        home.add_folder(&cwd).unwrap();

        let moved = home.move_workspace(&work, &cwd, "Work").await;

        assert!(moved.as_ref().is_ok_and(Vec::is_empty), "{moved:?}");
        assert!(shown(&work.dir, &cwd));
        assert!(!shown(&home.dir, &cwd));
    }

    #[tokio::test]
    async fn a_move_to_an_environment_without_the_session_s_profile_is_refused() {
        let (home, dir) = sessions(fake_host());
        let (mut work, _work) = sessions(fake_host());
        work.agents = BTreeMap::new();
        let cwd = workspace(&dir);
        let started = home.start(&cwd, "claude", None).await.unwrap();

        let refused = home.move_workspace(&work, &cwd, "Work").await;

        assert!(
            refused
                .as_ref()
                .is_err_and(|why| why.contains("Work") && why.contains("no profile claude")),
            "{refused:?}"
        );
        assert_eq!(home.list().await.unwrap()[0].id, started.id);
        assert!(home.list().await.unwrap()[0].running);
    }

    #[tokio::test]
    async fn an_older_session_moved_where_its_conversation_went_on_leaves_the_later_one_named_and_its_plan()
     {
        let (mut home, dir) = sessions(fake_host());
        let (mut work, work_dir) = sessions(fake_host());
        home.correspondence = Some(dir.path().join("delegation"));
        work.correspondence = Some(work_dir.path().join("delegation"));
        let cwd = workspace(&dir);
        let older = home.start(&cwd, "claude", None).await.unwrap();
        home.end(&older.id, false).await.unwrap();
        let code = older.code.clone().unwrap();
        // It went on in the other environment afterwards, as a later session.
        let there = crate::codes::reserve(&home.dir, &work.dir, &code, |_| Ok(false), "").unwrap();
        let later = uuid::Uuid::now_v7().simple().to_string();
        crate::codes::take_in(&work.dir, &later, &there).unwrap();
        let plan = |title: &str| {
            serde_json::from_value(
                serde_json::json!({"at_ms":1,"ops":[{"op":"add","id":"goal","title":title}]}),
            )
            .unwrap()
        };
        let from = adroit_delegation::Store::open(home.correspondence.as_ref().unwrap()).unwrap();
        from.record_timeline(&code, &plan("Earlier")).unwrap();
        let to = adroit_delegation::Store::open(work.correspondence.as_ref().unwrap()).unwrap();
        to.record_timeline(&there.to, &plan("Later")).unwrap();

        let moved = home.move_workspace(&work, &cwd, "Work").await.unwrap();

        assert_eq!(moved[0].code.as_deref(), Some(there.to.as_str()));
        assert_eq!(
            crate::codes::resolve(&work.dir, &there.to).unwrap(),
            Some(later)
        );
        let kept = to.timeline(&there.to).unwrap().trees();
        assert_eq!(kept.len(), 1);
        assert_eq!(kept[0].task.title, "Later");
    }

    #[tokio::test]
    async fn a_moved_conversation_takes_its_timeline_and_fails_what_waited_for_it() {
        let (mut home, dir) = sessions(fake_host());
        let (mut work, work_dir) = sessions(fake_host());
        home.correspondence = Some(dir.path().join("delegation"));
        work.correspondence = Some(work_dir.path().join("delegation"));
        let cwd = workspace(&dir);
        let started = home.start(&cwd, "claude", None).await.unwrap();
        parked(&home, &started).await;
        let code = started.code.clone().unwrap();
        let from = adroit_delegation::Store::open(home.correspondence.as_ref().unwrap()).unwrap();
        from.record_timeline(
            &code,
            &serde_json::from_value(
                serde_json::json!({"at_ms":1,"ops":[{"op":"add","id":"goal","title":"Go"}]}),
            )
            .unwrap(),
        )
        .unwrap();
        let party = |code: &str| adroit_delegation::Party {
            code: code.into(),
            session: "host".into(),
            name: None,
            cwd: cwd.clone(),
        };
        let waiting = from
            .append(adroit_delegation::Draft {
                relay: None,
                kind: adroit_delegation::Kind::Message,
                id: "waiting".into(),
                sender: party("zzzz"),
                recipient: party(&code),
                body: "Still there?".into(),
                at: 1,
            })
            .unwrap();

        home.move_workspace(&work, &cwd, "Work").await.unwrap();

        let to = adroit_delegation::Store::open(work.correspondence.as_ref().unwrap()).unwrap();
        assert_eq!(to.timeline(&code).unwrap().trees().len(), 1);
        assert!(from.timeline(&code).unwrap().trees().is_empty());
        assert!(matches!(
            from.message(&waiting.draft.id).unwrap().unwrap().delivery,
            adroit_delegation::Delivery::Failed { reason, .. } if reason.contains("Work")
        ));
    }

    #[tokio::test]
    async fn a_move_cut_short_is_finished_from_its_journal_for_all_its_sessions() {
        let (home, dir) = sessions(fake_host());
        let (work, _work) = sessions(fake_host());
        let cwd = workspace(&dir);
        let mut started = Vec::new();
        for _ in 0..2 {
            let one = home.start(&cwd, "claude", None).await.unwrap();
            parked(&home, &one).await;
            started.push(one);
        }
        let journals: Vec<Journal> = started
            .iter()
            .map(|one| Journal {
                version: 1,
                id: one.id.clone(),
                workspace: Some(cwd.clone()),
                to: work.dir.clone(),
                carried: Some(
                    crate::codes::reserve(
                        &home.dir,
                        &work.dir,
                        one.code.as_deref().unwrap(),
                        |_| Ok(false),
                        &one.id,
                    )
                    .unwrap(),
                ),
                from_correspondence: None,
                to_correspondence: None,
                reason: "moved".into(),
            })
            .collect();
        begin(&home.dir, &journals).unwrap();
        // Cut short once the first one's log had gone over.
        let log = |dir: &Path| dir.join(format!("{}.jsonl", started[0].id));
        std::fs::write(log(&home.dir), "").unwrap();
        std::fs::rename(log(&home.dir), log(&work.dir)).unwrap();
        assert!(home.close_idle(Duration::ZERO).await.unwrap().is_empty());

        let mut finished = home.finish_moves().unwrap();

        let mut ids: Vec<String> = started.iter().map(|one| one.id.clone()).collect();
        finished.sort();
        ids.sort();
        assert_eq!(finished, ids);
        assert!(home.list().await.unwrap().is_empty());
        let there = work.list().await.unwrap();
        assert_eq!(there.len(), 2);
        assert!(
            there
                .iter()
                .all(|one| one.state == Some(SessionState::Sleeping))
        );
        assert!(!shown(&home.dir, &cwd));
        assert!(home.finish_moves().unwrap().is_empty());
    }
}
