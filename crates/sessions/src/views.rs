//! Per-window completion acknowledgments, separate from the agent's state.

use std::collections::BTreeMap;
use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

const RETAIN: u64 = 7 * 24 * 60 * 60;

#[derive(serde::Serialize, serde::Deserialize)]
struct Marker {
    through: u64,
    at: u64,
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

pub(crate) fn validate(viewer: &str) -> io::Result<()> {
    if viewer.is_empty() || viewer.len() > 128 || viewer.chars().any(char::is_control) {
        return Err(io::Error::other(
            "a window identity must contain 1 to 128 printable bytes",
        ));
    }
    Ok(())
}
fn markers(dir: &Path, id: &str) -> io::Result<BTreeMap<String, Marker>> {
    match std::fs::read(dir.join(format!("{id}.seen.json"))) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(io::Error::other),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(error) => Err(error),
    }
}
pub(crate) fn read(dir: &Path, id: &str, viewer: &str) -> io::Result<u64> {
    read_at(dir, id, viewer, now())
}
fn read_at(dir: &Path, id: &str, viewer: &str, at: u64) -> io::Result<u64> {
    Ok(markers(dir, id)?
        .get(viewer)
        .filter(|marker| at.saturating_sub(marker.at) <= RETAIN)
        .map_or(0, |marker| marker.through))
}
pub(crate) fn mark(dir: &Path, id: &str, viewer: &str, through: u64) -> io::Result<()> {
    mark_at(dir, id, viewer, through, now())
}
fn mark_at(dir: &Path, id: &str, viewer: &str, through: u64, at: u64) -> io::Result<()> {
    validate(viewer)?;
    let lock = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(dir.join(".seen.lock"))?;
    lock.lock()?;
    let mut markers = markers(dir, id)?;
    let before = markers.len();
    markers.retain(|_, marker| at.saturating_sub(marker.at) <= RETAIN);
    let pruned = before != markers.len();
    let previous = markers.get(viewer).map_or(0, |marker| marker.through);
    if !pruned && markers.contains_key(viewer) && previous >= through {
        return Ok(());
    }
    markers.insert(
        viewer.into(),
        Marker {
            through: previous.max(through),
            at,
        },
    );
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut file, &markers)?;
    file.as_file().sync_all()?;
    file.persist(dir.join(format!("{id}.seen.json")))
        .map_err(|error| error.error)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_window_reads_its_own_completions_and_a_late_acknowledgment_never_moves_back() {
        let dir = tempfile::tempdir().unwrap();
        mark(dir.path(), "s", "window-a", 9).unwrap();
        mark(dir.path(), "s", "window-a", 3).unwrap();
        assert_eq!(read(dir.path(), "s", "window-a").unwrap(), 9);
        assert_eq!(read(dir.path(), "s", "window-b").unwrap(), 0);
        assert_eq!(read(dir.path(), "other", "window-a").unwrap(), 0);
    }

    #[test]
    fn expired_viewers_are_removed_when_another_window_marks_the_conversation_read() {
        let dir = tempfile::tempdir().unwrap();
        mark_at(dir.path(), "s", "old", 7, 100).unwrap();
        mark_at(dir.path(), "s", "new", 11, 100 + RETAIN + 1).unwrap();
        assert_eq!(
            read_at(dir.path(), "s", "old", 100 + RETAIN + 1).unwrap(),
            0
        );
        assert_eq!(
            read_at(dir.path(), "s", "new", 100 + RETAIN + 1).unwrap(),
            11
        );
        assert_eq!(markers(dir.path(), "s").unwrap().len(), 1);
    }

    #[test]
    fn concurrent_windows_keep_both_read_markers() {
        let dir = tempfile::tempdir().unwrap();
        let threads: Vec<_> = (0..12)
            .map(|n| {
                let path = dir.path().to_path_buf();
                std::thread::spawn(move || mark(&path, "s", &format!("window-{n}"), n).unwrap())
            })
            .collect();
        for thread in threads {
            thread.join().unwrap();
        }
        for n in 0..12 {
            assert_eq!(read(dir.path(), "s", &format!("window-{n}")).unwrap(), n);
        }
    }
}
