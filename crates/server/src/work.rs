//! The `work` stream: what a window shows of the machine's work, read again
//! every few seconds while it is shown and sent only where it changed.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use adroit_link::Stream;
use adroit_protocol::work::{Folder, MAX_FOLDERS, Sight, WorkChange, WorkMessage};
use tokio::task::JoinHandle;
use tokio::time::MissedTickBehavior;

/// How often what a window shows is read again.
const EVERY: Duration = Duration::from_secs(2);

/// About the most bytes one patch carries, so that what a sight shows never
/// meets the link's bound on a message, however much that is. A change
/// larger than this goes alone.
const PATCH_BYTES: usize = 1 << 20;

/// What a sight shows, as it was last read.
type Shown = BTreeMap<String, Folder>;

/// Serves one `work` stream until the window ends it.
pub(crate) async fn serve(mut stream: Stream) {
    let mut sight = Sight::default();
    let mut shown = Shown::new();
    // Read apart from the loop, so the window can still look elsewhere or
    // leave while a slow folder is read.
    let mut reading: Option<JoinHandle<Option<Shown>>> = None;
    let reads = Reads::default();
    // A read still going when the window leaves is given up too.
    let _leaving = Leaving(reads.clone());
    let mut stale = false;
    let mut again = tokio::time::interval(EVERY);
    again.set_missed_tick_behavior(MissedTickBehavior::Delay);
    loop {
        tokio::select! {
            message = stream.recv() => match message {
                Ok(Some(message)) => match serde_json::from_slice::<Sight>(&message) {
                    Ok(next) => {
                        if next != sight {
                            sight = next;
                            stale = true;
                            reads.overtake();
                        }
                    }
                    Err(_) => {
                        stream.reset("the sight does not read");
                        return;
                    }
                },
                Ok(None) => {
                    stream.finish();
                    return;
                }
                Err(_) => return,
            },
            _ = again.tick(), if !sight.folders.is_empty() => stale = true,
            read = async { reading.as_mut().expect("guarded").await }, if reading.is_some() => {
                reading = None;
                let Ok(read) = read else {
                    return;
                };
                // None when overtaken by another sight, which is read below.
                if let Some(read) = read {
                    for changes in patches(changes(&shown, &read), PATCH_BYTES) {
                        let Ok(message) = serde_json::to_vec(&WorkMessage::Patch { changes }) else {
                            return;
                        };
                        if stream.send(message).await.is_err() {
                            return;
                        }
                    }
                    shown = read;
                }
            }
        }
        if stale && reading.is_none() {
            stale = false;
            let looked = sight.clone();
            let this = reads.begin();
            reading = Some(tokio::task::spawn_blocking(move || read(&looked, &this)));
        }
    }
}

/// The reads of one stream: each read begun is overtaken by the next sight,
/// and given up between one folder and the next once it is.
#[derive(Clone, Default)]
struct Reads(Arc<AtomicU64>);

impl Reads {
    fn begin(&self) -> Read {
        Read {
            reads: self.clone(),
            began: self.0.load(Ordering::Relaxed),
        }
    }

    fn overtake(&self) {
        self.0.fetch_add(1, Ordering::Relaxed);
    }
}

/// One read begun.
struct Read {
    reads: Reads,
    began: u64,
}

impl Read {
    fn overtaken(&self) -> bool {
        self.reads.0.load(Ordering::Relaxed) != self.began
    }
}

/// Overtakes every read of a stream once the stream is left.
struct Leaving(Reads);

impl Drop for Leaving {
    fn drop(&mut self) {
        self.0.overtake();
    }
}

/// Reads what `sight` shows, up to its first [`MAX_FOLDERS`] folders; none
/// once `this` is overtaken. Reading blocks.
fn read(sight: &Sight, this: &Read) -> Option<Shown> {
    let mut shown = Shown::new();
    for path in sight.folders.iter().take(MAX_FOLDERS) {
        if this.overtaken() {
            return None;
        }
        shown.insert(path.clone(), crate::files::folder(Path::new(path)));
    }
    Some(shown)
}

/// What a window that was shown `before` needs to be told to show `after`.
fn changes(before: &Shown, after: &Shown) -> Vec<WorkChange> {
    let gone = before
        .keys()
        .filter(|path| !after.contains_key(*path))
        .map(|path| WorkChange::Folder {
            path: path.clone(),
            folder: None,
        });
    let changed = after
        .iter()
        .filter(|(path, folder)| before.get(*path) != Some(folder))
        .map(|(path, folder)| WorkChange::Folder {
            path: path.clone(),
            folder: Some(folder.clone()),
        });
    gone.chain(changed).collect()
}

/// `changes` in order, gathered into patches of about `bytes` each.
fn patches(changes: Vec<WorkChange>, bytes: usize) -> Vec<Vec<WorkChange>> {
    let mut patches: Vec<Vec<WorkChange>> = Vec::new();
    let mut filled = 0;
    for change in changes {
        let size = serde_json::to_vec(&change).map_or(0, |encoded| encoded.len());
        match patches.last_mut() {
            Some(patch) if filled + size <= bytes => patch.push(change),
            _ => {
                patches.push(vec![change]);
                filled = 0;
            }
        }
        filled += size;
    }
    patches
}

#[cfg(test)]
mod tests {
    use adroit_protocol::file::Entry;

    use super::*;

    fn folder(names: &[&str]) -> Folder {
        Folder::Listed {
            entries: names
                .iter()
                .map(|name| Entry {
                    name: (*name).into(),
                    directory: false,
                })
                .collect(),
            truncated: false,
        }
    }

    fn shown(folders: &[(&str, Folder)]) -> Shown {
        folders
            .iter()
            .map(|(path, folder)| ((*path).to_string(), folder.clone()))
            .collect()
    }

    fn told(path: &str, names: &[&str]) -> WorkChange {
        WorkChange::Folder {
            path: path.into(),
            folder: Some(folder(names)),
        }
    }

    #[test]
    fn nothing_is_told_when_nothing_changed() {
        let both = shown(&[("/a", folder(&["x"]))]);

        assert_eq!(changes(&both, &both), []);
    }

    #[test]
    fn a_folder_whose_entries_changed_is_told_whole() {
        let before = shown(&[("/a", folder(&["x"])), ("/b", folder(&["y"]))]);
        let after = shown(&[("/a", folder(&["x", "z"])), ("/b", folder(&["y"]))]);

        assert_eq!(changes(&before, &after), [told("/a", &["x", "z"])]);
    }

    #[test]
    fn a_folder_the_sight_took_up_is_told_and_one_it_left_is_told_gone() {
        let before = shown(&[("/a", folder(&["x"]))]);
        let after = shown(&[("/b", folder(&["y"]))]);

        assert_eq!(
            changes(&before, &after),
            [
                WorkChange::Folder {
                    path: "/a".into(),
                    folder: None,
                },
                told("/b", &["y"]),
            ]
        );
    }

    #[test]
    fn a_folder_that_could_not_be_read_says_why() {
        let dir = tempfile::tempdir().unwrap();
        let sight = Sight {
            folders: [dir.path().join("missing").display().to_string()].into(),
        };

        let read = read(&sight, &Reads::default().begin()).unwrap();

        assert!(matches!(
            read.values().next(),
            Some(Folder::Unreadable { .. })
        ));
    }

    #[test]
    fn a_sight_is_read_up_to_the_bound_on_folders_the_first_by_path() {
        let dir = tempfile::tempdir().unwrap();
        let sight = Sight {
            folders: (0..MAX_FOLDERS + 3)
                .map(|i| dir.path().join(format!("f{i:03}")).display().to_string())
                .collect(),
        };

        let read = read(&sight, &Reads::default().begin()).unwrap();

        assert_eq!(read.len(), MAX_FOLDERS);
        assert_eq!(
            read.keys().last(),
            sight.folders.iter().nth(MAX_FOLDERS - 1)
        );
    }

    #[test]
    fn a_read_overtaken_gives_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let sight = Sight {
            folders: [dir.path().display().to_string()].into(),
        };
        let reads = Reads::default();
        let this = reads.begin();
        reads.overtake();

        assert_eq!(read(&sight, &this), None);
        assert!(read(&sight, &reads.begin()).is_some());
    }

    #[test]
    fn changes_are_gathered_into_patches_of_about_the_bytes_given() {
        let change = told("/a", &["x"]);
        let one = serde_json::to_vec(&change).unwrap().len();

        let patches = patches(vec![change.clone(); 5], one * 2);

        assert_eq!(
            patches,
            [
                vec![change.clone(), change.clone()],
                vec![change.clone(), change.clone()],
                vec![change],
            ]
        );
    }

    #[test]
    fn a_change_larger_than_a_patch_goes_alone() {
        let large = told("/a", &["x"; 50]);
        let small = told("/b", &["y"]);
        let bound = serde_json::to_vec(&small).unwrap().len() * 2;

        let patches = patches(vec![small.clone(), large.clone(), small.clone()], bound);

        assert_eq!(patches, [vec![small.clone()], vec![large], vec![small]]);
    }

    #[test]
    fn no_change_makes_no_patch() {
        assert!(patches(Vec::new(), PATCH_BYTES).is_empty());
    }
}
