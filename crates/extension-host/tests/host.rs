use std::path::{Path, PathBuf};
use std::time::Duration;

use adroit_extension::{Manifest, RpcError};
use adroit_extension_host::{Added, AskError, Extension, Host, SetError};
use adroit_protocol::extension::{Contribution, Subject, View};
use serde_json::{Value, json};
use tokio::sync::broadcast;
use tokio::time::timeout;

fn fake(log: &Path, mode: &[String]) -> Extension {
    fake_as("me.fake", 0, log, mode)
}

/// The fake as the extension `id`, providing `echo` at `rank`.
fn fake_as(id: &str, rank: i64, log: &Path, mode: &[String]) -> Extension {
    fake_providing("echo", id, rank, log, mode)
}

/// The fake as the extension `id`, providing `kind` at `rank`.
fn fake_providing(kind: &str, id: &str, rank: i64, log: &Path, mode: &[String]) -> Extension {
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fake-extension.pl");
    let mut command = vec![
        "perl".to_string(),
        script.display().to_string(),
        format!("log={}", log.display()),
    ];
    command.extend(mode.iter().cloned());
    let permissions: Vec<&str> = [("permitted", "vcs"), ("permitted-agents", "agents")]
        .into_iter()
        .filter(|(given, _)| mode.iter().any(|one| one == given))
        .map(|(_, permission)| permission)
        .collect();
    let manifest = format!(
        r#"
id = "{id}"
version = "1.0.0"
runs = "machine"
permissions = {permissions:?}

[engines]
adroit = "^0.1"

[entry]
command = {command:?}

[[contributes.status]]
id = "load"
title = "Load"
subjects = ["machine", "session"]

[[contributes.commands]]
id = "refresh"
title = "Read again"
subjects = ["machine"]

[[contributes.providers]]
kind = "{kind}"
rank = {rank}

[[contributes.settings]]
key = "unit"
title = "Unit"
type = "choice"
of = ["GB", "GiB"]
default = "GB"
"#
    );
    let manifest = Manifest::parse(&manifest, false).unwrap();
    let settings = manifest.settings(&Default::default()).unwrap();
    Extension { manifest, settings }
}

async fn next(changes: &mut broadcast::Receiver<Added>) -> Added {
    timeout(Duration::from_secs(10), changes.recv())
        .await
        .expect("a change in time")
        .expect("the host is running")
}

fn load() -> Vec<Contribution> {
    vec![Contribution::Status {
        id: "load".into(),
        title: Some("Load".into()),
        text: "busy".into(),
        level: None,
        tone: None,
        note: None,
        icon: None,
    }]
}

fn told(log: &Path) -> Vec<String> {
    std::fs::read_to_string(log)
        .unwrap_or_default()
        .lines()
        .map(str::to_string)
        .collect()
}

struct Dir(tempfile::TempDir);

#[tokio::test]
async fn repository_search_takes_the_first_handler_and_leaves_other_hints_out() {
    let dir = Dir::new();
    let hint = json!({"handled":false,"choices":[{"kind":"query","title":"Other","query":"other:"}],"truncated":false});
    let owner = json!({"handled":true,"choices":[{"kind":"query","title":"Team","query":"service:Team/"}],"truncated":false});
    std::fs::write(dir.at("hint.json"), hint.to_string()).unwrap();
    std::fs::write(dir.at("owner.json"), owner.to_string()).unwrap();
    let kind = adroit_extension::repositories::KIND;
    let host = Host::start([
        fake_providing(
            kind,
            "me.hint",
            10,
            &dir.at("hint.log"),
            &[format!("choices={}", dir.at("hint.json").display())],
        ),
        fake_providing(
            kind,
            "me.owner",
            5,
            &dir.at("owner.log"),
            &[format!("choices={}", dir.at("owner.json").display())],
        ),
        fake_providing(kind, "me.unused", 0, &dir.at("unused.log"), &[]),
    ]);
    let found = host.repository_choices("service:").await;
    assert_eq!(serde_json::to_value(found).unwrap(), owner);
    assert!(
        !told(&dir.at("unused.log"))
            .iter()
            .any(|line| line.contains("\"method\":\"provide\""))
    );
    host.shutdown().await;
}

#[tokio::test]
async fn a_refused_repository_search_keeps_other_choices_and_does_not_claim_the_query() {
    let dir = Dir::new();
    let hint = json!({"handled":false,"choices":[{"kind":"query","title":"Other","query":"other:"}],"truncated":false});
    std::fs::write(dir.at("hint.json"), hint.to_string()).unwrap();
    let kind = adroit_extension::repositories::KIND;
    let host = Host::start([
        fake_providing(
            kind,
            "me.refused",
            10,
            &dir.at("refused.log"),
            &["refuse".into()],
        ),
        fake_providing(
            kind,
            "me.hint",
            0,
            &dir.at("hint.log"),
            &[format!("choices={}", dir.at("hint.json").display())],
        ),
    ]);
    let found = host.repository_choices("local").await;
    assert!(!found.handled);
    assert_eq!(
        serde_json::to_value(found.choices).unwrap(),
        hint["choices"]
    );
    assert!(found.problem.is_some());
    host.shutdown().await;
}

impl Dir {
    fn new() -> Self {
        Self(tempfile::tempdir().unwrap())
    }

    fn at(&self, name: &str) -> PathBuf {
        self.0.path().join(name)
    }
}

#[tokio::test]
async fn what_an_extension_adds_about_a_watched_subject_reaches_the_subscribers() {
    let dir = Dir::new();
    let host = Host::start([fake(&dir.at("log"), &[])]);
    let (now, mut changes) = host.subscribe();
    assert_eq!(now, vec![]);

    host.watch(&Subject::Machine);

    assert_eq!(
        next(&mut changes).await,
        Added {
            extension: "me.fake".into(),
            subject: Subject::Machine,
            contributions: load(),
        }
    );
    assert_eq!(host.subscribe().0.len(), 1);
    host.shutdown().await;
}

#[tokio::test]
async fn an_extension_added_to_a_running_host_is_told_what_is_already_watched() {
    let dir = Dir::new();
    let host = Host::start([]);
    let (_, mut changes) = host.subscribe();
    host.watch(&Subject::Machine);

    host.add(fake(&dir.at("log"), &[])).await;

    let added = next(&mut changes).await;
    assert_eq!(added.contributions, load());
    assert_eq!(host.providers("echo"), ["me.fake"]);
    host.shutdown().await;
}

#[tokio::test]
async fn an_extension_removed_ends_and_what_it_added_is_taken_away() {
    let dir = Dir::new();
    let host = Host::start([fake(&dir.at("log"), &[])]);
    let (_, mut changes) = host.subscribe();
    host.watch(&Subject::Machine);
    assert_eq!(next(&mut changes).await.contributions, load());

    host.remove("me.fake").await;

    assert_eq!(next(&mut changes).await.contributions, []);
    assert!(told(&dir.at("log")).iter().any(|line| line == "exit"));
    assert_eq!(host.providers("echo"), Vec::<String>::new());
    assert!(host.configured().is_empty());
    let asked = host.provide("me.fake", "echo", json!({})).await;
    assert!(matches!(asked, Err(AskError::NotProvided { .. })));
    host.shutdown().await;
}

#[tokio::test]
async fn why_an_extension_cannot_be_run_is_told_until_it_is_removed() {
    let dir = Dir::new();
    let mut gone = fake(&dir.at("log"), &[]);
    gone.manifest.entry.command = vec!["/nowhere/load".into()];
    let host = Host::start([gone, fake_as("me.works", 0, &dir.at("works.log"), &[])]);

    let problem = timeout(Duration::from_secs(10), async {
        loop {
            if let Some(problem) = host.problem("me.fake") {
                return problem;
            }
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();

    assert!(problem.contains("/nowhere/load"), "{problem}");
    assert_eq!(host.problem("me.works"), None);
    host.remove("me.fake").await;
    assert_eq!(host.problem("me.fake"), None);
    host.shutdown().await;
}

#[tokio::test]
async fn an_extension_added_again_runs_once() {
    let dir = Dir::new();
    let host = Host::start([fake(&dir.at("first.log"), &[])]);
    host.watch(&Subject::Machine);

    host.add(fake(&dir.at("second.log"), &[])).await;

    assert_eq!(host.configured().len(), 1);
    assert_eq!(host.providers("echo"), ["me.fake"]);
    let answer = host.provide("me.fake", "echo", json!({"n": 1})).await;
    assert!(answer.is_ok(), "{answer:?}");
    host.shutdown().await;
}

#[tokio::test]
async fn only_what_is_declared_about_a_watched_subject_is_kept() {
    let dir = Dir::new();
    let host = Host::start([fake(&dir.at("log"), &["stray".into()])]);
    let (_, mut changes) = host.subscribe();

    host.watch(&Subject::Machine);

    let added = next(&mut changes).await;
    assert_eq!(added.subject, Subject::Machine);
    assert_eq!(added.contributions, load());
    host.shutdown().await;
}

#[tokio::test]
async fn a_subject_two_windows_watch_is_told_once_and_kept_until_both_let_go() {
    let dir = Dir::new();
    let log = dir.at("log");
    let host = Host::start([fake(&log, &[])]);
    let (_, mut changes) = host.subscribe();

    host.watch(&Subject::Machine);
    host.watch(&Subject::Machine);
    next(&mut changes).await;
    host.unwatch(&Subject::Machine);
    assert_eq!(host.subscribe().0.len(), 1);
    host.unwatch(&Subject::Machine);

    assert_eq!(next(&mut changes).await.contributions, vec![]);
    host.shutdown().await;
    assert_eq!(
        told(&log),
        ["initialize", "watch", "unwatch", "shutdown", "exit"]
    );
}

#[tokio::test]
async fn an_extension_that_ends_is_run_again_and_told_again_what_is_watched() {
    let dir = Dir::new();
    let log = dir.at("log");
    let host = Host::start([fake(&log, &[format!("once={}", dir.at("ended").display())])]);
    let (_, mut changes) = host.subscribe();

    host.watch(&Subject::Machine);

    assert_eq!(next(&mut changes).await.contributions, load());
    assert_eq!(next(&mut changes).await.contributions, vec![]);
    assert_eq!(next(&mut changes).await.contributions, load());
    assert!(
        host.problem("me.fake")
            .is_some_and(|why| why.contains("ended by itself"))
    );
    host.shutdown().await;
    assert_eq!(
        told(&log),
        [
            "initialize",
            "watch",
            "initialize",
            "watch",
            "shutdown",
            "exit"
        ]
    );
}

#[tokio::test]
async fn an_extension_is_known_to_have_ended_even_while_what_it_started_holds_its_output() {
    let dir = Dir::new();
    let host = Host::start([fake(
        &dir.at("log"),
        &[
            format!("once={}", dir.at("ended").display()),
            "orphan".into(),
        ],
    )]);
    let (_, mut changes) = host.subscribe();

    host.watch(&Subject::Machine);

    assert_eq!(next(&mut changes).await.contributions, load());
    assert_eq!(next(&mut changes).await.contributions, vec![]);
    assert_eq!(next(&mut changes).await.contributions, load());
    host.shutdown().await;
}

#[tokio::test]
async fn an_extension_that_does_not_answer_shutdown_is_stopped() {
    let dir = Dir::new();
    let host = Host::start([fake(&dir.at("log"), &["deaf".into()])]);
    host.watch(&Subject::Machine);

    timeout(Duration::from_secs(15), host.shutdown())
        .await
        .expect("the host ends in time");
}

#[tokio::test]
async fn what_an_extension_asks_while_it_is_shutting_down_is_refused() {
    let dir = Dir::new();
    let log = dir.at("log");
    let host = Host::start([fake(&log, &["asking".into()])]);
    host.watch(&Subject::Machine);
    let (_, mut changes) = host.subscribe();
    next(&mut changes).await;

    timeout(Duration::from_secs(4), host.shutdown())
        .await
        .expect("it ends without being stopped");
    assert_eq!(
        told(&log),
        ["initialize", "watch", "shutdown", "refused", "exit"]
    );
}

#[tokio::test]
async fn an_extension_that_says_much_while_it_is_told_much_is_heard_out() {
    let dir = Dir::new();
    let host = Host::start([fake(&dir.at("log"), &["big=200000".into()])]);
    let (_, mut changes) = host.subscribe();
    let sessions: Vec<Subject> = (0..8)
        .map(|n| Subject::Session {
            id: format!("s{n}"),
        })
        .collect();

    for session in &sessions {
        host.watch(session);
    }

    for _ in &sessions {
        assert_eq!(next(&mut changes).await.contributions.len(), 1);
    }
    host.shutdown().await;
}

#[tokio::test]
async fn a_provider_answers_what_the_core_asks_of_it() {
    let dir = Dir::new();
    let host = Host::start([fake(&dir.at("log"), &[])]);

    let answer = host
        .provide("me.fake", "echo", serde_json::json!({"call": "root"}))
        .await;

    assert_eq!(
        answer,
        Ok(serde_json::json!({"provider": "echo", "asked": {"call": "root"}}))
    );
    host.shutdown().await;
}

#[tokio::test]
async fn a_provider_s_refusal_reaches_the_core() {
    let dir = Dir::new();
    let host = Host::start([fake(&dir.at("log"), &["refuse".into()])]);

    let answer = host
        .provide("me.fake", "echo", serde_json::Value::Null)
        .await;

    assert_eq!(
        answer,
        Err(AskError::Refused {
            extension: "me.fake".into(),
            error: RpcError {
                code: -32000,
                message: "not now".into(),
            },
        })
    );
    host.shutdown().await;
}

#[tokio::test]
async fn a_provider_that_ends_before_it_answers_is_not_waited_on() {
    let dir = Dir::new();
    let host = Host::start([fake(&dir.at("log"), &["gone".into()])]);

    let answer = timeout(
        Duration::from_secs(10),
        host.provide("me.fake", "echo", serde_json::Value::Null),
    )
    .await
    .expect("an answer in time");

    assert_eq!(answer, Err(AskError::Ended("me.fake".into())));
    host.shutdown().await;
}

#[tokio::test]
async fn only_an_extension_that_provides_a_kind_is_asked_for_it() {
    let dir = Dir::new();
    let host = Host::start([fake(&dir.at("log"), &[])]);

    assert_eq!(
        host.provide("me.fake", "vcs", serde_json::Value::Null)
            .await,
        Err(AskError::NotProvided {
            extension: "me.fake".into(),
            kind: "vcs".into(),
        })
    );
    assert!(matches!(
        host.provide("me.other", "echo", serde_json::Value::Null)
            .await,
        Err(AskError::NotProvided { .. })
    ));
    assert!(host.providers("vcs").is_empty());
    host.shutdown().await;
}

#[tokio::test]
async fn the_providers_of_a_kind_come_highest_rank_first() {
    let dir = Dir::new();
    let host = Host::start([
        fake_as("me.low", 0, &dir.at("low"), &[]),
        fake_as("me.high", 5, &dir.at("high"), &[]),
        fake_as("me.mid", 0, &dir.at("mid"), &[]),
    ]);

    assert_eq!(host.providers("echo"), ["me.high", "me.low", "me.mid"]);
    host.shutdown().await;
}

#[tokio::test]
async fn a_provider_s_answer_is_heard_though_it_ends_right_after() {
    let dir = Dir::new();

    for _ in 0..5 {
        let host = Host::start([fake(&dir.at("log"), &["last".into()])]);
        let answer = host
            .provide("me.fake", "echo", serde_json::Value::Null)
            .await;
        assert!(answer.is_ok(), "{answer:?}");
        host.shutdown().await;
    }
}

/// A fake provider of version control `id` at `rank`, keeping `root`.
fn keeping(dir: &Dir, id: &str, rank: i64, root: &str) -> Extension {
    fake_providing("vcs", id, rank, &dir.at(id), &[format!("root={root}")])
}

#[tokio::test]
async fn repository_identity_uses_the_known_root_when_a_sessions_subfolder_is_gone() {
    let dir = Dir::new();
    let root = dir.at("repo");
    std::fs::create_dir(&root).unwrap();
    let host = Host::start([keeping(&dir, "me.git", 0, root.to_str().unwrap())]);
    let missing = root.join("removed/task");
    let identity = host.vcs_identity(missing.to_str().unwrap()).await;
    host.shutdown().await;
    assert_eq!(identity.unwrap(), Some(format!("fake:{}", root.display())));
    assert!(!missing.exists());
}

#[tokio::test]
async fn a_folder_is_kept_by_the_provider_of_its_nearest_root() {
    let dir = Dir::new();
    let host = Host::start([
        keeping(&dir, "me.outer", 5, "/w"),
        keeping(&dir, "me.inner", 0, "/w/sub"),
    ]);

    let kept = host.vcs_root("/w/sub/src").await.unwrap();

    assert_eq!(
        (
            kept.provider.as_str(),
            kept.root.as_str(),
            kept.vcs.as_str()
        ),
        ("me.inner", "/w/sub", "fake")
    );
    assert_eq!(host.vcs_root("/w/doc").await.unwrap().provider, "me.outer");
    assert_eq!(host.vcs_root("/elsewhere").await, None);
    host.shutdown().await;
}

#[tokio::test]
async fn of_two_providers_keeping_one_root_the_higher_rank_keeps_it() {
    let dir = Dir::new();
    let host = Host::start([
        keeping(&dir, "me.git", 0, "/w"),
        keeping(&dir, "me.jj", 10, "/w"),
    ]);

    assert_eq!(host.vcs_root("/w").await.unwrap().provider, "me.jj");
    host.shutdown().await;
}

#[tokio::test]
async fn a_provider_that_gives_no_answer_keeps_nothing() {
    let dir = Dir::new();
    let host = Host::start([
        fake_providing("vcs", "me.gone", 10, &dir.at("gone"), &["gone".into()]),
        keeping(&dir, "me.git", 0, "/w"),
    ]);

    assert_eq!(host.vcs_root("/w").await.unwrap().provider, "me.git");
    host.shutdown().await;
}

#[tokio::test]
async fn a_provider_that_does_not_answer_keeps_nothing_after_a_while() {
    let dir = Dir::new();
    let host = Host::start([
        fake_providing("vcs", "me.mute", 10, &dir.at("mute"), &["mute".into()]),
        keeping(&dir, "me.git", 0, "/w"),
    ]);

    let kept = timeout(Duration::from_secs(10), host.vcs_root("/w"))
        .await
        .expect("an answer in time");

    assert_eq!(kept.unwrap().provider, "me.git");
    host.shutdown().await;
}

#[tokio::test]
async fn roots_are_compared_where_their_links_lead() {
    let dir = Dir::new();
    let (outer, inner) = (dir.at("a/b/outer"), dir.at("a/b/outer/inner"));
    std::fs::create_dir_all(&inner).unwrap();
    std::os::unix::fs::symlink(&inner, dir.at("r")).unwrap();
    let linked = dir.at("r").display().to_string();
    let host = Host::start([
        keeping(&dir, "me.outer", 10, &outer.display().to_string()),
        keeping(&dir, "me.inner", 0, &linked),
    ]);

    let kept = host.vcs_root(&linked).await;

    assert_eq!(kept.unwrap().provider, "me.inner");
    host.shutdown().await;
}

#[tokio::test]
async fn a_command_declared_for_the_subject_is_run_and_answered() {
    let dir = Dir::new();
    let host = Host::start([
        fake(&dir.at("log"), &[]),
        fake_as("me.refusing", 0, &dir.at("refusing"), &["refuse".into()]),
    ]);

    let machine = Subject::Machine;
    let ran = host
        .command("me.fake", "refresh", &machine, Value::Null)
        .await;
    let given = host.command("me.fake", "refresh", &machine, json!(7)).await;
    let session = Subject::Session { id: "s".into() };
    let undeclared = host
        .command("me.fake", "refresh", &session, Value::Null)
        .await;
    let unknown = host
        .command("me.fake", "delete", &machine, Value::Null)
        .await;
    let refused = host
        .command("me.refusing", "refresh", &machine, Value::Null)
        .await;

    let ran = ran.unwrap();
    assert_eq!(ran.message.as_deref(), Some("ran refresh"));
    assert_eq!(ran.view, None);
    assert_eq!(given.unwrap().view, Some(View::Text { text: "7".into() }));
    assert!(matches!(undeclared, Err(AskError::NotDeclared { .. })));
    assert!(matches!(unknown, Err(AskError::NotDeclared { .. })));
    assert!(matches!(refused, Err(AskError::Refused { .. })));
    host.shutdown().await;
}

/// The settings each start of the fake was handed, once there are `starts`.
async fn handed(seen: &Path, starts: usize) -> Vec<serde_json::Value> {
    timeout(Duration::from_secs(10), async {
        loop {
            let lines: Vec<serde_json::Value> = std::fs::read_to_string(seen)
                .unwrap_or_default()
                .lines()
                .map(|line| serde_json::from_str(line).unwrap())
                .collect();
            if lines.len() >= starts {
                return lines;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("started in time")
}

#[tokio::test]
async fn a_setting_changed_is_checked_and_the_extension_runs_again_with_it() {
    let dir = Dir::new();
    let seen = dir.at("settings");
    let host = Host::start([fake(
        &dir.at("log"),
        &[format!("settings={}", seen.display())],
    )]);
    handed(&seen, 1).await;

    let kept = std::cell::Cell::new(0);
    let keep = || {
        kept.set(kept.get() + 1);
        Ok(())
    };
    let wrong = host.set("me.fake", "unit", serde_json::json!("TB"), keep);
    let unknown = host.set("me.fake", "colour", serde_json::json!("red"), keep);
    let unkept = host.set("me.fake", "unit", serde_json::json!("GiB"), || {
        Err("read-only".into())
    });
    let set = host.set("me.fake", "unit", serde_json::json!("GiB"), keep);
    let starts = handed(&seen, 2).await;

    assert!(wrong.is_err());
    assert!(unknown.is_err());
    assert_eq!(unkept, Err(SetError::NotKept("read-only".into())));
    assert_eq!(set, Ok(()));
    assert_eq!(kept.get(), 1);
    assert_eq!(starts[0]["unit"], "GB");
    assert_eq!(starts[1]["unit"], "GiB");
    let configured = host.configured();
    assert_eq!(configured[0].0.id, "me.fake");
    assert_eq!(configured[0].1["unit"], "GiB");
    host.shutdown().await;
}

/// What the fake at `log` was answered when it asked its host, once it was.
async fn answered(log: &Path) -> serde_json::Value {
    timeout(Duration::from_secs(10), async {
        loop {
            if let Some(line) = told(log)
                .iter()
                .find_map(|line| line.strip_prefix("answered ").map(str::to_string))
            {
                return serde_json::from_str(&line).unwrap();
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("the fake was answered in time")
}

#[tokio::test]
async fn an_extension_permitted_to_is_told_the_repository_a_folder_lies_in() {
    let dir = Dir::new();
    let asking = |permitted: bool| {
        let mut mode = vec!["repository=/w/src".to_string()];
        if permitted {
            mode.push("permitted".into());
        }
        mode
    };
    let host = Host::start([
        keeping(&dir, "me.vcs", 0, "/w"),
        fake_as("me.asker", 0, &dir.at("asker"), &asking(true)),
        fake_as("me.other", 0, &dir.at("other"), &asking(false)),
    ]);
    host.watch(&Subject::Machine);

    let asked = answered(&dir.at("asker")).await;
    let refused = answered(&dir.at("other")).await;

    assert_eq!(
        asked,
        json!({"result": {"root": "/w", "vcs": "fake", "remotes": [
            {"name": "origin", "url": "git@github.com:me/fake.git"}], "branches": ["fix-login"]}})
    );
    assert!(refused.get("error").is_some(), "{refused}");
    host.shutdown().await;
}

#[tokio::test]
async fn an_extension_permitted_to_is_told_the_machine_s_agents_as_they_are_now() {
    let dir = Dir::new();
    let asking = |permitted: bool| {
        let mut mode = vec!["agents".to_string()];
        if permitted {
            mode.push("permitted-agents".into());
        }
        mode
    };
    let agents = std::sync::Arc::new(std::sync::Mutex::new(vec![
        json!({"id": "work", "kind": "claude", "configDir": "/accounts/work"}),
    ]));
    let host = Host::start_on_machine(
        [
            fake_as("me.asker", 0, &dir.at("asker"), &asking(true)),
            fake_as("me.other", 0, &dir.at("other"), &asking(false)),
        ],
        std::sync::Arc::new({
            let agents = agents.clone();
            move || Ok(agents.lock().unwrap().clone())
        }),
        Vec::new(),
    );
    agents
        .lock()
        .unwrap()
        .push(json!({"id": "home", "kind": "codex"}));
    host.watch(&Subject::Machine);

    let asked = answered(&dir.at("asker")).await;
    let refused = answered(&dir.at("other")).await;

    assert_eq!(
        asked,
        json!({"result": [
            {"id": "work", "kind": "claude", "configDir": "/accounts/work"},
            {"id": "home", "kind": "codex"}]})
    );
    assert!(refused.get("error").is_some(), "{refused}");
    host.shutdown().await;
}

#[tokio::test]
async fn a_host_beside_no_machine_tells_no_agents() {
    let dir = Dir::new();
    let host = Host::start([fake_as(
        "me.asker",
        0,
        &dir.at("asker"),
        &["agents".into(), "permitted-agents".into()],
    )]);
    host.watch(&Subject::Machine);

    let refused = answered(&dir.at("asker")).await;

    assert!(refused.get("error").is_some(), "{refused}");
    host.shutdown().await;
}
