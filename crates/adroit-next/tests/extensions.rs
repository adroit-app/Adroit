//! Adroit's own extensions as the program runs them: started by the server,
//! and shown to a window on the work stream.

mod common;

use std::path::Path;
use std::process::{Child, Command};
use std::time::Duration;

use adroit_link::{Identity, byte_stream, connect, local};
use adroit_protocol::editing::{EditingReply, EditingRequest};
use adroit_protocol::extension::{
    ClientKind, CommandReply, CommandRequest, Configured, Contribution, Runs, SettingsReply,
    SettingsRequest, Subject, View,
};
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
async fn a_window_looking_at_the_machine_is_shown_processor_graphics_memory_and_storage() {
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
    assert_eq!(meters, ["cpu", "gpu", "memory", "storage"]);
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
        assert!(storage.2.as_ref().unwrap().contains(" / "));
    } else {
        assert_eq!(storage.0, "N/A");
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
        assert_eq!(graphics.0, "N/A");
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

async fn change(connection: &adroit_link::Connection, request: SettingsRequest) {
    let reply: SettingsReply = ask(connection, "settings", &request).await;
    assert_eq!(reply, SettingsReply::Set, "{request:?}");
}

/// The extension `id` as the settings list it, if they do.
async fn listed(connection: &adroit_link::Connection, id: &str) -> Option<Configured> {
    match ask(connection, "settings", &SettingsRequest::List).await {
        SettingsReply::Listed { extensions } => extensions.into_iter().find(|one| one.id == id),
        other => panic!("expected the extensions, got {other:?}"),
    }
}

/// What `extension` next adds about what `work` looks at.
async fn adds(work: &mut adroit_link::Stream, extension: &str) -> Vec<Contribution> {
    loop {
        for change in changes(work).await {
            if let WorkChange::Added {
                extension: of,
                contributions,
                ..
            } = change
                && of == extension
            {
                return contributions;
            }
        }
    }
}

#[tokio::test]
async fn one_turned_off_shows_nothing_until_it_is_turned_on_again() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let settings = dir.path().join("settings.toml");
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
    let turn = |on| SettingsRequest::Enable {
        extension: "adroit.resources".into(),
        on,
    };
    assert!(!adds(&mut work, "adroit.resources").await.is_empty());

    change(&connection, turn(false)).await;
    while !adds(&mut work, "adroit.resources").await.is_empty() {}
    let off = listed(&connection, "adroit.resources").await.unwrap();
    assert!(!off.enabled && off.builtin, "{off:?}");
    assert!(
        std::fs::read_to_string(&settings)
            .unwrap()
            .contains("enabled = false")
    );

    change(&connection, turn(true)).await;
    assert!(!adds(&mut work, "adroit.resources").await.is_empty());
}

#[tokio::test]
async fn one_installed_from_a_folder_runs_at_once_and_ends_when_uninstalled() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let folder = dir.path().join("load");
    std::fs::create_dir(&folder).unwrap();
    std::fs::write(
        folder.join("extension.toml"),
        r#"
id = "me.load"
version = "1.0.0"
name = "Load"
runs = "machine"

[engines]
adroit = "^0.1"

[entry]
command = ["./missing"]
"#,
    )
    .unwrap();
    let _server = serve(&state, &dir.path().join("settings.toml"));
    let connection = link(&state).await;
    let from = folder.display().to_string();

    let inspect = SettingsRequest::Inspect { from: from.clone() };
    let SettingsReply::Inspected { extension } = ask(&connection, "settings", &inspect).await
    else {
        panic!("expected the extension");
    };
    assert_eq!(extension.name.as_deref(), Some("Load"));
    assert_eq!(listed(&connection, "me.load").await, None);

    change(&connection, SettingsRequest::Install { from }).await;
    let problem = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            let one = listed(&connection, "me.load").await.unwrap();
            assert!(one.enabled && !one.builtin);
            if let Some(problem) = one.problem {
                return problem;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("it was run");
    assert!(problem.contains("missing"), "{problem}");

    let uninstall = SettingsRequest::Uninstall {
        extension: "me.load".into(),
    };
    change(&connection, uninstall).await;
    assert_eq!(listed(&connection, "me.load").await, None);
}

#[tokio::test]
async fn an_editor_turned_off_is_offered_no_more() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        "[extensions.\"adroit.other-editor\"]\ncommand = \"/bin/cat\"\n",
    )
    .unwrap();
    let _server = serve(&state, &settings);
    let connection = link(&state).await;
    let offered = async || match ask(&connection, "editing", &EditingRequest::Editors).await {
        EditingReply::Editors { editors } => {
            editors.iter().any(|one| one.id == "adroit.other-editor")
        }
        other => panic!("expected the editors, got {other:?}"),
    };
    let one = listed(&connection, "adroit.other-editor").await.unwrap();
    assert_eq!(one.runs, Runs::Window);
    assert!(offered().await);

    let turn = |on| SettingsRequest::Enable {
        extension: "adroit.other-editor".into(),
        on,
    };
    change(&connection, turn(false)).await;
    assert!(!offered().await);
    change(&connection, turn(true)).await;
    assert!(offered().await);

    let missing = SettingsRequest::Set {
        extension: "adroit.other-editor".into(),
        key: "command".into(),
        value: serde_json::json!("/nowhere/scribe"),
    };
    change(&connection, missing).await;
    assert!(!offered().await);
    let one = listed(&connection, "adroit.other-editor").await.unwrap();
    assert!(
        one.problem
            .as_ref()
            .is_some_and(|why| why.contains("/nowhere/scribe")),
        "{one:?}"
    );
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
        .args(["-c", "commit.gpgsign=false"])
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
        ] => (**repository).clone(),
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

/// A stand-in for `gh` in `bin`: the repository has one pull request open,
/// called `title`, and no issue. It answers once `bin` holds no file `hold`.
fn fake_gh(bin: &Path, title: &str) {
    use std::os::unix::fs::PermissionsExt;
    std::fs::create_dir_all(bin).unwrap();
    let pull = r#"[{"number":12,"title":"TITLE","url":"https://github.com/o/r/pull/12","author":{"login":"alice"},"isDraft":false,"createdAt":"2026-12-01T00:00:00Z","updatedAt":"2026-12-02T00:00:00Z","labels":[],"assignees":[],"headRefName":"fix","baseRefName":"main","additions":1,"deletions":1,"changedFiles":1,"reviewDecision":"","reviewRequests":[],"statusCheckRollup":[]}]"#.replace("TITLE", title);
    let counts =
        r#"{"data":{"repository":{"pullRequests":{"totalCount":1},"issues":{"totalCount":0}}}}"#;
    let script = format!(
        "#!/bin/sh\nwhile [ -e '{}/hold' ]; do sleep 0.05; done\ncase \"$1 $2\" in\n  'api graphql') echo '{counts}' ;;\n  'pr list') echo '{pull}' ;;\n  'issue list') echo '[]' ;;\n  *) echo \"no $*\" >&2; exit 1 ;;\nesac\n",
        bin.display()
    );
    // Put in place whole, as the one there may be running.
    let made = bin.join("gh.new");
    std::fs::write(&made, script).unwrap();
    std::fs::set_permissions(&made, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::rename(&made, bin.join("gh")).unwrap();
}

/// A server whose `gh` is the one in `bin`, and a worktree on GitHub in
/// `dir`.
fn serve_with_gh(dir: &Path, state: &Path, bin: &Path) -> (Running, Subject) {
    let path = format!(
        "{}:{}",
        bin.display(),
        std::env::var("PATH").unwrap_or_default()
    );
    let server = Running(
        Command::new(env!("CARGO_BIN_EXE_adroit-next"))
            .args(["serve", "--no-listen", "--no-listen-web", "--state"])
            .arg(state)
            .arg("--settings")
            .arg(dir.join("no-settings.toml"))
            .env("PATH", path)
            .spawn()
            .unwrap(),
    );
    let work = dir.join("work");
    std::fs::create_dir_all(work.join("src")).unwrap();
    git(&work, &["init", "-q", "-b", "main"]);
    git(
        &work,
        &["remote", "add", "origin", "git@github.com:o/r.git"],
    );
    let worktree = Subject::Worktree {
        path: work.join("src").display().to_string(),
    };
    (server, worktree)
}

/// A work stream looking at `subject`.
async fn looking_at(
    connection: &adroit_link::Connection,
    subject: &Subject,
) -> adroit_link::Stream {
    let stream = connection.open("work").unwrap();
    let sight = Sight {
        subjects: [subject.clone()].into(),
        ..Sight::default()
    };
    stream
        .send(serde_json::to_vec(&sight).unwrap())
        .await
        .unwrap();

    stream
}

/// What the extension `named` adds next.
async fn added_next(stream: &mut adroit_link::Stream, named: &str) -> Vec<Contribution> {
    loop {
        let told = changes(stream).await;
        if let Some(added) = told.into_iter().find_map(|change| match change {
            WorkChange::Added {
                extension,
                contributions,
                ..
            } if extension == named => Some(contributions),
            _ => None,
        }) {
            return added;
        }
    }
}

/// The title of the first pull request `added` lists.
fn first_pull(added: &[Contribution]) -> &str {
    let pulls = added.iter().find_map(|contribution| match contribution {
        Contribution::Details { id, view, .. } if id == "pulls" => Some(view),
        _ => None,
    });
    let Some(View::Tree { items }) = pulls else {
        panic!("{added:?}");
    };
    &items[0].label
}

#[tokio::test]
async fn a_worktree_on_github_is_shown_what_is_open_there() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let bin = dir.path().join("bin");
    fake_gh(&bin, "Fix the login");
    let (_server, worktree) = serve_with_gh(dir.path(), &state, &bin);
    let connection = link(&state).await;

    let mut stream = looking_at(&connection, &worktree).await;

    let added = added_next(&mut stream, "adroit.github").await;
    let Some(Contribution::Status { text, .. }) = added.first() else {
        panic!("{added:?}");
    };
    assert_eq!(text, "1 pull request, 0 issues on o/r");
    assert_eq!(first_pull(&added), "#12 Fix the login");
}

/// Runs the command `refresh` of `extension` about `subject`, and its answer
/// once `hold` is gone, having seen it give none before that.
async fn refreshed_once_released(
    connection: &adroit_link::Connection,
    extension: &str,
    subject: &Subject,
    hold: &Path,
) -> CommandReply {
    let mut command = connection.open("command").unwrap();
    let request = CommandRequest {
        extension: extension.into(),
        id: "refresh".into(),
        subject: subject.clone(),
        argument: serde_json::Value::Null,
    };
    command
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    let early = tokio::time::timeout(Duration::from_secs(1), command.recv()).await;
    assert!(early.is_err(), "answered before it had read: {early:?}");
    std::fs::remove_file(hold).unwrap();
    let reply = tokio::time::timeout(Duration::from_secs(15), command.recv())
        .await
        .expect("an answer in time")
        .unwrap()
        .expect("the stream stays open");
    serde_json::from_slice(&reply).unwrap()
}

const DONE: CommandReply = CommandReply::Done {
    message: None,
    view: None,
    start: None,
};

#[tokio::test]
async fn asking_github_again_is_answered_once_what_it_said_is_shown() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let bin = dir.path().join("bin");
    fake_gh(&bin, "Fix the login");
    let (_server, worktree) = serve_with_gh(dir.path(), &state, &bin);
    let connection = link(&state).await;
    let mut stream = looking_at(&connection, &worktree).await;
    added_next(&mut stream, "adroit.github").await;
    let hold = bin.join("hold");
    std::fs::write(&hold, "").unwrap();
    fake_gh(&bin, "Fix the logout");

    let reply = refreshed_once_released(&connection, "adroit.github", &worktree, &hold).await;

    assert_eq!(reply, DONE);
    let added = added_next(&mut stream, "adroit.github").await;
    assert_eq!(first_pull(&added), "#12 Fix the logout");
}

#[tokio::test]
async fn reading_the_usage_limits_again_is_answered_once_they_are_read() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let hold = dir.path().join("hold");
    let program = dir.path().join("claude");
    std::fs::write(
        &program,
        format!(
            "#!/bin/sh\nwhile [ -e '{}' ]; do sleep 0.05; done\nexit 1\n",
            hold.display()
        ),
    )
    .unwrap();
    std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        format!(
            "[[agents]]\nid = \"claude\"\nkind = \"claude\"\nprogram = \"{}\"\n",
            program.display()
        ),
    )
    .unwrap();
    let _server = serve(&state, &settings);
    let connection = link(&state).await;
    let mut stream = looking_at(&connection, &Subject::Machine).await;
    added_next(&mut stream, "adroit.usage-limits").await;
    std::fs::write(&hold, "").unwrap();

    let reply =
        refreshed_once_released(&connection, "adroit.usage-limits", &Subject::Machine, &hold).await;

    assert_eq!(reply, DONE);
}
