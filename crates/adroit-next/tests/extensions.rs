//! Adroit's own extensions as the program runs them: started by the server,
//! and shown to a window on the work stream.

mod common;

use std::path::Path;
use std::process::{Child, Command};
use std::time::Duration;

use adroit_link::{Identity, byte_stream, connect, local};
use adroit_protocol::extension::{ClientKind, Contribution, Subject, View};
use adroit_protocol::file::{FileReply, FileRequest};
use adroit_protocol::sessions::{SessionsReply, SessionsRequest};
use adroit_protocol::work::{
    FileChange, Look, RepositorySight, Shown, Sight, WorkChange, WorkMessage,
};
use tokio::net::UnixStream;

/// A child process killed when the test ends, however it ends.
struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn serve(state: &Path, settings: &Path) -> Running {
    Running(
        Command::new(env!("CARGO_BIN_EXE_adroit-next"))
            .args(["serve", "--no-listen", "--no-listen-web", "--state"])
            .arg(state)
            .arg("--settings")
            .arg(settings)
            .spawn()
            .unwrap(),
    )
}

async fn link(state: &Path) -> adroit_link::Connection {
    let socket = state.join(local::SOCKET_FILE);
    let mut stream = None;
    for _ in 0..250 {
        if let Ok(connected) = UnixStream::connect(&socket).await {
            stream = Some(connected);
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let (read, write) = byte_stream(stream.expect("the server listens"));
    connect(
        read,
        write,
        &Identity::generate(),
        local::server_in(state).unwrap(),
    )
    .await
    .unwrap()
}

async fn changes(stream: &mut adroit_link::Stream) -> Vec<WorkChange> {
    let message = tokio::time::timeout(Duration::from_secs(15), stream.recv())
        .await
        .expect("the work stream said something in time")
        .unwrap()
        .expect("the work stream stays open");
    let WorkMessage::Patch { changes } = serde_json::from_slice(&message).unwrap();
    changes
}

#[tokio::test]
async fn a_window_looking_at_the_machine_is_shown_processor_memory_storage_and_graphics() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        "[extensions.\"adroit.usage-limits\"]\nenabled = false\n",
    )
    .unwrap();
    let _server = serve(&state, &settings);
    let connection = link(&state).await;
    let mut work = connection.open("work").unwrap();

    let sight = Sight {
        subjects: [Subject::Machine].into(),
        client: Some(ClientKind::new("web")),
        ..Sight::default()
    };
    work.send(serde_json::to_vec(&sight).unwrap())
        .await
        .unwrap();

    let told = changes(&mut work).await;
    let [
        WorkChange::Added {
            extension,
            subject,
            contributions,
        },
    ] = told.as_slice()
    else {
        panic!("not what adroit.resources adds");
    };
    assert_eq!(extension, "adroit.resources");
    assert_eq!(subject, &Subject::Machine);
    let meters: Vec<&str> = contributions
        .iter()
        .map(|contribution| match contribution {
            Contribution::Status { id, .. }
            | Contribution::Details { id, .. }
            | Contribution::Command { id, .. } => id.as_str(),
        })
        .collect();
    assert_eq!(meters, ["cpu", "memory", "storage", "gpu"]);
    let storage = contributions
        .iter()
        .find_map(|contribution| match contribution {
            Contribution::Status {
                id,
                text,
                level,
                note,
                ..
            } if id == "storage" => Some((text, level, note)),
            _ => None,
        })
        .unwrap();
    if let Some(used) = storage.1 {
        assert!((0.0..=1.0).contains(used));
        assert!(storage.0.ends_with('%'));
        assert!(storage.2.as_ref().unwrap().contains(" GB of "));
    } else {
        assert_eq!(storage.0, "Unavailable");
        assert!(storage.2.as_ref().is_some_and(|note| !note.is_empty()));
    }
    let graphics = contributions
        .iter()
        .find_map(|contribution| match contribution {
            Contribution::Status {
                id, text, level, ..
            } if id == "gpu" => Some((text, level)),
            _ => None,
        })
        .unwrap();
    if let Some(used) = graphics.1 {
        assert!((0.0..=1.0).contains(used));
        assert!(graphics.0.ends_with('%'));
    } else {
        assert_eq!(graphics.0, "Unavailable");
    }
}

#[tokio::test]
async fn an_extension_the_settings_turn_off_shows_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        "[extensions.\"adroit.resources\"]\nenabled = false\n[extensions.\"adroit.usage-limits\"]\nenabled = false\n",
    )
    .unwrap();
    let _server = serve(&state, &settings);
    let connection = link(&state).await;
    let mut work = connection.open("work").unwrap();

    let sight = Sight {
        subjects: [Subject::Machine].into(),
        ..Sight::default()
    };
    work.send(serde_json::to_vec(&sight).unwrap())
        .await
        .unwrap();

    let nothing = tokio::time::timeout(Duration::from_secs(3), work.recv()).await;
    assert!(nothing.is_err(), "the window was told {nothing:?}");
}

#[test]
fn a_setting_an_extension_does_not_declare_keeps_the_server_from_starting() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        "[extensions.\"adroit.resources\"]\ncolour = \"red\"\n",
    )
    .unwrap();

    let output = Command::new(env!("CARGO_BIN_EXE_adroit-next"))
        .args(["serve", "--no-listen", "--no-listen-web", "--state"])
        .arg(&state)
        .arg("--settings")
        .arg(&settings)
        .output()
        .unwrap();

    assert!(!output.status.success());
    let said = String::from_utf8_lossy(&output.stderr);
    assert!(
        said.contains("adroit.resources has no setting colour"),
        "{said}"
    );
}

fn git(dir: &Path, args: &[&str]) {
    let status = Command::new("git")
        .args(["-c", "user.name=t", "-c", "user.email=t@t"])
        .args(args)
        .current_dir(dir)
        .stdin(std::process::Stdio::null())
        .status()
        .unwrap();
    assert!(status.success(), "git {args:?}");
}

async fn ask<T: serde::de::DeserializeOwned>(
    connection: &adroit_link::Connection,
    stream: &str,
    request: &impl serde::Serialize,
) -> T {
    let mut stream = connection.open(stream).unwrap();
    stream
        .send(serde_json::to_vec(request).unwrap())
        .await
        .unwrap();
    let reply = tokio::time::timeout(Duration::from_secs(15), stream.recv())
        .await
        .expect("an answer in time")
        .unwrap()
        .expect("the stream stays open");
    serde_json::from_slice(&reply).unwrap()
}

#[tokio::test]
async fn a_repository_looked_into_is_read_by_git_and_follows_what_is_being_worked_on() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let _server = serve(&state, &dir.path().join("no-settings.toml"));
    let connection = link(&state).await;
    let work = dir.path().join("work");
    std::fs::create_dir_all(&work).unwrap();
    git(&work, &["init", "-q", "-b", "main"]);

    let mut stream = connection.open("work").unwrap();
    let sight = Sight {
        repository: Some(RepositorySight {
            path: work.display().to_string(),
            look: Look::Files { rev: None },
        }),
        ..Sight::default()
    };
    stream
        .send(serde_json::to_vec(&sight).unwrap())
        .await
        .unwrap();
    let repository = |changes: Vec<WorkChange>| match changes.as_slice() {
        [
            WorkChange::Repository {
                repository: Some(repository),
            },
        ] => repository.clone(),
        other => panic!("not the repository: {other:?}"),
    };

    let first = repository(changes(&mut stream).await);
    assert_eq!(first.vcs.as_deref(), Some("git"));
    assert_eq!(
        first.shown,
        Shown::Files {
            changes: vec![],
            truncated: false
        }
    );
    std::fs::write(work.join("a.txt"), "a\n").unwrap();
    assert_eq!(
        repository(changes(&mut stream).await).shown,
        Shown::Files {
            changes: vec![FileChange {
                status: "??".into(),
                path: "a.txt".into(),
                from: None,
            }],
            truncated: false,
        }
    );
}

#[tokio::test]
async fn the_files_of_a_folder_s_repository_are_found_on_the_file_stream() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let _server = serve(&state, &dir.path().join("no-settings.toml"));
    let connection = link(&state).await;
    let work = dir.path().join("work");
    std::fs::create_dir_all(work.join("docs")).unwrap();
    git(&work, &["init", "-q", "-b", "main"]);
    std::fs::write(work.join("docs/guide.md"), "# Guide\n").unwrap();

    let reply: FileReply = ask(
        &connection,
        "file",
        &FileRequest::Find {
            path: work.join("docs").display().to_string(),
        },
    )
    .await;

    let FileReply::Found { root, files, .. } = reply else {
        panic!("expected the files found, got {reply:?}");
    };
    assert_eq!(
        std::fs::canonicalize(root).unwrap(),
        std::fs::canonicalize(&work).unwrap()
    );
    assert_eq!(files, ["docs/guide.md"]);
}

#[tokio::test]
async fn a_worktree_made_for_a_session_that_cannot_start_is_taken_back() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let _server = serve(&state, &dir.path().join("no-settings.toml"));
    let connection = link(&state).await;
    let work = dir.path().join("work");
    std::fs::create_dir_all(&work).unwrap();
    git(&work, &["init", "-q", "-b", "main"]);
    git(&work, &["commit", "-q", "--allow-empty", "-m", "first"]);

    let reply: SessionsReply = ask(
        &connection,
        "sessions",
        &SessionsRequest::Start {
            options_cwd: None,
            profile_revision: None,
            config_options: Vec::new(),
            cwd: work.display().to_string(),
            agent: "nobody".into(),
            resume: None,
            worktree: Some("fix".into()),
            from: None,
        },
    )
    .await;

    assert!(matches!(reply, SessionsReply::Refused { .. }), "{reply:?}");
    let listed = Command::new("git")
        .args(["worktree", "list", "--porcelain"])
        .current_dir(&work)
        .output()
        .unwrap();
    let listed = String::from_utf8_lossy(&listed.stdout);
    assert_eq!(listed.matches("worktree ").count(), 1, "{listed}");
}

#[tokio::test]
async fn a_folder_in_no_repository_cannot_have_a_worktree_made() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let _server = serve(&state, &dir.path().join("no-settings.toml"));
    let connection = link(&state).await;
    let work = dir.path().join("work");
    std::fs::create_dir_all(&work).unwrap();

    let reply: SessionsReply = ask(
        &connection,
        "sessions",
        &SessionsRequest::Start {
            options_cwd: None,
            profile_revision: None,
            config_options: Vec::new(),
            cwd: work.display().to_string(),
            agent: "nobody".into(),
            resume: None,
            worktree: Some("fix".into()),
            from: None,
        },
    )
    .await;

    let SessionsReply::Refused { reason } = reply else {
        panic!("expected a refusal, got {reply:?}");
    };
    assert!(reason.contains("no repository"), "{reason}");
}

#[tokio::test]
async fn a_worktree_is_made_of_the_repository_a_linked_folder_leads_to() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let _server = serve(&state, &dir.path().join("no-settings.toml"));
    let connection = link(&state).await;
    let work = dir.path().join("work");
    std::fs::create_dir_all(work.join("src")).unwrap();
    git(&work, &["init", "-q", "-b", "main"]);
    git(&work, &["commit", "-q", "--allow-empty", "-m", "first"]);
    let linked = dir.path().join("linked");
    std::os::unix::fs::symlink(work.join("src"), &linked).unwrap();

    let reply: SessionsReply = ask(
        &connection,
        "sessions",
        &SessionsRequest::Start {
            options_cwd: None,
            profile_revision: None,
            config_options: Vec::new(),
            cwd: linked.display().to_string(),
            agent: "nobody".into(),
            resume: None,
            worktree: Some("fix".into()),
            from: None,
        },
    )
    .await;

    let SessionsReply::Refused { reason } = reply else {
        panic!("expected a refusal, got {reply:?}");
    };
    assert!(!reason.contains("no repository"), "{reason}");
}

/// A stand-in for `gh` in `bin`: the repository has one pull request open
/// and no issue.
fn fake_gh(bin: &Path) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(bin).unwrap();
    let pull = r#"[{"number":12,"title":"Fix the login","url":"https://github.com/o/r/pull/12","author":{"login":"alice"},"isDraft":false,"createdAt":"2026-12-01T00:00:00Z","updatedAt":"2026-12-02T00:00:00Z","labels":[],"assignees":[],"headRefName":"fix","baseRefName":"main","additions":1,"deletions":1,"changedFiles":1,"reviewDecision":"","reviewRequests":[],"statusCheckRollup":[]}]"#;
    let counts =
        r#"{"data":{"repository":{"pullRequests":{"totalCount":1},"issues":{"totalCount":0}}}}"#;
    let script = format!(
        "#!/bin/sh\ncase \"$1 $2\" in\n  'api graphql') echo '{counts}' ;;\n  'pr list') echo '{pull}' ;;\n  'issue list') echo '[]' ;;\n  *) echo \"no $*\" >&2; exit 1 ;;\nesac\n"
    );
    let gh = bin.join("gh");
    std::fs::write(&gh, script).unwrap();
    std::fs::set_permissions(&gh, std::fs::Permissions::from_mode(0o755)).unwrap();
}

#[tokio::test]
async fn a_worktree_on_github_is_shown_what_is_open_there() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let bin = dir.path().join("bin");
    fake_gh(&bin);
    let path = format!(
        "{}:{}",
        bin.display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let _server = Running(
        Command::new(env!("CARGO_BIN_EXE_adroit-next"))
            .args(["serve", "--no-listen", "--no-listen-web", "--state"])
            .arg(&state)
            .arg("--settings")
            .arg(dir.path().join("no-settings.toml"))
            .env("PATH", path)
            .spawn()
            .unwrap(),
    );
    let connection = link(&state).await;
    let work = dir.path().join("work");
    std::fs::create_dir_all(work.join("src")).unwrap();
    git(&work, &["init", "-q", "-b", "main"]);
    git(
        &work,
        &["remote", "add", "origin", "git@github.com:o/r.git"],
    );
    let mut stream = connection.open("work").unwrap();

    let worktree = Subject::Worktree {
        path: work.join("src").display().to_string(),
    };
    let sight = Sight {
        subjects: [worktree.clone()].into(),
        ..Sight::default()
    };
    stream
        .send(serde_json::to_vec(&sight).unwrap())
        .await
        .unwrap();

    let added = loop {
        let told = changes(&mut stream).await;
        if let Some(added) = told.into_iter().find_map(|change| match change {
            WorkChange::Added {
                extension,
                contributions,
                ..
            } if extension == "adroit.github" => Some(contributions),
            _ => None,
        }) {
            break added;
        }
    };
    let Some(Contribution::Status { text, .. }) = added.first() else {
        panic!("{added:?}");
    };
    assert_eq!(text, "1 pull request, 0 issues on o/r");
    let pulls = added.iter().find_map(|contribution| match contribution {
        Contribution::Details { id, view, .. } if id == "pulls" => Some(view),
        _ => None,
    });
    let Some(View::Tree { items }) = pulls else {
        panic!("{added:?}");
    };
    assert_eq!(items[0].label, "#12 Fix the login");
}
