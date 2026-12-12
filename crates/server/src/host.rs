//! The `host` stream: the Chat's requests about the session's files,
//! answered where the files are.

use std::path::Path;

use adroit_chat::host::{Request, Services};
use adroit_protocol::host::{HostReply, HostRequest};

/// Answers a path request; refuses every other one.
pub(crate) async fn answer(asked: HostRequest) -> HostReply {
    match served(asked).await {
        Ok(value) => HostReply::Answered { value },
        Err(reason) => HostReply::Refused { reason },
    }
}

async fn served(asked: HostRequest) -> Result<serde_json::Value, String> {
    let request = Request::parse(&asked.command, asked.args).map_err(|error| error.message)?;
    // Matched here rather than left to adroit-chat: the rest open or copy
    // on this machine, for a user who may be at another one, and the crate
    // serves them whenever any build of the workspace turns `window` on.
    match &request {
        Request::CompletePath { root, .. } | Request::FindFiles { root, .. } => absolute(root)?,
        Request::ExistingFiles { .. } => {}
        _ => {
            return Err(format!(
                "{} is answered beside the window, not by the session's machine",
                asked.command
            ));
        }
    }
    // Path requests keep no image, so the cache is never written.
    Services::new(Path::new(""))
        .serve(request, None)
        .await
        .map_err(|error| error.message)
}

/// A folder named as the `file` stream names one: from the root, not from
/// wherever the server happens to run.
fn absolute(root: &Path) -> Result<(), String> {
    if root.is_absolute() {
        Ok(())
    } else {
        Err(format!("{} is not an absolute path", root.display()))
    }
}

#[cfg(test)]
mod tests {
    use serde_json::{Value, json};

    use super::*;

    async fn ask(command: &str, args: Value) -> HostReply {
        answer(HostRequest {
            command: command.into(),
            args,
        })
        .await
    }

    fn refused(reply: &HostReply) -> bool {
        matches!(reply, HostReply::Refused { .. })
    }

    #[tokio::test]
    async fn paths_complete_under_the_folder_as_git_sees_it() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(".gitignore"), "built.ts\n").unwrap();
        std::fs::write(dir.path().join("built.ts"), "").unwrap();
        std::fs::write(dir.path().join("bare.ts"), "").unwrap();

        let reply = ask("complete_path", json!({ "root": dir.path(), "query": "b" })).await;

        let HostReply::Answered { value } = reply else {
            panic!("refused: {reply:?}");
        };
        let offered: Vec<&str> = value
            .as_array()
            .unwrap()
            .iter()
            .map(|item| item["insertText"].as_str().unwrap())
            .collect();
        assert_eq!(offered, ["@bare.ts"]);
    }

    #[tokio::test]
    async fn a_written_path_is_found_under_the_folder_named() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("src")).unwrap();
        std::fs::write(dir.path().join("src/b.ts"), "").unwrap();

        let reply = ask("find_files", json!({ "root": dir.path(), "path": "b.ts" })).await;

        assert_eq!(
            reply,
            HostReply::Answered {
                value: json!([dir.path().join("src/b.ts")]),
            }
        );
    }

    #[tokio::test]
    async fn of_the_paths_asked_after_those_there_are_answered() {
        let dir = tempfile::tempdir().unwrap();
        let there = dir.path().join("there.ts");
        std::fs::write(&there, "").unwrap();
        let gone = dir.path().join("gone.ts");

        let reply = ask("existing_files", json!({ "paths": [there, gone] })).await;

        assert_eq!(
            reply,
            HostReply::Answered {
                value: json!([there]),
            }
        );
    }

    #[tokio::test]
    async fn a_folder_named_relative_to_where_the_server_runs_is_refused() {
        for (command, args) in [
            ("complete_path", json!({ "root": "work", "query": "" })),
            ("find_files", json!({ "root": "work", "path": "a.ts" })),
        ] {
            assert!(refused(&ask(command, args).await), "{command}");
        }
    }

    #[tokio::test]
    async fn nothing_is_opened_or_copied_on_the_machine_for_a_window_away_from_it() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("a.txt");
        std::fs::write(&file, "").unwrap();
        let image = json!({ "data": "AAAA", "mimeType": "image/png" });
        for (command, args) in [
            ("open_location", json!({ "path": file })),
            ("open_link", json!({ "url": "https://example.com" })),
            ("image_open", json!({ "image": image })),
            ("image_reveal", json!({ "image": image })),
            ("pick_images", Value::Null),
            ("image_actions", Value::Null),
            ("copy_text", json!({ "text": "hi" })),
        ] {
            assert!(refused(&ask(command, args).await), "{command}");
        }
    }

    #[tokio::test]
    async fn a_request_adroit_chat_does_not_name_is_refused() {
        assert!(refused(&ask("open_image", json!({})).await));
    }
}
