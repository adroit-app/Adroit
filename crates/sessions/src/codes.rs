//! Stable, never-reused conversation codes and their successive hosts.

use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

const ALPHABET: &[u8] = b"23456789abcdefghjkmnpqrstuvwxyz";
#[derive(Default, serde::Serialize, serde::Deserialize)]
struct Registry {
    codes: BTreeMap<String, Vec<String>>,
    sessions: BTreeMap<String, String>,
    conversations: BTreeMap<String, String>,
}

fn valid(code: &str) -> bool {
    code.len() == 4 && code.bytes().all(|byte| ALPHABET.contains(&byte))
}
fn read(dir: &Path) -> io::Result<Registry> {
    match std::fs::read(dir.join(".codes.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(io::Error::other),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Registry::default()),
        Err(error) => Err(error),
    }
}
fn write(dir: &Path, codes: &Registry) -> io::Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut file, codes)?;
    file.as_file().sync_all()?;
    file.persist(dir.join(".codes.json"))
        .map_err(|error| error.error)?;
    Ok(())
}
fn lock(dir: &Path) -> io::Result<std::fs::File> {
    std::fs::create_dir_all(dir)?;
    let file = std::fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .mode(0o600)
        .open(dir.join(".codes.lock"))?;
    file.lock()?;
    Ok(file)
}
pub(crate) fn by_session(dir: &Path) -> io::Result<BTreeMap<String, String>> {
    Ok(read(dir)?.sessions)
}
pub(crate) fn lookup(dir: &Path, id: &str) -> io::Result<Option<String>> {
    Ok(read(dir)?.sessions.get(id).cloned())
}
pub(crate) fn resolve(dir: &Path, code: &str) -> io::Result<Option<String>> {
    if !valid(code) {
        return Ok(None);
    }
    Ok(read(dir)?
        .codes
        .get(code)
        .and_then(|ids| ids.last())
        .cloned())
}
impl Registry {
    fn assign(
        &mut self,
        id: &str,
        from: Option<&str>,
        record: Option<(&str, &str)>,
    ) -> io::Result<(String, bool)> {
        let key = record
            .map(|(agent, session)| hex::encode(Sha256::digest(format!("{agent}\0{session}"))));
        let remembered = key.as_ref().and_then(|key| self.conversations.get(key));
        let existing = self.sessions.get(id);
        let inherited = from.and_then(|from| self.sessions.get(from));
        let code = match remembered.or(existing).or(inherited) {
            Some(code) => code.clone(),
            None => {
                let mut fresh = None;
                for _ in 0..1024 {
                    let bytes = Sha256::digest(uuid::Uuid::now_v7().as_bytes());
                    let code: String = bytes[..4]
                        .iter()
                        .map(|byte| ALPHABET[usize::from(*byte) % ALPHABET.len()] as char)
                        .collect();
                    if !self.codes.contains_key(&code) {
                        fresh = Some(code);
                        break;
                    }
                }
                fresh.ok_or_else(|| io::Error::other("no session code is left to give"))?
            }
        };
        let mut changed = existing != Some(&code);
        if changed {
            if let Some(previous) = self.sessions.insert(id.to_string(), code.clone())
                && let Some(ids) = self.codes.get_mut(&previous)
            {
                ids.retain(|known| known != id);
            }
            self.codes
                .entry(code.clone())
                .or_default()
                .push(id.to_string());
        }
        if let Some(key) = key {
            changed |= self.conversations.insert(key, code.clone()).as_ref() != Some(&code);
        }
        Ok((code, changed))
    }
}
pub(crate) fn assign(dir: &Path, id: &str, from: Option<&str>) -> io::Result<String> {
    assign_record(dir, id, from, None)
}
/// The agent's durable identity is kept even after the cached log is swept.
pub(crate) fn assign_record(
    dir: &Path,
    id: &str,
    from: Option<&str>,
    record: Option<(&str, &str)>,
) -> io::Result<String> {
    let _lock = lock(dir)?;
    let mut registry = read(dir)?;
    let (code, changed) = registry.assign(id, from, record)?;
    if changed {
        write(dir, &registry)?;
    }
    Ok(code)
}
/// Migrates old records together, without rereading the registry for each row.
pub(crate) fn register<'a>(
    dir: &Path,
    records: impl IntoIterator<Item = (&'a str, Option<(&'a str, &'a str)>)>,
) -> io::Result<()> {
    let _lock = lock(dir)?;
    let mut registry = read(dir)?;
    let mut changed = false;
    for (id, record) in records {
        changed |= registry.assign(id, None, record)?.1;
    }
    if changed {
        write(dir, &registry)?;
    }
    Ok(())
}
/// Rolls back a launch that failed, retaining the reserved code itself.
pub(crate) fn failed(dir: &Path, id: &str) -> io::Result<()> {
    let _lock = lock(dir)?;
    let mut registry = read(dir)?;
    if let Some(code) = registry.sessions.remove(id) {
        if let Some(ids) = registry.codes.get_mut(&code) {
            ids.retain(|known| known != id);
        }
        write(dir, &registry)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_survive_reopening_and_continuation_without_being_reissued() {
        let dir = tempfile::tempdir().unwrap();
        let first = assign(dir.path(), "first", None).unwrap();
        assert_eq!(assign(dir.path(), "first", None).unwrap(), first);
        assert_eq!(assign(dir.path(), "second", Some("first")).unwrap(), first);
        assert_eq!(lookup(dir.path(), "first").unwrap(), Some(first.clone()));
        assert_eq!(resolve(dir.path(), &first).unwrap(), Some("second".into()));
        assert_ne!(assign(dir.path(), "third", None).unwrap(), first);
    }

    #[test]
    fn a_conversation_keeps_its_code_after_its_cached_record_is_swept() {
        let dir = tempfile::tempdir().unwrap();
        let code = assign_record(dir.path(), "old", None, Some(("claude", "durable"))).unwrap();
        let other_agent =
            assign_record(dir.path(), "codex", None, Some(("codex", "durable"))).unwrap();
        assert_ne!(code, other_agent);
        assert_eq!(
            assign_record(dir.path(), "new", None, Some(("claude", "durable"))).unwrap(),
            code
        );
        assert_eq!(resolve(dir.path(), &code).unwrap().as_deref(), Some("new"));
    }

    #[test]
    fn account_context_migration_preserves_cached_codes_without_guessing_swept_accounts() {
        let dir = tempfile::tempdir().unwrap();
        let cached = assign_record(dir.path(), "cached", None, Some(("work", "kept"))).unwrap();
        let swept = assign_record(dir.path(), "swept", None, Some(("work", "other"))).unwrap();
        register(
            dir.path(),
            [("cached", Some(("work\0verified-profile", "kept")))],
        )
        .unwrap();
        assert_eq!(
            assign_record(
                dir.path(),
                "continued",
                None,
                Some(("work\0verified-profile", "kept"))
            )
            .unwrap(),
            cached
        );
        let fresh = assign_record(
            dir.path(),
            "new-account-context",
            None,
            Some(("work\0verified-profile", "other")),
        )
        .unwrap();
        assert_ne!(fresh, swept);
        assert_eq!(
            resolve(dir.path(), &swept).unwrap().as_deref(),
            Some("swept")
        );
        assert_eq!(lookup(dir.path(), "swept").unwrap(), Some(swept));
    }

    #[test]
    fn migrating_old_records_and_relisting_them_does_not_redirect_a_live_code_backwards() {
        let dir = tempfile::tempdir().unwrap();
        register(
            dir.path(),
            [
                ("old", Some(("claude", "kept"))),
                ("new", Some(("claude", "kept"))),
            ],
        )
        .unwrap();
        let code = lookup(dir.path(), "old").unwrap().unwrap();
        assert_eq!(lookup(dir.path(), "new").unwrap(), Some(code.clone()));
        register(
            dir.path(),
            [
                ("new", Some(("claude", "kept"))),
                ("old", Some(("claude", "kept"))),
            ],
        )
        .unwrap();
        assert_eq!(resolve(dir.path(), &code).unwrap().as_deref(), Some("new"));
        assign(dir.path(), "failed", Some("new")).unwrap();
        failed(dir.path(), "failed").unwrap();
        assert_eq!(resolve(dir.path(), &code).unwrap().as_deref(), Some("new"));
        assert_eq!(lookup(dir.path(), "failed").unwrap(), None);
    }

    #[test]
    fn concurrent_allocations_are_distinct_and_leave_every_mapping_readable() {
        let dir = tempfile::tempdir().unwrap();
        let threads: Vec<_> = (0..20)
            .map(|n| {
                let path = dir.path().to_path_buf();
                std::thread::spawn(move || assign(&path, &format!("session-{n}"), None).unwrap())
            })
            .collect();
        let codes: std::collections::BTreeSet<_> = threads
            .into_iter()
            .map(|thread| thread.join().unwrap())
            .collect();
        assert_eq!(codes.len(), 20);
        assert!(codes.iter().all(|code| valid(code)));
        assert_eq!(read(dir.path()).unwrap().codes.len(), 20);
    }

    #[test]
    fn a_broken_registry_is_not_replaced_and_no_new_code_is_given() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(".codes.json"), b"torn").unwrap();
        assert!(assign(dir.path(), "s", None).is_err());
        assert_eq!(
            std::fs::read(dir.path().join(".codes.json")).unwrap(),
            b"torn"
        );
    }
}
