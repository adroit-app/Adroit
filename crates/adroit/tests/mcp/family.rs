//! A session that manages another, through the tools its agent is given.

use super::*;
use adroit_protocol::sessions::SessionsRequest;

pub(super) struct Machine {
    _server: Running,
    pub(super) connection: adroit_link::Connection,
    pub(super) state: PathBuf,
    pub(super) dir: tempfile::TempDir,
}

impl Machine {
    pub(super) async fn run() -> Self {
        Self::run_with(|_| vec!["tests/family-agent.pl".into()]).await
    }

    /// A machine whose agent is the Perl script and arguments `agent` names,
    /// given the machine's folder.
    pub(super) async fn run_with(agent: impl FnOnce(&Path) -> Vec<String>) -> Self {
        let dir = tempfile::tempdir().unwrap();
        let state = common::seeded(dir.path());
        let mut agent = agent(dir.path());
        agent[0] = format!("{}/{}", env!("CARGO_MANIFEST_DIR"), agent[0]);
        agent.insert(0, "perl".into());
        let settings = dir.path().join("settings.toml");
        std::fs::write(
            &settings,
            format!(
                "keep_awake = false\n[[agents]]\nid = \"fake\"\nkind = \"acp\"\ncommand = {agent:?}\n"
            ),
        )
        .unwrap();
        let server = Running(
            Command::new(env!("CARGO_BIN_EXE_adroit"))
                .args(["serve", "--no-listen", "--no-listen-web", "--state"])
                .arg(&state)
                .arg("--settings")
                .arg(&settings)
                .spawn()
                .unwrap(),
        );
        wait_for(
            // Its file is there a moment before it listens.
            || std::os::unix::net::UnixStream::connect(state.join(local::SOCKET_FILE)).is_ok(),
            "the server listening",
        )
        .await;
        let stream = tokio::net::UnixStream::connect(state.join(local::SOCKET_FILE))
            .await
            .unwrap();
        let (read, write) = adroit_link::byte_stream(stream);
        let connection = adroit_link::connect(
            read,
            write,
            &adroit_link::Identity::generate(),
            local::server_in(&state).unwrap(),
        )
        .await
        .unwrap();
        Self {
            _server: server,
            connection,
            state,
            dir,
        }
    }

    pub(super) async fn ask(&self, stream: &str, request: Value) -> Value {
        let mut stream = self.connection.open(stream).unwrap();
        stream
            .send(serde_json::to_vec(&request).unwrap())
            .await
            .unwrap();
        let mut reply = Vec::new();
        while let Ok(Some(part)) = stream.recv().await {
            reply.extend(part);
        }
        serde_json::from_slice(&reply).unwrap()
    }

    /// A session the user started.
    pub(super) async fn start(&self) -> String {
        self.start_in(self.dir.path()).await
    }

    pub(super) async fn start_in(&self, cwd: &Path) -> String {
        let started = self
            .ask("sessions", json!({"op":"start","cwd":cwd,"agent":"fake"}))
            .await;
        started["session"]["id"]
            .as_str()
            .unwrap_or_else(|| panic!("{started}"))
            .to_string()
    }

    pub(super) async fn listed(&self, id: &str) -> Value {
        let request = serde_json::to_value(SessionsRequest::List).unwrap();
        self.ask("sessions", request).await["sessions"]
            .as_array()
            .unwrap()
            .iter()
            .find(|session| session["id"] == id)
            .unwrap()
            .clone()
    }

    pub(super) fn record(&self, id: &str) -> Value {
        let file = self.state.join("sessions").join(format!("{id}.json"));
        serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap()
    }

    pub(super) fn tools(&self, id: &str) -> Mcp {
        Mcp::run(&self.state, self.record(id)["mcp_secret"].as_str().unwrap())
    }

    pub(super) async fn hears(&self, id: &str, words: &[&str]) {
        let log = self.state.join("sessions").join(format!("{id}.jsonl"));
        let heard = || {
            std::fs::read_to_string(&log).is_ok_and(|log| {
                log.lines()
                    .any(|line| words.iter().all(|word| line.contains(word)))
            })
        };
        for _ in 0..500 {
            if heard() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
        panic!(
            "{id} never heard {words:?}: {}",
            std::fs::read_to_string(&log).unwrap_or_default()
        );
    }
}

pub(super) fn read(reply: (String, bool)) -> Value {
    assert!(!reply.1, "{}", reply.0);
    serde_json::from_str(&reply.0).unwrap()
}

#[tokio::test]
async fn a_parent_is_told_what_its_child_asks_answers_it_and_is_told_how_it_ended() {
    let machine = Machine::run().await;
    let parent = machine.start().await;
    let mut tools = machine.tools(&parent);
    let child = read(
        tools
            .call("start_session", json!({"prompt":"ask to run the tests"}))
            .await,
    );
    assert_eq!(child["child"], true);
    assert_eq!(child["taken_up"], true);
    let id = child["id"].as_str().unwrap();
    machine
        .hears(id, &["[parent]", "ask to run the tests"])
        .await;
    machine
        .hears(&parent, &["[child]", "Run the tests", "answer_child"])
        .await;
    let listed = machine.listed(id).await;
    assert_eq!(listed["parent"]["present"], true);
    assert_eq!(
        listed["parent"]["code"],
        machine.listed(&parent).await["code"]
    );

    let children = read(tools.call("children", json!({})).await);
    assert_eq!(children[0]["state"], "waiting on the user");
    let question = children[0]["asks"][0]["question"].as_str().unwrap();
    let (refused, failed) = tools
        .call(
            "answer_child",
            json!({"id":id,"question":question,"option":"always"}),
        )
        .await;
    assert!(failed, "{refused}");
    let mut childs = machine.tools(id);
    let (refused, failed) = childs
        .call(
            "answer_child",
            json!({"id":id,"question":question,"option":"allow"}),
        )
        .await;
    assert!(failed, "a session answers for itself: {refused}");
    let plan = json!({"ops":[
        {"op":"add","id":"ship","title":"Ship the parser"},
        {"op":"add","id":"test","parent":"ship","title":"Run them","status":"in_progress"},
    ]});
    read(childs.call("timeline_tasks", plan).await);
    let answer = json!({"id":id,"question":question,"option":"allow"});
    let (reply, failed) = tools.call("answer_child", answer.clone()).await;
    assert!(!failed, "{reply}");
    machine
        .hears(
            &parent,
            &[
                "[child]",
                "ended its turn",
                "Ship the parser: 0 of 1 steps done (0%); under way: Run them",
                "Answered: allow",
            ],
        )
        .await;
    let (_, failed) = tools.call("answer_child", answer).await;
    assert!(failed, "a question is answered once");
}

#[tokio::test]
async fn parent_and_child_speak_without_the_users_review() {
    let machine = Machine::run().await;
    let parent = machine.start().await;
    let mut tools = machine.tools(&parent);
    let child = read(tools.call("start_session", json!({"prompt":"begin"})).await);
    let id = child["id"].as_str().unwrap();
    machine.hears(&parent, &["[child]", "Took in: begin"]).await;
    let mut childs = machine.tools(id);

    for (from, to) in [(&mut childs, &parent), (&mut tools, &id.to_string())] {
        let (refused, failed) = from
            .call("propose_relay", json!({"to":[to],"body":"In other words"}))
            .await;
        assert!(failed && refused.contains("`send`"), "{refused}");
    }
    let waiting = machine.ask("relays", json!({"op":"count"})).await;
    assert_eq!(waiting["pending"], 0, "{waiting}");

    let receipt = read(
        childs
            .call(
                "request",
                json!({"to":parent,"body":"look at the other one"}),
            )
            .await,
    );
    assert!(
        receipt["note"]
            .as_str()
            .unwrap()
            .contains("nothing to allow"),
        "{receipt}"
    );
    machine
        .hears(&parent, &["Peer message", "look at the other one"])
        .await;
}

#[tokio::test]
async fn a_question_its_parent_lets_pass_comes_to_the_user() {
    let machine = Machine::run().await;
    let parent = machine.start().await;
    let mut tools = machine.tools(&parent);
    let child = read(
        tools
            .call("start_session", json!({"prompt":"ask to run the tests"}))
            .await,
    );
    let id = child["id"].as_str().unwrap();
    machine
        .hears(&parent, &["[child]", "Run the tests", "answer_child"])
        .await;
    // The agent takes the news in, and ends its turn without answering.
    for _ in 0..500 {
        let listed = machine.listed(id).await;
        assert_eq!(listed["state"], "waiting", "{listed}");
        if listed["parent"]["present"] == false {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the question never came to the user");
}

#[tokio::test]
async fn a_parent_brings_an_interrupted_child_back_until_the_user_takes_it_away() {
    let machine = Machine::run().await;
    let parent = machine.start().await;
    let mut tools = machine.tools(&parent);
    let child = read(tools.call("start_session", json!({"prompt":"begin"})).await);
    let id = child["id"].as_str().unwrap();
    machine.hears(&parent, &["[child]", "Took in: begin"]).await;
    let host = machine.record(id)["pid"].as_i64().unwrap();
    let killed = Command::new("kill")
        .args(["-KILL", &format!("-{host}")])
        .status()
        .unwrap();
    assert!(killed.success());
    machine
        .hears(&parent, &["[child]", "was interrupted", "continue_session"])
        .await;
    let back = read(tools.call("continue_session", json!({"id":id})).await);
    assert_eq!(back["code"], child["code"]);
    let (reply, failed) = tools
        .call("send", json!({"to":back["code"],"body":"go on"}))
        .await;
    assert!(!failed, "{reply}");
    machine
        .hears(back["session"].as_str().unwrap(), &["[parent]", "go on"])
        .await;

    let policy = machine
        .ask(
            "requests",
            json!({"op":"parent","session":child["code"],"parent":null}),
        )
        .await;
    assert_eq!(policy["op"], "policy", "{policy}");
    assert_eq!(policy["parent"], Value::Null);
    assert_eq!(read(tools.call("children", json!({})).await), json!([]));
    let (refused, failed) = tools
        .call("continue_session", json!({"id":child["code"]}))
        .await;
    assert!(failed, "{refused}");
}

#[tokio::test]
async fn the_user_gives_a_session_a_parent_which_is_told_how_it_stands() {
    let machine = Machine::run().await;
    let parent = machine.start().await;
    let mut tools = machine.tools(&parent);
    let apart = read(
        tools
            .call(
                "start_session",
                json!({"prompt":"begin","independent":true}),
            )
            .await,
    );
    let id = apart["id"].as_str().unwrap();
    machine
        .hears(id, &["agent_message", "Took in: begin"])
        .await;
    assert_eq!(read(tools.call("children", json!({})).await), json!([]));
    assert!(machine.listed(id).await.get("parent").is_none());

    let policy = machine
        .ask(
            "requests",
            json!({"op":"parent","session":id,"parent":parent}),
        )
        .await;
    assert_eq!(policy["parent"]["session"], parent.as_str(), "{policy}");
    machine.hears(&parent, &["[child]", "Took in: begin"]).await;
    let refused = machine
        .ask(
            "requests",
            json!({"op":"parent","session":parent,"parent":id}),
        )
        .await;
    assert_eq!(refused["op"], "refused", "{refused}");
}
