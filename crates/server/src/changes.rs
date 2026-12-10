//! The changes of how the machine's sessions stand, numbered and kept in the
//! state folder, so a program watching them takes up where it left off
//! across its own restarts and the server's.

use std::collections::{HashMap, VecDeque};
use std::io::{self, BufRead, Write};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use adroit_protocol::sessions::{Session, SessionChange, SessionState};

/// How many of the latest changes are kept.
const KEPT: usize = 1000;

/// What of a session a change is a change of. The turns it ended count, so
/// a turn that starts and ends between two looks is still a change.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
struct Stand {
    state: Option<SessionState>,
    completed: u64,
    running: bool,
    waiting: bool,
    released: bool,
}

impl Stand {
    fn of(session: &Session) -> Self {
        Self {
            state: session.state,
            completed: session.completed,
            running: session.running,
            waiting: session.waiting,
            released: session.released,
        }
    }
}

#[derive(Debug, Default)]
struct Journal {
    kept: VecDeque<SessionChange>,
    /// The number of the latest change, kept or not.
    last: u64,
    stands: HashMap<String, Stand>,
    /// How many lines the file holds.
    written: usize,
    /// Whether an append failed part way, so the file is to be written
    /// whole before anything is appended to it again.
    spoiled: bool,
}

impl Journal {
    fn from_kept(
        kept: impl IntoIterator<Item = SessionChange>,
        stands: HashMap<String, Stand>,
    ) -> Self {
        let mut journal = Self {
            stands,
            ..Self::default()
        };
        for change in kept {
            journal.keep(change);
        }
        journal
    }

    fn keep(&mut self, change: SessionChange) {
        self.last = self.last.max(change.seq);
        self.stands
            .insert(change.session.id.clone(), Stand::of(&change.session));
        self.kept.push_back(change);
        while self.kept.len() > KEPT {
            self.kept.pop_front();
        }
    }

    /// The changes `sessions`, as they stand at `at_ms`, make, not yet kept.
    fn pending(&self, sessions: &[Session], at_ms: u64) -> Vec<SessionChange> {
        sessions
            .iter()
            .filter(|session| self.stands.get(&session.id) != Some(&Stand::of(session)))
            .zip(self.last + 1..)
            .map(|(session, seq)| SessionChange {
                seq,
                at_ms,
                session: session.clone(),
            })
            .collect()
    }

    #[cfg(test)]
    fn observe(&mut self, sessions: &[Session], at_ms: u64) -> Vec<SessionChange> {
        let changes = self.pending(sessions, at_ms);
        for change in &changes {
            self.keep(change.clone());
        }
        changes
    }

    /// The changes after `since`, what to ask after them, and whether some
    /// after `since` are no longer kept.
    fn since(&self, since: Option<u64>) -> (Vec<SessionChange>, u64, bool) {
        let Some(since) = since else {
            return (Vec::new(), self.last, false);
        };
        let first = self.kept.front().map_or(self.last + 1, |one| one.seq);
        let missed = since.saturating_add(1) < first && since < self.last;
        let events: Vec<SessionChange> = self
            .kept
            .iter()
            .filter(|one| one.seq > since)
            .cloned()
            .collect();
        let next = events.last().map_or(since, |one| one.seq);
        (events, next, missed)
    }
}

/// The journal, kept in a file of its own.
pub(crate) struct Changes {
    file: PathBuf,
    journal: Mutex<Journal>,
}

impl Changes {
    pub(crate) fn open(file: &Path) -> io::Result<Self> {
        let kept: Vec<SessionChange> = match std::fs::File::open(file) {
            Ok(read) => io::BufReader::new(read)
                .lines()
                .map_while(Result::ok)
                // A line cut short by a crash is left out.
                .filter_map(|line| serde_json::from_str(&line).ok())
                .collect(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
            Err(error) => return Err(error),
        };
        let stands = match std::fs::read(stands_file(file)) {
            Ok(read) => serde_json::from_slice(&read).unwrap_or_default(),
            Err(error) if error.kind() == io::ErrorKind::NotFound => HashMap::new(),
            Err(error) => return Err(error),
        };
        let changes = Self {
            file: file.to_path_buf(),
            journal: Mutex::new(Journal::from_kept(kept, stands)),
        };
        changes.rewrite()?;
        Ok(changes)
    }

    /// Notes how `sessions` stand at `at_ms`, keeping what changed.
    pub(crate) fn observe(&self, sessions: &[Session], at_ms: u64) -> io::Result<()> {
        let mut journal = self.journal.lock().expect("the journal");
        let changes = journal.pending(sessions, at_ms);
        if changes.is_empty() {
            return Ok(());
        }
        // Taken in only once written, so a change the disk refused is seen
        // again at the next look rather than told and then lost.
        let wrote = if journal.spoiled {
            replace(&self.file, &lines(journal.kept.iter().chain(&changes))?)
        } else {
            append(&self.file, &lines(&changes)?)
        };
        if let Err(error) = wrote {
            journal.spoiled = true;
            return Err(error);
        }
        for change in &changes {
            journal.keep(change.clone());
        }
        journal.written = if journal.spoiled {
            journal.kept.len()
        } else {
            journal.written + changes.len()
        };
        journal.spoiled = false;
        replace(
            &stands_file(&self.file),
            &serde_json::to_vec(&journal.stands)?,
        )?;
        let written = journal.written;
        drop(journal);
        if written >= 2 * KEPT {
            self.rewrite()?;
        }
        Ok(())
    }

    pub(crate) fn since(&self, since: Option<u64>) -> (Vec<SessionChange>, u64, bool) {
        self.journal.lock().expect("the journal").since(since)
    }

    /// Writes the kept changes alone, so the file never grows past them by
    /// more than a few.
    fn rewrite(&self) -> io::Result<()> {
        let mut journal = self.journal.lock().expect("the journal");
        let written = lines(&journal.kept)?;
        // Held until the file is replaced, so no change is appended to the
        // one it replaces.
        replace(&self.file, &written)?;
        journal.written = journal.kept.len();
        journal.spoiled = false;
        drop(journal);
        Ok(())
    }
}

/// Where each session's last stand is kept, as the changes that told it
/// may no longer be.
fn stands_file(file: &Path) -> PathBuf {
    file.with_extension("stands.json")
}

fn lines<'a>(changes: impl IntoIterator<Item = &'a SessionChange>) -> io::Result<Vec<u8>> {
    let mut written = Vec::new();
    for change in changes {
        serde_json::to_writer(&mut written, change)?;
        written.push(b'\n');
    }
    Ok(written)
}

fn append(file: &Path, written: &[u8]) -> io::Result<()> {
    std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(file)?
        .write_all(written)
}

fn replace(file: &Path, written: &[u8]) -> io::Result<()> {
    let part = file.with_extension("part");
    std::fs::write(&part, written)?;
    std::fs::rename(part, file)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(id: &str, state: SessionState) -> Session {
        let mut session: Session = serde_json::from_value(serde_json::json!({
            "id": id, "cwd": "/w", "workspace": "/w", "worktree": "/w", "agent": "claude",
            "started": 1, "running": true, "waiting": false,
        }))
        .unwrap();
        session.state = Some(state);
        session
    }

    #[test]
    fn a_change_is_kept_once_until_the_session_stands_otherwise() {
        let mut journal = Journal::default();
        let idle = [session("a", SessionState::Idle)];
        assert_eq!(journal.observe(&idle, 10).len(), 1);
        assert!(journal.observe(&idle, 11).is_empty());
        let working = [session("a", SessionState::Working)];
        let changed = journal.observe(&working, 12);
        assert_eq!(changed[0].seq, 2);
        assert_eq!(changed[0].at_ms, 12);
    }

    #[test]
    fn changes_are_asked_for_after_the_last_one_seen() {
        let mut journal = Journal::default();
        journal.observe(&[session("a", SessionState::Idle)], 1);
        journal.observe(&[session("a", SessionState::Working)], 2);
        assert_eq!(journal.since(None), (Vec::new(), 2, false));
        let (events, next, missed) = journal.since(Some(1));
        assert_eq!(events.iter().map(|one| one.seq).collect::<Vec<_>>(), [2]);
        assert_eq!((next, missed), (2, false));
        let (events, next, missed) = journal.since(Some(2));
        assert!(events.is_empty());
        assert_eq!((next, missed), (2, false));
    }

    #[test]
    fn changes_no_longer_kept_are_told_as_missed() {
        let mut journal = Journal::default();
        for at in 0..(KEPT as u64 + 5) {
            let state = if at % 2 == 0 {
                SessionState::Idle
            } else {
                SessionState::Working
            };
            journal.observe(&[session("a", state)], at);
        }
        let (events, _, missed) = journal.since(Some(1));
        assert!(missed);
        assert_eq!(events.len(), KEPT);
        assert!(!journal.since(Some(journal.last - 1)).2);
    }

    #[test]
    fn a_turn_ended_between_two_looks_is_a_change() {
        let mut journal = Journal::default();
        journal.observe(&[session("a", SessionState::Idle)], 1);
        let mut again = session("a", SessionState::Idle);
        again.completed = 1;
        assert_eq!(journal.observe(&[again], 2).len(), 1);
    }

    #[test]
    fn a_session_whose_changes_are_no_longer_kept_is_not_told_again() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("changes.jsonl");
        let changes = Changes::open(&file).unwrap();
        let quiet = session("quiet", SessionState::Idle);
        changes.observe(std::slice::from_ref(&quiet), 0).unwrap();
        for at in 1..=(KEPT as u64 + 1) {
            let state = if at % 2 == 0 {
                SessionState::Idle
            } else {
                SessionState::Working
            };
            changes
                .observe(&[quiet.clone(), session("busy", state)], at)
                .unwrap();
        }
        drop(changes);
        let reopened = Changes::open(&file).unwrap();
        let (_, before, _) = reopened.since(None);
        reopened.observe(&[quiet], 9999).unwrap();
        assert_eq!(reopened.since(None).1, before);
    }

    #[test]
    fn the_changes_outlive_the_server_and_are_not_told_again() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("changes.jsonl");
        let changes = Changes::open(&file).unwrap();
        changes
            .observe(&[session("a", SessionState::Idle)], 1)
            .unwrap();
        drop(changes);
        let reopened = Changes::open(&file).unwrap();
        reopened
            .observe(&[session("a", SessionState::Idle)], 2)
            .unwrap();
        let (events, next, missed) = reopened.since(Some(0));
        assert_eq!((events.len(), next, missed), (1, 1, false));
    }
}
