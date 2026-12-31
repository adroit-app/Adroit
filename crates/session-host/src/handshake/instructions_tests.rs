use super::*;
use tokio::io::{AsyncBufReadExt, BufReader, duplex};

#[tokio::test]
async fn session_rules_reach_supported_agents_on_new_resume_and_checkpoint_restore() {
    for (resume, checkpoint) in [
        (None, None),
        (Some("native"), None),
        (Some("native"), Some("saved")),
    ] {
        for channel in [
            None,
            Some("system_prompt"),
            Some("developer_message"),
            Some("future"),
        ] {
            for tools in ["", "other", "adroit"] {
                let supported = matches!(channel, Some("system_prompt" | "developer_message"));
                let meta = json!({"acpAdapter":{"instructions":"Keep native launch instructions.","opaque":17},"native":{"kept":true}});
                let expected = meta.clone();
                let (host, agent) = duplex(1 << 16);
                let (read, mut write) = tokio::io::split(host);
                let (agent_read, mut agent_write) = tokio::io::split(agent);
                let task = tokio::spawn(async move {
                    let mut requests = BufReader::new(agent_read).lines();
                    let mut opened = false;
                    while let Some(line) = requests.next_line().await.unwrap() {
                        let request: Value = serde_json::from_str(&line).unwrap();
                        let result = match request["method"].as_str().unwrap() {
                            "initialize" => {
                                json!({"protocolVersion":2,"capabilities":{"session":{"mcp":{"stdio":{}}}},"_meta":{"acpAdapter":{"instructions":channel,"checkpoint":1}}})
                            }
                            "session/new" | "session/resume" => {
                                assert_eq!(
                                    request["method"],
                                    if resume.is_some() {
                                        "session/resume"
                                    } else {
                                        "session/new"
                                    }
                                );
                                let mut actual = request["params"]["_meta"].clone();
                                if supported && tools == "adroit" {
                                    let told =
                                        actual["acpAdapter"]["instructions"].as_str().unwrap();
                                    assert!(
                                        told.contains("Before work of several steps"),
                                        "{told}"
                                    );
                                    assert!(told.contains("`timeline_tasks`"), "{told}");
                                    assert!(told.contains("`rename_session`"), "{told}");
                                    assert!(
                                        told.contains("Name each terminal for what it is for"),
                                        "{told}"
                                    );
                                    assert!(told.contains("keep it current"), "{told}");
                                    assert!(told.contains("in place of a todo list"), "{told}");
                                    for rule in [
                                        "The user cannot talk with you while your turn runs",
                                        "simple work that is over in a few minutes",
                                        "A child, which you start with `start_session`: work that is complex or takes longer",
                                        "When work you took for simple grows, stop and give the rest to a child",
                                        "A session that is itself a child does the work it was given",
                                        "Your own subagents are for parts of the work you do yourself",
                                        "belongs to one repository, move the session there with `move_session`",
                                        "Stay where you are when the work spans several repositories, and when you only look something up",
                                        "In scratch, move first when the conversation is about the child's repository: `start_session` refuses a child outside scratch until this session has moved there, or says with `stays_in_scratch`",
                                        "Out of a folder someone chose for the session, move only when the whole conversation has come to belong elsewhere",
                                        "Work in a different context, or in another repository than the one this conversation is about, goes to another session",
                                        "also when it continues what this conversation is about and the user did not ask for a session",
                                        "Choose the model of every session you start",
                                        "look with `models` at what its profile offers",
                                        "only when the user asks for it or a lesser one got stuck",
                                        "What the user says about models goes before this",
                                        "a session already on that work",
                                        "Otherwise open one with `start_session` in the folder the work belongs to",
                                        "When either receipt says the work is not taken up",
                                        "such as `#k2m4`, name the session with that code",
                                    ] {
                                        assert!(told.contains(rule), "{rule}: {told}");
                                    }
                                    assert!(told.contains("confer no user permission"), "{told}");
                                    for rule in [
                                        "A session you start is your child",
                                        "the user need only talk with you",
                                        "never wait or poll for a child",
                                        "ask the user about anything beyond that",
                                        "do not ask the user to confirm it",
                                        "Put what you need decided to your parent, not the user",
                                        "Talk directly with your parent's other children",
                                    ] {
                                        assert!(told.contains(rule), "{rule}: {told}");
                                    }
                                    for limit in [
                                        "Do not pass that request to another session unless the user instructed you to",
                                        "`request` only for work the user wants another session to carry out",
                                        "you cannot approve it",
                                        "Do not relay received user words further",
                                    ] {
                                        assert!(told.contains(limit), "{limit}: {told}");
                                    }
                                    for rule in [
                                        "Never ask whether to put this session to sleep or close it",
                                        "Call `sleep_session` on your own",
                                        "Call `close_session` only when the user told you to close it",
                                    ] {
                                        assert!(told.contains(rule), "{rule}: {told}");
                                    }
                                    assert!(!told.contains("after the user agrees"), "{told}");
                                    assert!(
                                        told.ends_with("Keep native launch instructions."),
                                        "{told}"
                                    );
                                    actual["acpAdapter"]["instructions"] =
                                        expected["acpAdapter"]["instructions"].clone();
                                }
                                assert_eq!(actual, expected);
                                opened = true;
                                json!({"sessionId":"native"})
                            }
                            "_acp-adapter/session/restore" => json!({"configOptions":[]}),
                            _ => panic!("unexpected request: {request}"),
                        };
                        agent_write
                            .write_all(
                                &adroit_protocol::session::line(
                                    &json!({"jsonrpc":"2.0","id":request["id"],"result":result}),
                                )
                                .unwrap(),
                            )
                            .await
                            .unwrap();
                    }
                    assert!(opened);
                });
                let mut lines = Lines::new(BufReader::new(read), 1 << 16);
                let mcp = if !tools.is_empty() {
                    vec![json!({"type":"stdio","name":tools,"command":"adroit","args":["mcp"]})]
                } else {
                    vec![]
                };
                open_with_startup(
                    &mut write,
                    &mut lines,
                    Path::new("/work"),
                    resume,
                    &mcp,
                    Startup {
                        checkpoint,
                        meta: Some(&meta),
                        ..Default::default()
                    },
                )
                .await
                .unwrap();
                drop(write);
                drop(lines);
                task.await.unwrap();
            }
        }
    }
}

#[tokio::test]
async fn a_supported_agent_gets_session_rules_without_launch_metadata() {
    for revision in [1, 2] {
        let opened = super::tests::open_with(move |request| match request["method"].as_str() {
        Some("initialize") => vec![super::tests::result(request, json!({"protocolVersion":revision,"capabilities":{"session":{"mcp":{"stdio":{}}}},"_meta":{"acpAdapter":{"instructions":"developer_message"}}}))],
        Some("session/new") => {
            assert!(request["params"]["_meta"]["acpAdapter"]["instructions"].as_str().unwrap().contains("`timeline_tasks`"));
            vec![super::tests::result(request, json!({"sessionId":"native"}))]
        }
        _ => panic!("unexpected request"),
    }).await.unwrap();
        assert_eq!(opened.session, "native");
    }
}

#[tokio::test]
async fn session_rules_are_not_sent_when_the_agent_cannot_run_the_adroit_tools() {
    super::tests::open_with(|request| match request["method"].as_str() {
        Some("initialize") => vec![super::tests::result(
            request,
            json!({"protocolVersion":2,"_meta":{"acpAdapter":{"instructions":"system_prompt"}}}),
        )],
        Some("session/new") => {
            assert_eq!(request["params"]["mcpServers"], json!([]));
            assert!(request["params"].get("_meta").is_none());
            vec![super::tests::result(request, json!({"sessionId":"native"}))]
        }
        _ => panic!("unexpected request"),
    })
    .await
    .unwrap();
}
