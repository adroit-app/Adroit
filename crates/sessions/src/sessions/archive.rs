//! What the closed sessions were last listed as. They only grow in number,
//! and every watch lists them again twice a second.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use std::sync::{Arc, Mutex, PoisonError};

use adroit_files::scratch::Scratch;
use adroit_protocol::sessions::Session;

/// What identifies the content of a file without reading it; `None` for one
/// that is not there.
type Stamp = Option<(u64, u64, i64, i64)>;
/// The stamps of the files a closed session is listed from.
type Stamps = [Stamp; 3];

fn stamps(dir: &Path, id: &str) -> Stamps {
    ["json", "host.json", "name.json"].map(|ext| {
        std::fs::metadata(dir.join(format!("{id}.{ext}")))
            .ok()
            .map(|meta| (meta.ino(), meta.len(), meta.ctime(), meta.ctime_nsec()))
    })
}

#[derive(Clone, Default)]
pub struct Archive(Arc<Mutex<Kept>>);

#[derive(Default)]
struct Kept {
    /// The groups the sessions were placed in.
    grouping: Option<Scratch>,
    sessions: HashMap<String, (Stamps, Session)>,
}

/// What of a folder's sessions is known already, and what is to be read.
pub(super) struct Known {
    pub sessions: BTreeMap<String, Session>,
    /// The files of the others, as they stood before those were read.
    unread: HashMap<String, Stamps>,
}

impl Archive {
    /// The closed sessions in `dir` that stand as they were last listed.
    pub(super) fn known(&self, dir: &Path, grouping: Option<&Scratch>) -> io::Result<Known> {
        let mut ids = BTreeSet::new();
        let mut hosted = BTreeSet::new();
        for entry in std::fs::read_dir(dir)? {
            let name = entry?.file_name();
            let Some((id, ext)) = name.to_str().and_then(|name| name.split_once('.')) else {
                continue;
            };
            match ext {
                "json" => ids.insert(id.to_owned()),
                "sock" => hosted.insert(id.to_owned()),
                _ => continue,
            };
        }
        let mut kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        if kept.grouping.as_ref() != grouping {
            kept.grouping = grouping.cloned();
            kept.sessions.clear();
        }
        // One with a socket may have a host again, which only asking it tells.
        ids.retain(|id| !hosted.contains(id));
        kept.sessions.retain(|id, _| ids.contains(id));
        let mut known = Known {
            sessions: BTreeMap::new(),
            unread: HashMap::new(),
        };
        for id in ids {
            let stamps = stamps(dir, &id);
            match kept.sessions.get(&id) {
                Some((then, session)) if *then == stamps => {
                    known.sessions.insert(id, session.clone());
                }
                _ => {
                    kept.sessions.remove(&id);
                    known.unread.insert(id, stamps);
                }
            }
        }
        Ok(known)
    }

    /// Keeps the closed ones of `sessions`, read since `known` was told.
    pub(super) fn keep(&self, known: &Known, sessions: &[Session]) {
        let mut kept = self.0.lock().unwrap_or_else(PoisonError::into_inner);
        for session in sessions {
            if session.closed.is_some()
                && !session.running
                && let Some(stamps) = known.unread.get(&session.id)
            {
                kept.sessions
                    .insert(session.id.clone(), (*stamps, session.clone()));
            }
        }
    }

    #[cfg(test)]
    pub(super) fn ids(&self) -> Vec<String> {
        let kept = self.0.lock().unwrap();
        let mut ids: Vec<_> = kept.sessions.keys().cloned().collect();
        ids.sort();
        ids
    }
}
