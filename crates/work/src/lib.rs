//! The `work` stream: what a window shows of the machine's work, read again
//! every few seconds while it is shown and sent only where it changed; and
//! what extensions add to what it looks at, as they add it.

use std::collections::BTreeMap;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use adroit_extension_host::Host;
use adroit_link::Stream;
use adroit_protocol::work::{Folder, MAX_FOLDERS, Repository, Sight, WorkChange, WorkMessage};
use tokio::task::JoinHandle;
use tokio::time::MissedTickBehavior;

mod added;
mod repository;

use added::Extended;

/// How often what a window shows is read again.
const EVERY: Duration = Duration::from_secs(2);

/// About the most bytes one patch carries, so that what a sight shows never
/// meets the link's bound on a message, however much that is. A change
/// larger than this goes alone.
const PATCH_BYTES: usize = 1 << 20;

/// The folders a sight lists, as they were last read.
type Folders = BTreeMap<String, Folder>;

/// The worktrees of the workspaces a sight lists them of.
type Worktrees = BTreeMap<String, Vec<String>>;

/// What a sight shows, as it was last read.
#[derive(Debug, Default, PartialEq)]
struct Shown {
    folders: Folders,
    worktrees: Worktrees,
    repository: Option<Repository>,
}

/// Serves one `work` stream until the window ends it.
pub async fn serve(mut stream: Stream, extensions: &Arc<Host>) {
    let mut sight = Sight::default();
    let mut shown = Shown::default();
    // Read apart from the loop, so the window can still look elsewhere or
    // leave while a slow folder is read.
    let mut reading: Option<Reading> = None;
    let reads = Reads::default();
    // A read still going when the window leaves is given up too.
    let _leaving = Leaving(reads.clone());
    let mut extended = Extended::new(extensions);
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
                            reading = None;
                            extended.look(&sight);
                            if tell(&mut stream, extended.changes(&sight)).await.is_err() {
                                return;
                            }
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
            () = extended.changed() => {
                if tell(&mut stream, extended.changes(&sight)).await.is_err() {
                    return;
                }
            }
            _ = again.tick(), if reads_disk(&sight) => stale = true,
            read = async { (&mut reading.as_mut().expect("guarded").0).await }, if reading.is_some() => {
                reading = None;
                let Ok(read) = read else {
                    return;
                };
                // None when overtaken by another sight, which is read below.
                if let Some(read) = read {
                    if tell(&mut stream, changes(&shown, &read)).await.is_err() {
                        return;
                    }
                    shown = read;
                }
            }
        }
        if stale && reading.is_none() {
            stale = false;
            let looked = sight.clone();
            let this = reads.begin();
            reading = Some(Reading(tokio::spawn(read(
                looked,
                this,
                extensions.clone(),
            ))));
        }
    }
}

/// Whether `sight` shows anything that is to be read again and again.
fn reads_disk(sight: &Sight) -> bool {
    !sight.folders.is_empty() || !sight.worktrees.is_empty() || sight.repository.is_some()
}

/// Sends `changes` in patches; none when there are none.
async fn tell(stream: &mut Stream, changes: Vec<WorkChange>) -> Result<(), ()> {
    for changes in patches(changes, PATCH_BYTES) {
        let message = serde_json::to_vec(&WorkMessage::Patch { changes }).map_err(|_| ())?;
        stream.send(message).await.map_err(|_| ())?;
    }
    Ok(())
}

/// A read under way, given up once dropped: when another sight overtakes
/// it, or the window leaves. The git or jj it waits on dies with it.
struct Reading(JoinHandle<Option<Shown>>);

impl Drop for Reading {
    fn drop(&mut self) {
        self.0.abort();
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
#[derive(Clone)]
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

/// Reads what `sight` shows; none once `this` is overtaken.
async fn read(sight: Sight, this: Read, extensions: Arc<Host>) -> Option<Shown> {
    let folders = tokio::task::spawn_blocking({
        let (sight, this) = (sight.clone(), this.clone());
        move || read_folders(&sight, &this)
    })
    .await
    .ok()??;
    let repository = match &sight.repository {
        Some(looked) => Some(repository::read(looked, &extensions).await),
        None => None,
    };
    let worktrees =
        repository::worktrees(sight.worktrees.iter().take(MAX_FOLDERS), &extensions).await;
    (!this.overtaken()).then_some(Shown {
        folders,
        worktrees,
        repository,
    })
}

/// Reads the folders `sight` lists, up to its first [`MAX_FOLDERS`]; none
/// once `this` is overtaken. Reading blocks.
fn read_folders(sight: &Sight, this: &Read) -> Option<Folders> {
    let mut shown = Folders::new();
    for path in sight.folders.iter().take(MAX_FOLDERS) {
        if this.overtaken() {
            return None;
        }
        shown.insert(path.clone(), adroit_files::folder(path));
    }
    Some(shown)
}

/// What a window that was shown `before` needs to be told to show `after`.
fn changes(before: &Shown, after: &Shown) -> Vec<WorkChange> {
    let (before_folders, after_folders) = (&before.folders, &after.folders);
    let gone = before_folders
        .keys()
        .filter(|path| !after_folders.contains_key(*path))
        .map(|path| WorkChange::Folder {
            path: path.clone(),
            folder: None,
        });
    let changed = after_folders
        .iter()
        .filter(|(path, folder)| before_folders.get(*path) != Some(folder))
        .map(|(path, folder)| WorkChange::Folder {
            path: path.clone(),
            folder: Some(folder.clone()),
        });
    let unlisted = before
        .worktrees
        .keys()
        .filter(|path| !after.worktrees.contains_key(*path))
        .map(|path| WorkChange::Worktrees {
            path: path.clone(),
            worktrees: None,
        });
    let linked = after
        .worktrees
        .iter()
        .filter(|(path, worktrees)| before.worktrees.get(*path) != Some(worktrees))
        .map(|(path, worktrees)| WorkChange::Worktrees {
            path: path.clone(),
            worktrees: Some(worktrees.clone()),
        });
    let repository = (before.repository != after.repository).then(|| WorkChange::Repository {
        repository: after.repository.clone().map(Box::new),
    });
    gone.chain(changed)
        .chain(unlisted)
        .chain(linked)
        .chain(repository)
        .collect()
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
        Shown {
            folders: folders
                .iter()
                .map(|(path, folder)| ((*path).to_string(), folder.clone()))
                .collect(),
            ..Shown::default()
        }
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
            ..Sight::default()
        };

        let read = read_folders(&sight, &Reads::default().begin()).unwrap();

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
            ..Sight::default()
        };

        let read = read_folders(&sight, &Reads::default().begin()).unwrap();

        assert_eq!(read.len(), MAX_FOLDERS);
        assert_eq!(
            read.keys().last(),
            sight.folders.iter().nth(MAX_FOLDERS - 1)
        );
    }

    #[tokio::test]
    async fn a_read_dropped_is_given_up() {
        let (held, gone) = tokio::sync::oneshot::channel::<()>();
        let reading = Reading(tokio::spawn(async move {
            let _held = held;
            std::future::pending::<Option<Shown>>().await
        }));

        drop(reading);

        assert!(gone.await.is_err());
    }

    #[test]
    fn a_read_overtaken_gives_nothing() {
        let dir = tempfile::tempdir().unwrap();
        let sight = Sight {
            folders: [dir.path().display().to_string()].into(),
            ..Sight::default()
        };
        let reads = Reads::default();
        let this = reads.begin();
        reads.overtake();

        assert_eq!(read_folders(&sight, &this), None);
        assert!(read_folders(&sight, &reads.begin()).is_some());
    }

    #[test]
    fn the_repository_is_told_when_what_is_read_of_it_changed_and_gone_once_not_looked_into() {
        use adroit_protocol::work::{Look, Shown as Read};
        let repository = |shown| Repository {
            path: "/a".into(),
            look: Look::Log,
            root: None,
            vcs: None,
            revision: None,
            shown,
        };
        let before = Shown {
            repository: Some(repository(Read::None)),
            ..Shown::default()
        };
        let same = Shown {
            repository: Some(repository(Read::None)),
            ..Shown::default()
        };
        assert_eq!(changes(&before, &same), []);

        let linked = Shown {
            worktrees: [("/w".to_string(), vec!["/w-wt/fix".to_string()])].into(),
            ..Shown::default()
        };
        let worktrees = |worktrees| WorkChange::Worktrees {
            path: "/w".into(),
            worktrees,
        };
        assert_eq!(
            changes(&Shown::default(), &linked),
            [worktrees(Some(vec!["/w-wt/fix".into()]))]
        );
        assert_eq!(changes(&linked, &linked), []);
        assert_eq!(changes(&linked, &Shown::default()), [worktrees(None)]);

        let after = Shown {
            repository: Some(repository(Read::Log { commits: vec![] })),
            ..Shown::default()
        };
        assert_eq!(
            changes(&before, &after),
            [WorkChange::Repository {
                repository: after.repository.clone().map(Box::new)
            }]
        );

        assert_eq!(
            changes(&after, &Shown::default()),
            [WorkChange::Repository { repository: None }]
        );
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
