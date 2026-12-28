use adroit_protocol::sessions::SessionState;
use serde_json::{Value, json};

use super::*;

fn hub(protocol: u32) -> (Hub, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let log = Log::open(dir.path().join("log"), u64::MAX).unwrap();
    let acp = AcpRevision {
        protocol,
        sdk: "test".into(),
    };
    (Hub::new(log, acp, "s1".into(), json!({})), dir)
}

fn show(hub: &mut Hub, status: &str) -> Value {
    let update = crate::progress::Update {
        id: "adroit-progress-1".into(),
        fields: json!({"title":"Convert","kind":"other","status":status,"_meta":{"adroitChat":{"progress":{"done":1}}}}),
    };
    let out = hub.show_progress(update, 7).unwrap();
    match &out[..] {
        [Out::Client(_, SessionReply::Entry(entry))] => entry.acp.clone(),
        other => panic!("expected one entry, got {other:?}"),
    }
}

#[test]
fn a_row_is_the_session_s_own_tool_call_created_as_its_acp_revision_does() {
    for (protocol, first) in [(1, "tool_call"), (2, "tool_call_update")] {
        let (mut hub, _dir) = hub(protocol);
        let client = hub.connect();
        hub.from_client(client, SessionRequest::Subscribe { from: 1 }, 0)
            .unwrap();
        let row = |kind, status| {
            json!({"jsonrpc":"2.0","method":"session/update","params":{"sessionId":"s1","update":{
                "sessionUpdate":kind,"toolCallId":"adroit-progress-1","title":"Convert",
                "kind":"other","status":status,"_meta":{"adroitChat":{"progress":{"done":1}}}
            }}})
        };
        assert_eq!(show(&mut hub, "in_progress"), row(first, "in_progress"));
        for status in ["in_progress", "completed"] {
            assert_eq!(show(&mut hub, status), row("tool_call_update", status));
        }
    }
}

#[test]
fn a_running_row_leaves_an_idle_session_idle_but_awake() {
    let (mut hub, _dir) = hub(2);
    let client = hub.connect();
    hub.from_client(client, SessionRequest::Subscribe { from: 1 }, 0)
        .unwrap();
    hub.from_agent(json!({"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"state_update","state":"idle","background":[]}}}), 1).unwrap();
    let before = hub.activity();
    assert!(hub.checkpoint_candidate());

    show(&mut hub, "in_progress");
    assert_eq!(hub.activity(), before);
    assert_eq!(hub.activity().state, SessionState::Idle);
    assert!(!hub.checkpoint_candidate());
    for refusal in [hub.sleep_refusal(), hub.planned_sleep_refusal()] {
        assert!(refusal.unwrap().contains("progress row"), "{refusal:?}");
    }

    show(&mut hub, "failed");
    assert!(hub.checkpoint_candidate());
    assert_eq!(hub.sleep_refusal(), None);
    assert_eq!(hub.planned_sleep_refusal(), None);
}
