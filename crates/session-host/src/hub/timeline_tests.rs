use super::*;
use adroit_delegation::{Inbox, Store};

fn prepared() -> (Hub, Store, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let store = Store::open(&state).unwrap();
    let inbox = Inbox::open(&state, "ours", "host", 0).unwrap();
    let log = Log::open(dir.path().join("log"), u64::MAX).unwrap();
    let hub = Hub::new(log, AcpRevision { protocol: 2, sdk: "5.6.1".into() }, "native".into(), json!({"capabilities":{"session":{"mcp":{"stdio":{}}}},"_meta":{"acpAdapter":{"idle":1,"context":1}}})).with_inbox(inbox).unwrap();
    (hub, store, dir)
}

fn prompt() -> Value {
    json!({"jsonrpc":"2.0","id":7,"method":"session/prompt","params":{"sessionId":"native","prompt":[{"type":"text","text":"User words"}],"_meta":{"native":{"kept":17},"acpAdapter":{"context":["Client context"],"opaque":true}}}})
}

fn agent(out: &[Out]) -> &Value {
    out.iter()
        .find_map(|out| {
            if let Out::Agent(acp) = out {
                Some(acp)
            } else {
                None
            }
        })
        .unwrap()
}

fn record_plan(store: &Store, code: &str) {
    store
        .record_timeline(
            code,
            &serde_json::from_value(
                json!({"at_ms":1,"ops":[{"op":"add","id":"goal","title":"Work"}]}),
            )
            .unwrap(),
        )
        .unwrap();
}

#[test]
fn an_empty_timeline_reminds_the_agent_without_changing_the_user_message_or_log() {
    let (mut hub, store, _dir) = prepared();
    record_plan(&store, "another");
    let client = hub.connect();
    hub.from_client(client, SessionRequest::Subscribe { from: 1 }, 0)
        .unwrap();
    let original = prompt();
    let out = hub
        .from_client(
            client,
            SessionRequest::Acp {
                acp: original.clone(),
            },
            1,
        )
        .unwrap();
    let sent = agent(&out);
    assert_eq!(sent["params"]["prompt"], original["params"]["prompt"]);
    assert_eq!(
        sent["params"]["_meta"]["native"],
        original["params"]["_meta"]["native"]
    );
    assert_eq!(sent["params"]["_meta"]["acpAdapter"]["opaque"], true);
    let context = sent["params"]["_meta"]["acpAdapter"]["context"]
        .as_array()
        .unwrap();
    assert_eq!(context.len(), 2);
    assert_eq!(context[0], "Client context");
    assert!(context[1].as_str().unwrap().contains("`timeline_tasks`"));
    assert!(context[1].as_str().unwrap().contains("`rename_session`"));
    let logged = out
        .iter()
        .find_map(|out| {
            if let Out::Client(_, SessionReply::Entry(entry)) = out {
                Some(&entry.acp)
            } else {
                None
            }
        })
        .unwrap();
    assert_eq!(logged["params"], original["params"]);
}

#[test]
fn existing_plans_and_agents_without_context_or_tools_receive_the_prompt_unchanged() {
    for condition in ["plan", "no-context", "no-tools", "no-inbox"] {
        let (mut hub, store, _dir) = prepared();
        match condition {
            "plan" => record_plan(&store, "ours"),
            "no-context" => hub.initialized["_meta"]["acpAdapter"]["context"] = json!(0),
            "no-tools" => hub.initialized["capabilities"] = json!({}),
            "no-inbox" => hub.inbox = None,
            _ => unreachable!(),
        }
        let client = hub.connect();
        let original = prompt();
        let out = hub
            .from_client(
                client,
                SessionRequest::Acp {
                    acp: original.clone(),
                },
                1,
            )
            .unwrap();
        assert_eq!(agent(&out)["params"], original["params"], "{condition}");
    }
}

#[test]
fn a_queued_prompt_checks_the_timeline_at_dispatch_rather_than_enqueue() {
    for planned in [false, true] {
        let (mut hub, store, _dir) = prepared();
        let client = hub.connect();
        let out = hub
            .from_client(client, SessionRequest::Enqueue { acp: prompt() }, 1)
            .unwrap();
        let probe = agent(&out);
        assert_eq!(probe["method"], "_acp-adapter/session/idle");
        if planned {
            record_plan(&store, "ours");
        }
        let out = hub
            .from_agent(json!({"id":probe["id"],"result":{"idle":true}}), 2)
            .unwrap();
        let context = agent(&out)["params"]["_meta"]["acpAdapter"]["context"]
            .as_array()
            .unwrap();
        assert_eq!(context.len(), if planned { 1 } else { 2 });
    }
}

#[test]
fn a_prompt_without_context_still_gets_the_reminder_and_invalid_metadata_is_preserved() {
    for (meta, valid) in [
        (None, true),
        (Some(json!(null)), true),
        (Some(json!({"acpAdapter":null})), true),
        (Some(json!({"acpAdapter":{"context":null}})), true),
        (Some(json!([])), false),
        (Some(json!({"acpAdapter":17})), false),
        (Some(json!({"acpAdapter":{"context":"bad"}})), false),
        (Some(json!({"acpAdapter":{"context":[17]}})), false),
    ] {
        let (mut hub, _store, _dir) = prepared();
        let client = hub.connect();
        let mut original = prompt();
        original["params"].as_object_mut().unwrap().remove("_meta");
        if let Some(meta) = meta {
            original["params"]["_meta"] = meta;
        }
        let out = hub
            .from_client(
                client,
                SessionRequest::Acp {
                    acp: original.clone(),
                },
                1,
            )
            .unwrap();
        let sent = agent(&out);
        if valid {
            let context = sent["params"]["_meta"]["acpAdapter"]["context"]
                .as_array()
                .unwrap();
            assert_eq!(context.len(), 1);
            assert!(context[0].as_str().unwrap().contains("`timeline_tasks`"));
        } else {
            assert_eq!(sent["params"], original["params"]);
        }
    }
}

#[test]
fn a_turn_that_leaves_its_plan_unfinished_is_not_told_finished_but_what_it_asked_is() {
    let (mut hub, store, _dir) = prepared();
    record_plan(&store, "ours");
    let update =
        |update| json!({"method":"session/update","params":{"sessionId":"native","update":update}});
    let turn = |hub: &mut Hub, said: &str| {
        for one in [
            json!({"sessionUpdate":"state_update","state":"running"}),
            json!({"sessionUpdate":"agent_message","messageId":said,"content":[{"type":"text","text":said}]}),
            json!({"sessionUpdate":"state_update","state":"idle","stopReason":"end_turn"}),
        ] {
            hub.from_agent(update(one), 1).unwrap();
        }
        hub.activity().ending
    };
    assert_eq!(turn(&mut hub, "Half of it is done."), None);
    assert_eq!(turn(&mut hub, "Shall I go on?"), Some(TurnEnding::Asked));
    store
        .record_timeline(
            "ours",
            &serde_json::from_value(
                json!({"at_ms":2,"ops":[{"op":"update","id":"goal","status":"completed"}]}),
            )
            .unwrap(),
        )
        .unwrap();
    assert_eq!(turn(&mut hub, "Done."), Some(TurnEnding::Finished));
}
