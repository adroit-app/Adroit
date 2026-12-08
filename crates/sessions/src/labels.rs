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

pub(crate) fn rename(dir: &Path, id: &str, asked: &str) -> Result<(), String> {
    let asked = asked.trim();
    if asked.chars().count() > 256 || asked.chars().any(char::is_control) {
        return Err("a session name must be one line of at most 256 characters".into());
    }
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
    let manual = std::fs::read(dir.join(format!("{from}.name.json")))
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Label>(&bytes).ok())
        .is_some_and(|label| label.manual);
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
}
