//! A local owner maps old identities before any destination history is written.
use adroit_delegation::imports::Report;
use std::path::Path;

pub(super) fn import(state: &Path, source: &Path, mapping: &Path) -> Result<Report, String> {
    use std::io::Read;
    const LIMIT: usize = 1024 * 1024;
    let mut bytes = Vec::new();
    std::fs::File::open(mapping)
        .map_err(|error| error.to_string())?
        .take((LIMIT + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| error.to_string())?;
    if bytes.len() > LIMIT {
        return Err("the correspondence import map is too large".into());
    }
    let mut plan: adroit_delegation::imports::Plan = serde_json::from_slice(&bytes)
        .map_err(|_| "the correspondence import map does not read")?;
    for destination in plan.conversations.values_mut() {
        let code = adroit_sessions::sessions::retained_conversation_code(
            &state.join("sessions"),
            destination,
        )
        .map_err(|_| "a mapped current conversation does not exist")?;
        *destination = code;
    }
    adroit_delegation::Store::open(&state.join("delegation"))
        .map_err(|error| error.to_string())?
        .import_legacy(source, &plan)
        .map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn retained_codes_remain_valid_import_targets_after_launch_cache_cleanup() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(".codes.json"),r#"{"codes":{"ab23":["swept-session"]},"sessions":{"swept-session":"ab23"},"conversations":{}}"#).unwrap();
        for selector in ["swept-session", "ab23"] {
            assert_eq!(
                adroit_sessions::sessions::retained_conversation_code(dir.path(), selector)
                    .unwrap(),
                "ab23"
            );
        }
        assert!(
            adroit_sessions::sessions::retained_conversation_code(dir.path(), "unknown").is_err()
        );
        assert!(!dir.path().join("swept-session.json").exists());
    }
    #[test]
    fn unknown_current_identities_are_refused_before_opening_a_source_or_store() {
        let dir = tempfile::tempdir().unwrap();
        let state = dir.path().join("state");
        std::fs::create_dir_all(state.join("sessions")).unwrap();
        let map = dir.path().join("map.json");
        std::fs::write(
            &map,
            r#"{"source":"old-adroit","conversations":{"ab23":"missing-current-session"}}"#,
        )
        .unwrap();
        let source = dir.path().join("must-not-be-created.sqlite3");
        let error = import(&state, &source, &map).unwrap_err();
        assert!(error.contains("current conversation"), "{error}");
        assert!(!source.exists());
        assert!(!state.join("delegation").exists());
    }
}
