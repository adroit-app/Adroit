//! The model of a session an agent starts, which the agent has to choose.

use super::family::{Machine, read};
use super::*;

async fn machine(mode: &str) -> (Machine, PathBuf) {
    let mut log = PathBuf::new();
    let machine = Machine::run_with(|dir| {
        log = dir.join("agent.jsonl");
        vec![
            "tests/startup-model-agent.pl".into(),
            log.display().to_string(),
            mode.into(),
        ]
    })
    .await;
    (machine, log)
}

async fn count(machine: &Machine) -> usize {
    let listed = machine
        .ask(
            "sessions",
            serde_json::to_value(adroit_protocol::sessions::SessionsRequest::List).unwrap(),
        )
        .await;
    listed["sessions"].as_array().unwrap().len()
}

#[tokio::test]
async fn an_agent_that_names_no_model_is_refused_with_the_ones_to_choose_from() {
    let (machine, log) = machine("accept").await;
    let project = machine.folder("project");
    jj(&project, &["git", "init", "--colocate"]);
    let id = machine.start_in(&project).await;
    let mut tools = machine.tools(&id);

    for arguments in [
        json!({"prompt":"begin"}),
        json!({"prompt":"begin", "independent":true}),
        json!({"prompt":"begin", "permissions":"read_only"}),
        json!({"prompt":"begin", "worktree":"fix"}),
    ] {
        let (reply, failed) = tools.call("start_session", arguments.clone()).await;
        assert!(failed, "{arguments}: {reply}");
        for part in ["`model`", "native-large", "Large", "native-small", "Small"] {
            assert!(reply.contains(part), "{part}: {arguments}: {reply}");
        }
    }
    assert_eq!(count(&machine).await, 1, "a refusal starts nothing");
    let worktrees = jj(&project, &["workspace", "list"]);
    assert_eq!(worktrees.lines().count(), 1, "{worktrees}");
    assert!(
        !std::fs::read_to_string(&log)
            .unwrap()
            .contains("session/prompt")
    );

    let child = read(
        tools
            .call(
                "start_session",
                json!({"prompt":"begin", "model":"native-small"}),
            )
            .await,
    );
    assert_eq!(child["child"], true);
}

#[tokio::test]
async fn the_models_to_choose_from_are_those_of_the_worktree_the_session_would_work_in() {
    let (machine, _) = machine("context").await;
    let project = machine.folder("project");
    jj(&project, &["git", "init", "--colocate"]);
    std::fs::write(project.join("model-context"), "offered by base\n").unwrap();
    jj(&project, &["describe", "-m", "offers a model of its own"]);
    jj(&project, &["new", "-m", "offers it no more"]);
    std::fs::write(project.join("model-context"), "not offered here\n").unwrap();
    let id = machine.start_in(&project).await;
    let mut tools = machine.tools(&id);

    let (reply, failed) = tools
        .call(
            "start_session",
            json!({"prompt":"begin", "worktree":"fix", "base":"@-"}),
        )
        .await;
    assert!(failed, "{reply}");
    assert!(reply.contains("base-only"), "{reply}");
    let (reply, failed) = tools.call("start_session", json!({"prompt":"begin"})).await;
    assert!(failed, "{reply}");
    assert!(!reply.contains("base-only"), "{reply}");
    assert_eq!(count(&machine).await, 1, "a refusal starts nothing");
    let worktrees = jj(&project, &["workspace", "list"]);
    assert_eq!(worktrees.lines().count(), 1, "{worktrees}");
}

#[tokio::test]
async fn a_session_a_person_starts_needs_no_model_named() {
    let (machine, _) = machine("accept").await;
    machine.start().await;
    let launched = machine
        .ask(
            "sessions",
            json!({"op":"launch", "cwd":machine.dir.path(), "agent":"fake"}),
        )
        .await;
    assert_eq!(launched["op"], "started", "{launched}");
    assert_eq!(count(&machine).await, 2);
}
