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
            None => self.fresh(|_| Ok(false))?,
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

    /// A code never given here that `taken` does not claim either.
    fn fresh(&self, taken: impl Fn(&str) -> io::Result<bool>) -> io::Result<String> {
        for _ in 0..1024 {
            let bytes = Sha256::digest(uuid::Uuid::now_v7().as_bytes());
            let code: String = bytes[..4]
                .iter()
                .map(|byte| ALPHABET[usize::from(*byte) % ALPHABET.len()] as char)
                .collect();
            if !self.codes.contains_key(&code) && !taken(&code)? {
                return Ok(code);
            }
        }
        Err(io::Error::other("no session code is left to give"))
    }

    fn keys_of(&self, code: &str) -> Vec<String> {
        self.conversations
            .iter()
            .filter(|(_, given)| *given == code)
            .map(|(key, _)| key.clone())
            .collect()
    }
}

/// What a conversation moving from one sessions folder to another goes on
/// under there.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub(crate) struct Carried {
    /// Its code where it comes from.
    pub(crate) code: String,
    /// Its code where it goes, reserved there.
    pub(crate) to: String,
    /// The keys its agent's own records are known by.
    pub(crate) keys: Vec<String>,
    /// Whether a later session of it went on where it goes, whose plan is
    /// kept there and which its code goes on naming.
    #[serde(default)]
    pub(crate) behind: bool,
}

/// Reserves in `to` the code the conversation `code` of `from` goes on
/// under there: the one `to` gave the same agent record before, else its
/// own unless `to` gave that already or `taken` claims it, else a fresh one.
/// `latest` is the last of its sessions to have started that moves.
pub(crate) fn reserve(
    from: &Path,
    to: &Path,
    code: &str,
    taken: impl Fn(&str) -> io::Result<bool>,
    latest: &str,
) -> io::Result<Carried> {
    let keys = {
        let _lock = lock(from)?;
        read(from)?.keys_of(code)
    };
    let _lock = lock(to)?;
    let mut registry = read(to)?;
    let known = keys
        .iter()
        .find_map(|key| registry.conversations.get(key))
        .cloned();
    let carried = match known {
        Some(known) => known,
        None if !registry.codes.contains_key(code) && !taken(code)? => code.to_string(),
        None => registry.fresh(&taken)?,
    };
    // Session ids sort as the sessions started.
    let behind = registry
        .codes
        .get(&carried)
        .and_then(|ids| ids.iter().max())
        .is_some_and(|newest| newest.as_str() > latest);
    if !registry.codes.contains_key(&carried) {
        registry.codes.insert(carried.clone(), Vec::new());
        write(to, &registry)?;
    }
    Ok(Carried {
        code: code.into(),
        to: carried,
        keys,
        behind,
    })
}

/// Keeps in `dir` that the session `id` arrived in the conversation
/// `carried` names, in its place among those there by when it started.
pub(crate) fn take_in(dir: &Path, id: &str, carried: &Carried) -> io::Result<()> {
    let _lock = lock(dir)?;
    let mut registry = read(dir)?;
    let mut changed = false;
    if registry.sessions.get(id) != Some(&carried.to) {
        if let Some(previous) = registry.sessions.insert(id.into(), carried.to.clone())
            && let Some(ids) = registry.codes.get_mut(&previous)
        {
            ids.retain(|known| known != id);
        }
        changed = true;
    }
    let ids = registry.codes.entry(carried.to.clone()).or_default();
    if !ids.iter().any(|known| known == id) {
        let at = ids.partition_point(|known| known.as_str() < id);
        ids.insert(at, id.into());
        changed = true;
    }
    for key in &carried.keys {
        changed |= registry
            .conversations
            .insert(key.clone(), carried.to.clone())
            .as_ref()
            != Some(&carried.to);
    }
    if changed {
        write(dir, &registry)?;
    }
    Ok(())
}

/// Lets the session `id` of the conversation `carried` go from `dir`; its
/// code stays kept, so it is never given here again.
pub(crate) fn let_go(dir: &Path, id: &str, carried: &Carried) -> io::Result<()> {
    let _lock = lock(dir)?;
    let mut registry = read(dir)?;
    let mut changed = false;
    if let Some(code) = registry.sessions.remove(id) {
        if let Some(ids) = registry.codes.get_mut(&code) {
            ids.retain(|known| known != id);
        }
        changed = true;
    }
    for key in &carried.keys {
        if registry.conversations.get(key) == Some(&carried.code) {
            registry.conversations.remove(key);
            changed = true;
        }
    }
    if changed {
        write(dir, &registry)?;
    }
    Ok(())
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
