//! What a session's worktree changed.

use super::*;

/// How many commits `changes` lists, the newest first.
const CHANGED_COMMITS: usize = 50;

/// What `dir` changed, as `changes --json` prints it.
fn worktree_changes(dir: &str, changed: Option<&adroit_vcs::Changed>) -> Value {
    let Some(changed) = changed else {
        return json!({"dir": dir, "vcs": null, "base": null, "commits": [], "files": [],
            "added": 0, "removed": 0, "truncated": false});
    };
    let files: Vec<Value> = changed
        .files
        .iter()
        .map(|(change, counts)| {
            json!({
                "status": change.status.trim(),
                "path": change.path,
                "from": change.from,
                "added": counts.map(|(added, _)| added),
                "removed": counts.map(|(_, removed)| removed),
            })
        })
        .collect();
    let sum = |pick: fn(&(u64, u64)) -> u64| -> u64 {
        changed
            .files
            .iter()
            .filter_map(|(_, counts)| counts.as_ref().map(pick))
            .sum()
    };
    json!({
        "dir": dir,
        "vcs": match changed.backend {
            adroit_vcs::Backend::Git => "git",
            adroit_vcs::Backend::Jj => "jj",
        },
        "base": changed.base,
        "commits": changed.commits.iter().map(|commit| json!({
            "id": commit.id,
            "subject": commit.subject,
            "current": commit.current,
            "empty": commit.empty,
            "bookmarks": commit.bookmarks,
        })).collect::<Vec<_>>(),
        "files": files,
        "added": sum(|(added, _)| *added),
        "removed": sum(|(_, removed)| *removed),
        "truncated": changed.cut,
    })
}

pub async fn changes(state: &Path, name: &str, as_json: bool) -> Result<(), Failure> {
    // The changes are read from the worktree itself, which is on the machine
    // the session runs on; its server tells no one what changed.
    if let Some(machine) = crate::machines::elsewhere() {
        return Err(format!("the changes of a session on {machine} are read there").into());
    }
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    let read = adroit_vcs::changed(&session.cwd, CHANGED_COMMITS)
        .await
        .map_err(|error| format!("cannot read what {} changed: {error}", session.cwd))?;
    let shown = worktree_changes(&session.cwd, read.as_ref());
    if as_json {
        print(&shown);
        return Ok(());
    }
    for file in shown["files"].as_array().into_iter().flatten() {
        let counts = match (file["added"].as_u64(), file["removed"].as_u64()) {
            (Some(added), Some(removed)) => format!("+{added} -{removed}"),
            _ => "-".into(),
        };
        println!(
            "{:<2} {}  {counts}",
            file["status"].as_str().unwrap_or_default(),
            file["path"].as_str().unwrap_or_default()
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_changed_is_told_by_file_and_summed() {
        let commit: adroit_vcs::Commit = adroit_vcs::Commit {
            id: "c1".into(),
            short: "c".into(),
            subject: "fix the login".into(),
            when: String::new(),
            node: String::new(),
            parents: Vec::new(),
            current: true,
            empty: false,
            conflict: false,
            landed: false,
            bookmarks: vec!["fix-login".into()],
        };
        let file = |status: &str, path: &str| adroit_vcs::Change {
            status: status.into(),
            path: path.into(),
            from: None,
        };
        let read = adroit_vcs::Changed {
            backend: adroit_vcs::Backend::Git,
            base: "d1c6".into(),
            commits: vec![commit],
            files: vec![
                (file(" M", "src/login.rs"), Some((12, 3))),
                (file("A", "logo.png"), None),
            ],
            cut: false,
        };
        let shown = worktree_changes("/w", Some(&read));
        assert_eq!(shown["vcs"], "git");
        assert_eq!(
            shown["files"][0],
            json!({"status": "M", "path": "src/login.rs", "from": null, "added": 12, "removed": 3})
        );
        assert_eq!(shown["files"][1]["added"], Value::Null);
        assert_eq!(
            (shown["added"].clone(), shown["removed"].clone()),
            (json!(12), json!(3))
        );
        assert_eq!(shown["commits"][0]["bookmarks"], json!(["fix-login"]));
        assert_eq!(worktree_changes("/w", None)["vcs"], Value::Null);
    }
}
