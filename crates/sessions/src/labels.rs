//! User labels over the titles the host retained from ACP.

use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Serialize, Deserialize)]
struct Label {
    title: String,
    manual: bool,
    at_revision: u64,
}

fn automatic(dir: &Path, id: &str) -> (Option<String>, u64) {
    let metadata = std::fs::read(dir.join(format!("{id}.host.json")))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Value>(&bytes).ok())
        .unwrap_or(Value::Null);
    (
        metadata["title"].as_str().map(str::to_string),
        metadata["title_revision"].as_u64().unwrap_or(0),
    )
}

pub(crate) fn title(dir: &Path, id: &str) -> Option<String> {
    let (automatic, revision) = automatic(dir, id);
    let label = std::fs::read(dir.join(format!("{id}.name.json")))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Label>(&bytes).ok());
    match label {
        Some(label) if label.manual || revision <= label.at_revision => {
            (!label.title.is_empty()).then_some(label.title)
        }
        _ => automatic,
    }
}

/// Whether the name of `id` is one the user gave, which its agent keeps.
pub(crate) fn named_by_user(dir: &Path, id: &str) -> bool {
    std::fs::read(dir.join(format!("{id}.name.json")))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Label>(&bytes).ok())
        .is_some_and(|label| label.manual)
}

pub(crate) fn rename(dir: &Path, id: &str, asked: &str) -> Result<(), String> {
    let asked = asked.trim();
    if asked.chars().count() > 256 || asked.chars().any(char::is_control) {
        return Err("a session name must be one line of at most 256 characters".into());
    }
    let _lock = lock(dir, id)?;
    let label = Label {
        title: if asked.is_empty() {
            title(dir, id).unwrap_or_default()
        } else {
            asked.into()
        },
        manual: !asked.is_empty(),
        at_revision: automatic(dir, id).1,
    };
    write(dir, id, &label).map_err(|error| format!("the session could not be named: {error}"))
}

pub(crate) fn rename_by_agent(dir: &Path, id: &str, asked: &str) -> Result<(), String> {
    let asked = agent_name(asked)?;
    let _lock = lock(dir, id)?;
    let manual = match std::fs::read(dir.join(format!("{id}.name.json"))) {
        Ok(bytes) => {
            serde_json::from_slice::<Label>(&bytes)
                .map_err(|error| format!("the existing session name could not be read: {error}"))?
                .manual
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => false,
        Err(error) => {
            return Err(format!(
                "the existing session name could not be read: {error}"
            ));
        }
    };
    if manual {
        return Err("the user named this session; keep its name".into());
    }
    write(
        dir,
        id,
        &Label {
            title: asked.into(),
            manual: false,
            at_revision: automatic(dir, id).1,
        },
    )
    .map_err(|error| format!("the session could not be named: {error}"))
}

pub(crate) fn agent_name(asked: &str) -> Result<&str, String> {
    let asked = asked.trim();
    if asked.is_empty() || asked.chars().count() > 256 || asked.chars().any(char::is_control) {
        return Err(
            "an agent's session name must be one nonempty line of at most 256 characters".into(),
        );
    }
    Ok(asked)
}

fn lock(dir: &Path, id: &str) -> Result<std::fs::File, String> {
    // User and agent renames must decide who owns the name under the same lock.
    let file = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join(format!("{id}.name.lock")))
        .map_err(|error| error.to_string())?;
    file.lock().map_err(|error| error.to_string())?;
    Ok(file)
}

fn write(dir: &Path, id: &str, label: &Label) -> io::Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut file, label)?;
    file.as_file().sync_all()?;
    file.persist(dir.join(format!("{id}.name.json")))
        .map_err(|error| error.error)?;
    Ok(())
}

pub(crate) fn inherit(dir: &Path, from: &str, to: &str) -> io::Result<()> {
    let Some(title) = title(dir, from) else {
        return Ok(());
    };
    let manual = named_by_user(dir, from);
    write(
        dir,
        to,
        &Label {
            title,
            manual,
            at_revision: 0,
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn agent(dir: &Path, title: &str, revision: u64) {
        std::fs::write(
            dir.join("s.host.json"),
            json!({"title":title,"title_revision":revision}).to_string(),
        )
        .unwrap();
    }

    #[test]
    fn invalid_names_leave_the_previous_name_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        rename(dir.path(), "s", "Kept").unwrap();
        for title in ["bad\nname".to_string(), "x".repeat(257)] {
            assert!(rename(dir.path(), "s", &title).is_err());
            assert_eq!(super::title(dir.path(), "s").as_deref(), Some("Kept"));
        }
    }

    #[test]
    fn a_manual_name_survives_agent_titles_and_clearing_it_waits_for_the_next_title() {
        let dir = tempfile::tempdir().unwrap();
        agent(dir.path(), "Automatic", 1);
        assert_eq!(title(dir.path(), "s").as_deref(), Some("Automatic"));
        rename(dir.path(), "s", "My name").unwrap();
        agent(dir.path(), "Another title", 2);
        assert_eq!(title(dir.path(), "s").as_deref(), Some("My name"));
        rename(dir.path(), "s", "").unwrap();
        assert_eq!(title(dir.path(), "s").as_deref(), Some("My name"));
        agent(dir.path(), "Another title", 3);
        assert_eq!(title(dir.path(), "s").as_deref(), Some("Another title"));
    }
    #[test]
    fn an_agent_can_name_its_work_but_cannot_replace_the_users_name() {
        let dir = tempfile::tempdir().unwrap();
        agent(dir.path(), "Automatic", 1);
        rename_by_agent(dir.path(), "s", "Agent's work").unwrap();
        assert_eq!(title(dir.path(), "s").as_deref(), Some("Agent's work"));
        rename(dir.path(), "s", "User's name").unwrap();
        assert!(rename_by_agent(dir.path(), "s", "Another agent name").is_err());
        assert_eq!(title(dir.path(), "s").as_deref(), Some("User's name"));
        rename(dir.path(), "s", "").unwrap();
        rename_by_agent(dir.path(), "s", "A different goal").unwrap();
        assert_eq!(title(dir.path(), "s").as_deref(), Some("A different goal"));
    }

    #[test]
    fn only_a_name_the_user_gave_counts_as_named_by_the_user() {
        let dir = tempfile::tempdir().unwrap();
        agent(dir.path(), "Automatic", 1);
        assert!(!named_by_user(dir.path(), "s"));
        rename_by_agent(dir.path(), "s", "Agent's work").unwrap();
        assert!(!named_by_user(dir.path(), "s"));
        rename(dir.path(), "s", "User's name").unwrap();
        assert!(named_by_user(dir.path(), "s"));
        inherit(dir.path(), "s", "continued").unwrap();
        assert!(named_by_user(dir.path(), "continued"));
        rename(dir.path(), "s", "").unwrap();
        assert!(!named_by_user(dir.path(), "s"));
    }

    #[test]
    fn agent_names_do_not_become_manual_and_invalid_names_change_nothing() {
        let dir = tempfile::tempdir().unwrap();
        agent(dir.path(), "Automatic", 1);
        rename_by_agent(dir.path(), "s", "Agent's work").unwrap();
        for invalid in ["", " ", "two\nlines"] {
            assert!(rename_by_agent(dir.path(), "s", invalid).is_err());
            assert_eq!(title(dir.path(), "s").as_deref(), Some("Agent's work"));
        }
        agent(dir.path(), "Native renamed it", 2);
        assert_eq!(title(dir.path(), "s").as_deref(), Some("Native renamed it"));
    }

    #[test]
    fn parallel_agent_names_cannot_cross_a_manual_rename() {
        let dir = tempfile::tempdir().unwrap();
        agent(dir.path(), "Automatic", 1);
        let ready = std::sync::Arc::new(std::sync::Barrier::new(2));
        std::thread::scope(|scope| {
            let worker_ready = ready.clone();
            let path = dir.path();
            scope.spawn(move || {
                worker_ready.wait();
                for _ in 0..100 {
                    let _ = rename_by_agent(path, "s", "Agent's work");
                }
            });
            ready.wait();
            rename(dir.path(), "s", "User's name").unwrap();
        });
        assert_eq!(title(dir.path(), "s").as_deref(), Some("User's name"));
    }
    #[test]
    fn an_unreadable_label_is_not_assumed_to_belong_to_the_agent() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.name.json");
        std::fs::write(&path, "{interrupted label").unwrap();
        assert!(rename_by_agent(dir.path(), "s", "Agent's work").is_err());
        assert_eq!(std::fs::read_to_string(path).unwrap(), "{interrupted label");
    }
}
