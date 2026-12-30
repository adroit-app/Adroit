use serde_json::{Value, json};

use super::*;

fn hub() -> (Hub, ClientId, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let log = Log::open(dir.path().join("log"), u64::MAX).unwrap();
    let acp = AcpRevision {
        protocol: 2,
        sdk: "test".into(),
    };
    let mut hub = Hub::new(log, acp, "s1".into(), json!({}));
    let window = hub.connect();
    hub.from_client(window, SessionRequest::Subscribe { from: 1 }, 0)
        .unwrap();
    hub.from_agent(json!({"method":"session/update","params":{"sessionId":"s1","update":{"sessionUpdate":"state_update","state":"running"}}}), 1).unwrap();
    (hub, window, dir)
}

fn asked(hub: &mut Hub, asker: ClientId) -> Value {
    let out = hub.ask(asker, "Move this session", "To /work", 2).unwrap();
    match &out[..] {
        [Out::Client(_, SessionReply::Entry(entry))] => entry.acp.clone(),
        other => panic!("expected one entry, got {other:?}"),
    }
}

fn answer(hub: &mut Hub, window: ClientId, id: &Value, outcome: Value) -> Vec<Out> {
    let acp = json!({"jsonrpc":"2.0","id":id,"result":{"outcome":outcome}});
    hub.from_client(window, SessionRequest::Acp { acp }, 3)
        .unwrap()
}

#[test]
fn what_the_host_asks_is_answered_like_the_agent_s_questions_but_never_told_to_the_agent() {
    for (outcome, allowed) in [
        (json!({"outcome":"selected","optionId":"allow"}), true),
        (json!({"outcome":"selected","optionId":"reject"}), false),
        (json!({"outcome":"cancelled"}), false),
    ] {
        let (mut hub, window, _dir) = hub();
        let asker = hub.connect();
        let question = asked(&mut hub, asker);
        assert_eq!(question["method"], "session/request_permission");
        assert_eq!(question["params"]["title"], "Move this session");
        assert!(hub.is_waiting());

        let out = answer(&mut hub, window, &question["id"], outcome);

        assert!(!hub.is_waiting());
        assert!(out.contains(&Out::Allowed(asker, Some(allowed))), "{out:?}");
        assert!(
            !out.iter().any(|out| matches!(out, Out::Agent(_))),
            "{out:?}"
        );
        let again = answer(
            &mut hub,
            window,
            &question["id"],
            json!({"outcome":"cancelled"}),
        );
        assert!(
            matches!(
                &again[..],
                [Out::Client(_, SessionReply::AlreadyAnswered { .. })]
            ),
            "{again:?}"
        );
    }
}

#[test]
fn a_question_is_withdrawn_when_its_asker_leaves_or_the_user_cuts_the_turn_short() {
    for cancels in [false, true] {
        let (mut hub, window, _dir) = hub();
        let asker = hub.connect();
        let question = asked(&mut hub, asker);

        let out = if cancels {
            let acp =
                json!({"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"s1"}});
            hub.from_client(window, SessionRequest::Acp { acp }, 3)
                .unwrap()
        } else {
            hub.disconnect(asker);
            hub.withdraw_asks(Some(asker), 3).unwrap()
        };

        assert!(!hub.is_waiting());
        assert!(out.contains(&Out::Allowed(asker, None)), "{out:?}");
        assert!(
            out.iter().any(
                |out| matches!(out, Out::Client(_, SessionReply::Entry(entry))
                if entry.acp["method"] == "$/cancel_request"
                    && entry.acp["params"]["requestId"] == question["id"])
            ),
            "{out:?}"
        );
    }
}

#[test]
fn a_question_stays_open_when_someone_else_leaves() {
    let (mut hub, _window, _dir) = hub();
    let asker = hub.connect();
    asked(&mut hub, asker);
    assert_eq!(hub.withdraw_asks(Some(asker + 1), 3).unwrap(), []);
    assert!(hub.is_waiting());
}
