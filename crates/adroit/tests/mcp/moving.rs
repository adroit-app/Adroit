//! A session that goes on in another folder, asked for by its own agent and
//! by the user.

use super::family::{Machine, read};
use super::*;

impl Machine {
    pub(super) fn folder(&self, name: &str) -> PathBuf {
        let path = self.dir.path().canonicalize().unwrap().join(name);
        std::fs::create_dir(&path).unwrap();
        path
    }

    async fn say(&self, id: &str, acp: Value) {
        let stream = self.connection.open(format!("session/{id}")).unwrap();
        let mut line = serde_json::to_vec(&json!({"op":"acp","acp":acp})).unwrap();
        line.push(b'\n');
        stream.send(line).await.unwrap();
    }

    pub(super) async fn prompt(&self, id: &str, text: &str) {
        self.say(
            id,
            json!({"jsonrpc":"2.0","id":text,"method":"session/prompt","params":{
                "prompt":[{"type":"text","text":text}]
            }}),
        )
        .await;
    }

    /// The id of the request for permission that says `words`.
    async fn asked(&self, id: &str, words: &[&str]) -> Value {
        self.hears(id, words).await;
        let log = self.state.join("sessions").join(format!("{id}.jsonl"));
        let log = std::fs::read_to_string(log).unwrap();
        let line = log
            .lines()
            .find(|line| words.iter().all(|word| line.contains(word)))
            .unwrap();
        serde_json::from_str::<Value>(line).unwrap()["acp"]["id"].clone()
    }

    async fn choose(&self, id: &str, question: &Value, option: &str) {
        self.say(
            id,
            json!({"jsonrpc":"2.0","id":question,"result":{"outcome":{
                "outcome":"selected","optionId":option
            }}}),
        )
        .await;
    }
}

#[tokio::test]
async fn an_agent_in_scratch_goes_on_where_its_work_belongs_after_its_turn_without_the_user() {
    let machine = Machine::run().await;
    let scratch = machine.folder("somewhere");
    let project = machine.folder("project");
    let id = machine.start_in(&scratch).await;
    machine.prompt(&id, "ask what this is about").await;
    let question = machine
        .asked(&id, &["request_permission", "Run the tests"])
        .await;
    let before = machine.listed(&id).await;

    let mut tools = machine.tools(&id);
    let moving = read(tools.call("move_session", json!({"cwd":project})).await);

    assert_eq!(moving["user_is_asked"], false, "{moving}");
    assert_eq!(moving["to"], project.to_str().unwrap());
    // Its turn is not over yet.
    assert_eq!(machine.listed(&id).await["cwd"], scratch.to_str().unwrap());
    machine.choose(&id, &question, "allow").await;
    // The agent hears of it there, and goes on with the same conversation.
    machine
        .hears(
            &id,
            &[
                "agent_message",
                "Took in: You asked",
                &format!("in {}", project.display()),
            ],
        )
        .await;
    machine
        .hears(&id, &["Adroit notice", "You asked to move"])
        .await;
    let after = machine.listed(&id).await;
    assert_eq!(after["cwd"], project.to_str().unwrap());
    assert_eq!(after["code"], before["code"]);
    let log = machine.state.join("sessions").join(format!("{id}.jsonl"));
    assert!(
        std::fs::read_to_string(log)
            .unwrap()
            .contains("ask what this is about")
    );
}

#[tokio::test]
async fn an_agent_in_a_folder_the_user_chose_moves_only_once_they_allow_it() {
    for (option, moves) in [("allow", true), ("reject", false)] {
        let machine = Machine::run().await;
        let chosen = machine.folder("chosen");
        std::fs::create_dir(chosen.join(".git")).unwrap();
        let project = machine.folder("project");
        let id = machine.start_in(&chosen).await;
        machine.prompt(&id, "begin").await;
        machine.hears(&id, &["Took in: begin"]).await;

        let mut tools = machine.tools(&id);
        let moving = read(tools.call("move_session", json!({"cwd":project})).await);

        assert_eq!(moving["user_is_asked"], true, "{moving}");
        let question = machine
            .asked(&id, &["request_permission", "Move this session", "project"])
            .await;
        assert_eq!(machine.listed(&id).await["cwd"], chosen.to_str().unwrap());
        machine.choose(&id, &question, option).await;
        let (told, there) = if moves {
            ("You asked to move, and work in", &project)
        } else {
            ("the user declined it", &chosen)
        };
        machine.hears(&id, &["Adroit notice", told]).await;
        machine
            .hears(
                &id,
                &["Took in: You asked", &format!("in {}", there.display())],
            )
            .await;
        assert_eq!(machine.listed(&id).await["cwd"], there.to_str().unwrap());
    }
}

#[tokio::test]
async fn a_session_the_user_moves_goes_at_once_and_its_agent_is_not_prompted() {
    let machine = Machine::run().await;
    let chosen = machine.folder("chosen");
    std::fs::create_dir(chosen.join(".git")).unwrap();
    let project = machine.folder("project");
    let id = machine.start_in(&chosen).await;
    machine.prompt(&id, "begin").await;
    machine.hears(&id, &["Took in: begin"]).await;

    let moved = machine
        .ask("sessions", json!({"op":"move","id":id,"cwd":project}))
        .await;

    assert_eq!(moved["op"], "moved", "{moved}");
    assert_eq!(moved["session"]["cwd"], project.to_str().unwrap());
    // The user may have taken the wrong folder.
    let other = machine.folder("other");
    for there in [&other, &project] {
        let again = machine
            .ask("sessions", json!({"op":"move","id":id,"cwd":there}))
            .await;
        assert_eq!(again["op"], "moved", "{again}");
    }
    machine.prompt(&id, "go on").await;
    machine
        .hears(
            &id,
            &["Took in: go on", &format!("in {}", project.display())],
        )
        .await;
    let log = machine.state.join("sessions").join(format!("{id}.jsonl"));
    assert!(
        !std::fs::read_to_string(log)
            .unwrap()
            .contains("Adroit notice")
    );
}

#[tokio::test]
async fn the_user_moves_a_session_though_its_agent_asks_them_to_allow_a_move() {
    for same in [false, true] {
        let machine = Machine::run().await;
        let chosen = machine.folder("chosen");
        std::fs::create_dir(chosen.join(".git")).unwrap();
        let project = machine.folder("project");
        let other = machine.folder("other");
        let id = machine.start_in(&chosen).await;
        machine.prompt(&id, "begin").await;
        machine.hears(&id, &["Took in: begin"]).await;
        let mut tools = machine.tools(&id);
        read(tools.call("move_session", json!({"cwd":project})).await);
        machine
            .asked(&id, &["request_permission", "Move this session", "project"])
            .await;

        let there = if same { &project } else { &other };
        let moved = machine
            .ask("sessions", json!({"op":"move","id":id,"cwd":there}))
            .await;

        assert_eq!(moved["op"], "moved", "{moved}");
        assert_eq!(moved["session"]["cwd"], there.to_str().unwrap());
        if same {
            // Its agent waits to hear of the move it asked for.
            machine
                .hears(&id, &["Adroit notice", "You asked to move, and work in"])
                .await;
        } else {
            machine.prompt(&id, "go on").await;
            machine.hears(&id, &["Took in: go on"]).await;
        }
        assert_eq!(machine.listed(&id).await["cwd"], there.to_str().unwrap());
    }
}

#[tokio::test]
async fn a_move_that_cannot_be_made_is_refused_in_the_tools_answer() {
    let machine = Machine::run().await;
    let scratch = machine.folder("somewhere");
    let id = machine.start_in(&scratch).await;
    let mut tools = machine.tools(&id);
    for arguments in [
        json!({"cwd":scratch}),
        json!({"cwd":scratch.join("gone")}),
        json!({"cwd":"project"}),
        json!({"cwd":scratch.parent(), "base":"main"}),
    ] {
        let (reply, failed) = tools.call("move_session", arguments.clone()).await;
        assert!(failed, "{arguments}: {reply}");
    }
}

#[tokio::test]
async fn an_agent_in_scratch_is_told_to_move_before_it_starts_a_child_in_a_repository() {
    let machine = Machine::run().await;
    let scratch = machine.folder("somewhere");
    let project = machine.folder("project");
    jj(&project, &["git", "init", "--colocate"]);
    let id = machine.start_in(&scratch).await;
    let mut tools = machine.tools(&id);

    for arguments in [
        json!({"cwd":project, "prompt":"begin"}),
        json!({"cwd":project, "prompt":"begin", "worktree":"fix"}),
        json!({"cwd":project, "prompt":"begin", "independent":true}),
    ] {
        let (reply, failed) = tools.call("start_session", arguments.clone()).await;
        assert!(failed, "{arguments}: {reply}");
        assert!(reply.contains("move_session"), "{arguments}: {reply}");
        assert!(reply.contains("stays_in_scratch"), "{arguments}: {reply}");
    }
    let listed = machine
        .ask(
            "sessions",
            serde_json::to_value(adroit_protocol::sessions::SessionsRequest::List).unwrap(),
        )
        .await;
    assert_eq!(listed["sessions"].as_array().unwrap().len(), 1, "{listed}");

    let child = read(
        tools
            .call(
                "start_session",
                json!({"cwd":project, "prompt":"begin", "stays_in_scratch":true}),
            )
            .await,
    );
    assert_eq!(child["cwd"], project.to_str().unwrap());
    assert_eq!(child["child"], true);
}

#[tokio::test]
async fn an_agent_in_scratch_starts_a_child_in_scratch_as_one_in_a_repository_starts_any() {
    let machine = Machine::run().await;
    let scratch = machine.folder("somewhere");
    let project = machine.folder("project");
    jj(&project, &["git", "init", "--colocate"]);
    let elsewhere = machine.folder("elsewhere");
    jj(&elsewhere, &["git", "init", "--colocate"]);

    let test = machine.folder("somewhere/test");
    let in_scratch = machine.start_in(&scratch).await;
    let mut tools = machine.tools(&in_scratch);
    let child = read(tools.call("start_session", json!({"prompt":"begin"})).await);
    assert_eq!(child["cwd"], scratch.to_str().unwrap());
    let child = read(
        tools
            .call("start_session", json!({"cwd":test, "prompt":"begin"}))
            .await,
    );
    assert_eq!(child["cwd"], test.to_str().unwrap());

    let in_project = machine.start_in(&project).await;
    let mut tools = machine.tools(&in_project);
    let child = read(
        tools
            .call("start_session", json!({"cwd":elsewhere, "prompt":"begin"}))
            .await,
    );
    assert_eq!(child["cwd"], elsewhere.to_str().unwrap());
}

#[tokio::test]
async fn a_worktree_made_for_a_failed_move_goes_unless_something_was_done_in_it() {
    for (name, stays) in [("refused", false), ("refused-with-notes", true)] {
        let machine = Machine::run().await;
        let scratch = machine.folder("somewhere");
        let project = machine.folder("project");
        jj(&project, &["git", "init", "--colocate"]);
        let id = machine.start_in(&scratch).await;
        machine.prompt(&id, "begin").await;
        machine.hears(&id, &["Took in: begin"]).await;

        let mut tools = machine.tools(&id);
        let moving = read(
            tools
                .call("move_session", json!({"cwd":project, "worktree":name}))
                .await,
        );
        let worktree = moving["to"].as_str().unwrap();

        machine
            .hears(&id, &["Adroit notice", "the model is not offered here"])
            .await;
        let place = format!("is left at {worktree}");
        if stays {
            machine.hears(&id, &["Adroit notice", &place]).await;
        }
        assert_eq!(Path::new(worktree).join("notes.txt").exists(), stays);
        assert_eq!(Path::new(worktree).exists(), stays);
        let listed = jj(&project, &["workspace", "list"]);
        assert_eq!(listed.contains(name), stays, "{listed}");
        assert_eq!(machine.listed(&id).await["cwd"], scratch.to_str().unwrap());
    }
}

#[tokio::test]
async fn a_conversation_closed_before_it_was_told_of_a_move_hears_of_it_once_continued() {
    let machine = Machine::run().await;
    let scratch = machine.folder("somewhere");
    let id = machine.start_in(&scratch).await;
    machine.prompt(&id, "begin").await;
    machine.hears(&id, &["Took in: begin"]).await;
    machine.ask("sessions", json!({"op":"stop","id":id})).await;
    let note = "the worktree made for it is left at /fix: files in it were changed or added";
    let plan = machine
        .state
        .join("sessions")
        .join(format!("{id}.move.json"));
    std::fs::write(
        &plan,
        json!({
            "version":1, "id":"called-off", "from":scratch, "planned":1, "made":true,
            "to":{"cwd":"/fix"}, "ended":{"LeftBehind":{"note":note}},
        })
        .to_string(),
    )
    .unwrap();
    // Another session has the server look at what is planned.
    machine.start_in(&scratch).await;
    wait_for(|| !plan.exists(), "the move settled").await;

    let continued = machine
        .ask("sessions", json!({"op":"resume","id":id}))
        .await;

    let continued = continued["session"]["id"].as_str().unwrap();
    machine
        .hears(continued, &["Adroit notice", "is left at /fix"])
        .await;
}
