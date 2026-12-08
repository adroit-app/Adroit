//! Durable handshake and titles, retained beside the conversation log.

use serde_json::Value;
use std::io;
use std::path::Path;

pub(crate) fn write(path: &Path, metadata: &impl serde::Serialize) -> io::Result<()> {
    let mut file = tempfile::NamedTempFile::new_in(path.parent().unwrap_or(Path::new(".")))?;
    serde_json::to_writer(&mut file, metadata)?;
    file.as_file().sync_all()?;
    file.persist(path).map_err(|error| error.error)?;
    Ok(())
}

pub(crate) fn write_durable(path: &Path, metadata: &impl serde::Serialize) -> io::Result<()> {
    write(path, metadata)?;
    std::fs::File::open(
        path.parent()
            .filter(|parent| !parent.as_os_str().is_empty())
            .unwrap_or(Path::new(".")),
    )?
    .sync_all()
}

pub(crate) fn remember_title(path: &Path, message: &Value) -> io::Result<()> {
    let update = &message["params"]["update"];
    if message["method"] != "session/update" || update["sessionUpdate"] != "session_info_update" {
        return Ok(());
    }
    let Some(title) = update["title"].as_str() else {
        return Ok(());
    };
    let mut metadata: Value = serde_json::from_slice(&std::fs::read(path)?)?;
    if message["params"]["sessionId"] != metadata["hello"]["session"] {
        return Ok(());
    }
    let title: String = title
        .chars()
        .map(|character| {
            if character.is_whitespace() {
                ' '
            } else {
                character
            }
        })
        .filter(|character| !character.is_control())
        .take(256)
        .collect();
    metadata["title"] = title.trim().into();
    metadata["title_revision"] = metadata["title_revision"]
        .as_u64()
        .unwrap_or(0)
        .saturating_add(1)
        .into();
    write(path, &metadata)
}

pub(crate) fn remember_activity(
    path: &Path,
    activity: &adroit_protocol::sessions::SessionActivity,
) -> io::Result<()> {
    let mut metadata: Value = serde_json::from_slice(&std::fs::read(path)?)?;
    let activity = serde_json::to_value(activity)?;
    if metadata["activity"] != activity {
        metadata["activity"] = activity;
        write(path, &metadata)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn a_child_session_cannot_name_the_session_that_owns_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.host.json");
        write(&path, &json!({"hello":{"session":"s"},"title":"Parent"})).unwrap();
        remember_title(
            &path,
            &json!({"method":"session/update","params":{"sessionId":"child", "update":{
                "sessionUpdate":"session_info_update","title":"Child"
            }}}),
        )
        .unwrap();
        let metadata: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(metadata["title"], "Parent");
    }

    #[test]
    fn only_an_acp_session_title_updates_the_saved_handshake_and_its_revision() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("s.host.json");
        write(&path, &json!({"hello":{"session":"s"}})).unwrap();
        for revision in 1..=2 {
            remember_title(
                &path,
                &json!({"method":"session/update","params":{"sessionId":"s","update":{
                    "sessionUpdate":"session_info_update","title":"Fix the login"
                }}}),
            )
            .unwrap();
            let metadata: Value = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
            assert_eq!(metadata["hello"]["session"], "s");
            assert_eq!(metadata["title"], "Fix the login");
            assert_eq!(metadata["title_revision"], revision);
        }
        remember_title(
            &path,
            &json!({"method":"session/update","params":{"sessionId":"s","update":{
                "sessionUpdate":"tool_call","title":"Read a file"
            }}}),
        )
        .unwrap();
        let metadata: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
        assert_eq!(metadata["title"], "Fix the login");
    }
}
