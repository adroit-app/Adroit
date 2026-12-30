use adroit_delegation::timeline::Timeline;
use adroit_protocol::sessions::{Session, SessionState, TurnEnding};
use adroit_protocol::timeline::Entry;
use serde_json::{Value, json};

use super::{News, QUIET, body};

/// A client tells how a child stands by these words
/// (packages/chat/src/peer-messages.ts), and is tested on the same file.
#[test]
fn a_notice_is_worded_as_clients_know_it() {
    let known: Value =
        serde_json::from_str(include_str!("../../tests/child-notices.json")).unwrap();
    let child = |state: SessionState, ending: Option<TurnEnding>| -> Session {
        serde_json::from_value(json!({
            "id": "runtime-k2m4", "code": "k2m4", "title": "Fix the parser (again)",
            "state": state, "ending": ending, "completed": 1, "cwd": "/work",
            "workspace": "/work", "worktree": "/work", "agent": "claude", "started": 1,
            "running": true, "waiting": false,
        }))
        .unwrap()
    };
    let idle = |ending| child(SessionState::Idle, ending);
    let mut background = idle(Some(TurnEnding::Finished));
    background.background = true;
    let mut unnamed = idle(Some(TurnEnding::Finished));
    unnamed.title = None;
    let permission = json!({"id": "q1", "method": "session/request_permission", "params": {
        "sessionId": "s", "title": "Run cargo test",
        "subject": {"type": "tool_call", "toolCall": {"toolCallId": "t1", "title": "Run cargo test"}},
        "options": [{"optionId": "allow", "name": "Allow", "kind": "allow_once"}],
    }});
    let form = json!({"id": 2, "method": "elicitation/create", "params": {
        "sessionId": "s", "mode": "form", "message": "The agent has questions for you.",
        "requestedSchema": {"type": "object", "properties": {
            "q0": {"type": "string", "title": "Port", "description": "Which port?"},
            "q1": {"type": "string", "title": "Host", "description": "Which host?"},
        }},
    }});
    let ops = json!([
        {"op": "add", "id": "read", "title": "Read the code", "status": "completed"},
        {"op": "add", "id": "fix", "title": "Fix it"},
        {"op": "add", "id": "test", "parent": "fix", "title": "Write a test", "status": "completed"},
        {"op": "add", "id": "code", "parent": "fix", "title": "Make it pass", "status": "in_progress"},
        {"op": "add", "id": "ship", "parent": "fix", "title": "Ship it", "status": "blocked", "note": "CI is down"},
        {"op": "add", "id": "tell", "parent": "fix", "title": "Tell the user"},
    ]);
    let plan = Timeline::replay(&[Entry {
        at_ms: 1,
        ops: serde_json::from_value(ops).unwrap(),
    }])
    .trees();
    let answer = Some("All **done**.\n\nIts last answer:\n\nis quoted.");
    let written = json!({
        "asks": body(&child(SessionState::Waiting, None), News::Asks, &[permission, form], None, &[]),
        "waits": body(&idle(Some(TurnEnding::Asked)), News::TurnEnded, &[], answer, &[]),
        "finished": body(&idle(Some(TurnEnding::Finished)), News::TurnEnded, &[], answer, &[]),
        "finished without words": body(&unnamed, News::TurnEnded, &[], None, &[]),
        "finished with work behind it": body(&background, News::TurnEnded, &[], answer, &[]),
        "stopped early": body(&idle(None), News::TurnEnded, &[], answer, &[]),
        "stopped early with a plan": body(&idle(None), News::TurnEnded, &[], answer, &plan),
        "finished with a plan, without words": body(&idle(Some(TurnEnding::Finished)), News::TurnEnded, &[], None, &plan),
        "failed": body(&child(SessionState::Failed, None), News::TurnEnded, &[], None, &[]),
        "quiet": body(&child(SessionState::Working, None), News::Quiet(QUIET), &[], None, &[]),
        "interrupted": body(&child(SessionState::Suspended, None), News::Interrupted, &[], None, &[]),
        "closed": body(&child(SessionState::Stopped, None), News::Ended, &[], answer, &[]),
    });
    assert_eq!(
        written,
        known,
        "clients must learn a new wording: write it into tests/child-notices.json\n{}",
        serde_json::to_string_pretty(&written).unwrap()
    );
}
