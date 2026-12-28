//! Progress rows: what scripts append to files, as rows of the conversation.
//!
//! A file is named by the agent but read here, outside the agent's sandbox,
//! so only a regular file is opened and only so much of it is read at a time.
//! Each file is followed by a task of its own, as reading one on a slow disk
//! must not hold up the session.

use std::collections::BTreeMap;
use std::fs::{File, OpenOptions};
use std::io::{self, Read, Seek};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::{Duration, Instant};

use adroit_protocol::session::PROGRESS_ROW;
use adroit_protocol::session::host::Shown;
use serde_json::{Value, json};

/// How many rows run at once.
const MOST_ROWS: usize = 8;
/// How often a file is looked at.
const POLL: Duration = Duration::from_millis(250);
/// How much of a file one look reads.
const MOST_READ: u64 = 1 << 20;
/// How much of a line is kept; the rest of it is passed over.
const MOST_LINE: usize = 4096;
const MOST_NAME: usize = 200;
const MOST_FAILURES: usize = 100;
/// The largest count JavaScript holds exactly.
const MOST_ITEMS: u64 = (1 << 53) - 1;
/// How long a file that says nothing is followed.
pub(crate) const SILENCE: Duration = Duration::from_secs(30 * 60);
/// The least and the most time between two entries of a row.
const OFTENEST: Duration = Duration::from_millis(500);
const RAREST: Duration = Duration::from_secs(10);
/// How many bytes a row logs before the time between its entries doubles. The
/// log is bounded, so a row that logged at one pace for hours would push the
/// conversation out of it.
const SPARING: u64 = 256 << 10;

/// How a row stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stands {
    Runs,
    /// Every item was handled, or the script said it is through.
    Through,
    /// Ended before the script said so.
    Stopped,
}

#[derive(Debug)]
struct Tally {
    title: String,
    total: Option<u64>,
    done: u64,
    failed: u64,
    now: Option<String>,
    failures: Vec<String>,
    /// When the row started, in milliseconds since the epoch.
    started: u64,
    /// When a line was last read, in milliseconds since the epoch.
    at: u64,
    stands: Stands,
    /// How many bytes the row has logged.
    logged: u64,
}

impl Tally {
    fn new(title: String, total: Option<u64>, at: u64) -> Self {
        Self {
            title,
            total,
            done: 0,
            failed: 0,
            now: None,
            failures: Vec::new(),
            started: at,
            at,
            stands: Stands::Runs,
            logged: 0,
        }
    }

    /// Counts from nothing, as the script writes its file anew.
    fn start_over(&mut self) {
        self.done = 0;
        self.failed = 0;
        self.now = None;
        self.failures.clear();
    }

    fn handled(&self) -> u64 {
        self.done.saturating_add(self.failed)
    }

    /// Takes one line; whether it said anything.
    fn take(&mut self, line: &str) -> bool {
        if self.stands != Stands::Runs {
            return false;
        }
        let line = line.trim_end();
        let (word, rest) = line.split_once(char::is_whitespace).unwrap_or((line, ""));
        let count = || rest.trim().parse().ok().filter(|n: &u64| *n <= MOST_ITEMS);
        match word {
            "+" | "!" => {
                let name = name(rest);
                if name.is_none() || self.now == name {
                    self.now = None;
                }
                if word == "+" {
                    self.done += 1;
                } else {
                    self.failed += 1;
                    self.failures
                        .extend(name.filter(|_| self.failures.len() < MOST_FAILURES));
                }
            }
            ">" => self.now = name(rest),
            "=" => {
                let Some(handled) = count() else {
                    return false;
                };
                self.done = handled.saturating_sub(self.failed);
            }
            "total" => {
                let Some(total) = count().filter(|total| *total > 0) else {
                    return false;
                };
                self.total = Some(total);
            }
            "done" if rest.is_empty() => self.stands = Stands::Through,
            _ => return false,
        }
        true
    }

    /// Ends the row without the script having said so.
    fn cut_off(&mut self) {
        if self.stands == Stands::Runs {
            self.stands = if self.total.is_some_and(|total| self.handled() >= total) {
                Stands::Through
            } else {
                Stands::Stopped
            };
        }
    }

    /// The row as an ACP tool call's fields, all of them each time: whoever
    /// reads only the latest entry has the whole row.
    fn fields(&self) -> Value {
        let over = self.stands != Stands::Runs;
        let mut progress = json!({
            "done": self.done,
            "failed": self.failed,
            "total": self.total.map(|total| total.max(self.handled())),
            "now": self.now.as_ref().filter(|_| !over),
            "startedAt": self.started,
            "at": self.at,
        });
        if !self.failures.is_empty() {
            progress["failures"] = json!(self.failures);
        }
        if self.stands == Stands::Stopped {
            progress["stopped"] = json!(true);
        }
        let status = match self.stands {
            Stands::Runs => "in_progress",
            Stands::Through if self.failed == 0 => "completed",
            // ACP v1 knows no cancelled call.
            Stands::Through | Stands::Stopped => "failed",
        };
        json!({
            "title": self.title,
            "kind": "other",
            "status": status,
            "_meta": {"adroitChat": {"progress": progress}},
        })
    }

    /// How long after an entry the next one may come.
    fn pause(&self) -> Duration {
        let times = 1.0 + self.logged as f64 / SPARING as f64;
        OFTENEST.mul_f64(times).min(RAREST)
    }
}

/// `text` as shown to the user on one line; none when nothing is left of it.
fn name(text: &str) -> Option<String> {
    let shown: String = text
        .trim()
        .chars()
        .map(|c| if c == '\t' { ' ' } else { c })
        .filter(|c| !c.is_control())
        .take(MOST_NAME)
        .collect();
    (!shown.is_empty()).then_some(shown)
}

/// The file a script appends to, and what of it was read.
struct Source {
    path: PathBuf,
    open: Option<File>,
    /// The line not yet ended, as far as it is kept.
    line: Vec<u8>,
}

/// What one look at a file came to.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Look {
    Nothing,
    /// The row changed, or may still.
    Said,
    /// The file that was read is gone.
    Gone,
}

/// What reading a piece of a file came to.
#[derive(Default)]
struct Piece {
    said: bool,
    /// The bound was met, so there may be more to read.
    more: bool,
}

impl Source {
    fn new(path: PathBuf) -> Self {
        Self {
            path,
            open: None,
            line: Vec::new(),
        }
    }

    fn look(&mut self, tally: &Mutex<Tally>, at: u64) -> io::Result<Look> {
        let found = match std::fs::symlink_metadata(&self.path) {
            Ok(found) if found.is_file() => Some(found),
            Ok(_) => None,
            Err(error) if error.kind() == io::ErrorKind::NotFound => None,
            Err(error) => return Err(error),
        };
        let Some(found) = found else {
            if self.open.is_none() {
                return Ok(Look::Nothing);
            }
            if self.read(tally, at)?.more {
                return Ok(Look::Said);
            }
            let rest = std::mem::take(&mut self.line);
            take(&mut lock(tally), &rest, at);
            return Ok(Look::Gone);
        };
        let mut anew = false;
        if let Some(open) = &mut self.open {
            let held = open.metadata()?;
            // The handle keeps the inode from being given to another file.
            let same = (held.dev(), held.ino()) == (found.dev(), found.ino());
            if !same || held.len() < open.stream_position()? {
                self.open = None;
                self.line.clear();
                lock(tally).start_over();
                anew = true;
            }
        }
        if self.open.is_none() {
            self.open = open(&self.path)?;
        }
        Ok(if self.read(tally, at)?.said || anew {
            Look::Said
        } else {
            Look::Nothing
        })
    }

    /// Reads what was appended, up to a bound.
    fn read(&mut self, tally: &Mutex<Tally>, at: u64) -> io::Result<Piece> {
        let Some(open) = &mut self.open else {
            return Ok(Piece::default());
        };
        let mut bytes = Vec::new();
        open.take(MOST_READ).read_to_end(&mut bytes)?;
        let mut tally = lock(tally);
        let mut said = false;
        for part in bytes.split_inclusive(|byte| *byte == b'\n') {
            let ended = part.strip_suffix(b"\n");
            let text = ended.unwrap_or(part);
            let room = MOST_LINE - self.line.len();
            self.line.extend_from_slice(&text[..text.len().min(room)]);
            if ended.is_some() {
                said |= take(&mut tally, &self.line, at);
                self.line.clear();
            }
        }
        Ok(Piece {
            said,
            more: bytes.len() as u64 == MOST_READ,
        })
    }
}

fn take(tally: &mut Tally, line: &[u8], at: u64) -> bool {
    let said = tally.take(&String::from_utf8_lossy(line));
    if said {
        tally.at = at;
    }
    said
}

/// The regular file at `path`; none when something else is there by now.
fn open(path: &Path) -> io::Result<Option<File>> {
    // Looked at before, but a pipe or a link may have taken its place since:
    // opened so that neither is waited on nor followed, and looked at again.
    let file = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_NOCTTY)
        .open(path)?;
    Ok(file.metadata()?.is_file().then_some(file))
}

fn lock(tally: &Mutex<Tally>) -> MutexGuard<'_, Tally> {
    tally.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Follows `source` until its row ends, saying through `tell` when the row
/// should be shown anew, until that answers false.
async fn follow(
    mut source: Source,
    tally: Arc<Mutex<Tally>>,
    silence: Duration,
    tell: impl Fn() -> bool,
) {
    let mut heard = Instant::now();
    let mut told = Instant::now();
    let mut untold = false;
    loop {
        let read = tally.clone();
        let Ok((back, look)) = tokio::task::spawn_blocking(move || {
            // A file that cannot be read now may be later; the silence is
            // bounded either way.
            let look = source
                .look(&read, crate::run::now())
                .unwrap_or(Look::Nothing);
            (source, look)
        })
        .await
        else {
            return;
        };
        source = back;
        if look == Look::Said {
            heard = Instant::now();
            untold = true;
        }
        let (over, pause) = {
            let mut tally = lock(&tally);
            if look == Look::Gone || heard.elapsed() >= silence {
                tally.cut_off();
            }
            (tally.stands != Stands::Runs, tally.pause())
        };
        if over || (untold && told.elapsed() >= pause) {
            told = Instant::now();
            untold = false;
            if !tell() || over {
                return;
            }
        }
        tokio::time::sleep(POLL).await;
    }
}

struct Row {
    file: PathBuf,
    tally: Arc<Mutex<Tally>>,
    task: tokio::task::JoinHandle<()>,
}

impl Drop for Row {
    fn drop(&mut self) {
        self.task.abort();
    }
}

/// A row as it is now shown.
pub(crate) struct Update {
    pub(crate) id: String,
    /// The fields of its ACP tool call.
    pub(crate) fields: Value,
}

/// The rows running in the session.
pub(crate) struct Rows {
    rows: BTreeMap<String, Row>,
    silence: Duration,
}

impl Rows {
    pub(crate) fn new(silence: Duration) -> Self {
        Self {
            rows: BTreeMap::new(),
            silence,
        }
    }

    /// Starts a row that follows `file`, or changes the one that does. `tell`
    /// is called with the row's id each time it should be shown anew.
    pub(crate) fn start(
        &mut self,
        title: &str,
        file: PathBuf,
        total: Option<u64>,
        tell: impl Fn(String) -> bool + Send + Sync + 'static,
    ) -> Result<(Shown, Update), String> {
        let title = name(title).ok_or("a progress row needs a title")?;
        if !file.is_absolute() {
            return Err("the progress file is named by its absolute path".into());
        }
        if total.is_some_and(|total| total == 0 || total > MOST_ITEMS) {
            return Err("the total of a progress row is a positive count".into());
        }
        if let Some((id, row)) = self.rows.iter().find(|(_, row)| row.file == file) {
            let mut tally = lock(&row.tally);
            tally.title = title;
            tally.total = total.or(tally.total);
            let shown = Shown {
                id: id.clone(),
                updated: true,
            };
            return Ok((shown, update(id, &mut tally)));
        }
        if self.rows.len() >= MOST_ROWS {
            return Err(format!(
                "{MOST_ROWS} progress rows already run in this conversation; another can start once one ends"
            ));
        }
        let id = format!("{PROGRESS_ROW}{}", uuid::Uuid::new_v4());
        let mut tally = Tally::new(title, total, crate::run::now());
        let first = update(&id, &mut tally);
        let tally = Arc::new(Mutex::new(tally));
        let told = id.clone();
        let task = tokio::spawn(follow(
            Source::new(file.clone()),
            tally.clone(),
            self.silence,
            move || tell(told.clone()),
        ));
        self.rows.insert(id.clone(), Row { file, tally, task });
        Ok((Shown { id, updated: false }, first))
    }

    /// The row `id` as it stands, let go once it is over.
    pub(crate) fn show(&mut self, id: &str) -> Option<Update> {
        let row = self.rows.get(id)?;
        let (update, over) = {
            let mut tally = lock(&row.tally);
            (update(id, &mut tally), tally.stands != Stands::Runs)
        };
        if over {
            self.rows.remove(id);
        }
        Some(update)
    }

    /// Ends every row, as the session does.
    pub(crate) fn end(&mut self) -> Vec<Update> {
        std::mem::take(&mut self.rows)
            .into_iter()
            .map(|(id, row)| {
                let mut tally = lock(&row.tally);
                tally.cut_off();
                update(&id, &mut tally)
            })
            .collect()
    }
}

fn update(id: &str, tally: &mut Tally) -> Update {
    let fields = tally.fields();
    tally.logged += fields.to_string().len() as u64;
    Update {
        id: id.into(),
        fields,
    }
}

#[cfg(test)]
#[path = "progress/tests.rs"]
mod tests;
