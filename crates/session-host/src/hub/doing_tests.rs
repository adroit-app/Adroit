//! What the agent is doing right now, as the windows are told it.

use super::*;

fn hub() -> (Hub, tempfile::TempDir) {
    let dir = tempfile::tempdir().unwrap();
    let log = Log::open(dir.path().join("log"), u64::MAX).unwrap();
    let acp = AcpRevision {
        protocol: 2,
        sdk: "test".into(),
    };
    (Hub::new(log, acp, "s1".into(), json!({})), dir)
}

fn subscribe(hub: &mut Hub) -> (ClientId, Vec<Out>) {
    let client = hub.connect();
    let out = hub
        .from_client(client, SessionRequest::Subscribe { from: 1 }, 0)
        .unwrap();
    (client, out)
}

fn doing(session: &str, activity: Value) -> Value {
    json!({"jsonrpc":"2.0","method":"_acp-adapter/session/activity",
        "params":{"sessionId":session,"activity":activity}})
}

fn thinking(tokens: u64) -> Value {
    doing(
        "s1",
        json!({"type":"thinking","startedAt":1000,"tokens":tokens}),
    )
}

fn state(state: &str) -> Value {
    json!({"jsonrpc":"2.0","method":"session/update","params":{
        "sessionId":"s1","update":{"sessionUpdate":"state_update","state":state}}})
}

fn told(client: ClientId, acp: Value) -> Out {
    Out::Client(client, SessionReply::Acp { acp })
}

#[test]
fn what_the_agent_does_reaches_every_subscriber_and_never_the_log() {
    let (mut hub, _dir) = hub();
    let (first, _) = subscribe(&mut hub);
    let (second, _) = subscribe(&mut hub);
    hub.connect();

    let out = hub.from_agent(thinking(50), 1).unwrap();

    assert_eq!(
        out,
        vec![told(first, thinking(50)), told(second, thinking(50))]
    );
    assert_eq!(hub.position(), 0);
}

#[test]
fn a_window_that_opens_later_is_told_the_latest_once_it_has_caught_up() {
    let (mut hub, _dir) = hub();
    hub.from_agent(state("running"), 0).unwrap();
    hub.from_agent(thinking(50), 1).unwrap();
    hub.from_agent(thinking(100), 2).unwrap();

    let (client, out) = subscribe(&mut hub);

    assert_eq!(
        out[out.len() - 2..],
        [
            Out::Client(client, SessionReply::CaughtUp { last: 1 }),
            told(client, thinking(100)),
        ]
    );
}

#[test]
fn what_has_ended_is_not_told_to_a_window_that_opens_later() {
    for end in [doing("s1", Value::Null), state("idle")] {
        let (mut hub, _dir) = hub();
        hub.from_agent(thinking(50), 1).unwrap();
        hub.from_agent(end.clone(), 2).unwrap();

        let (_, out) = subscribe(&mut hub);

        assert!(
            matches!(
                out.last(),
                Some(Out::Client(_, SessionReply::CaughtUp { .. }))
            ),
            "after {end}: {out:?}"
        );
    }
}

#[test]
fn what_another_session_does_is_not_told() {
    let (mut hub, _dir) = hub();
    subscribe(&mut hub);

    let out = hub
        .from_agent(
            doing("child", json!({"type":"thinking","startedAt":1000})),
            1,
        )
        .unwrap();

    assert_eq!(out, vec![]);
}
