//! The files a session's agent edited, read from the ACP messages its log
//! holds.

use std::collections::HashMap;

use serde_json::Value;

/// The latest `limit` files the agent edited in `acp`, the last edited first:
/// those its tools edited, deleted or moved. What it changed through a shell
/// command names no file, and is not told.
pub(crate) fn edited(acp: &[Value], limit: usize) -> Vec<String> {
    // A tool call's id is unique within its conversation alone, and a
    // subagent's conversation may reuse one of the agent's.
    let updates: Vec<((&str, &str), &Value)> = acp
        .iter()
        .filter(|message| message["method"] == "session/update")
        .map(|message| &message["params"])
        .filter(|params| {
            matches!(
                params["update"]["sessionUpdate"].as_str(),
                Some("tool_call" | "tool_call_update")
            )
        })
        .filter_map(|params| {
            let update = &params["update"];
            let call = (
                params["sessionId"].as_str().unwrap_or_default(),
                update["toolCallId"].as_str()?,
            );
            Some((call, update))
        })
        .collect();
    // An update tells only what changed of its call, so what a call is, how
    // it ended and when may stand in other updates than the one naming its
    // files.
    let mut calls: HashMap<(&str, &str), Call> = HashMap::new();
    for (at, (call, update)) in updates.iter().enumerate() {
        let call = calls.entry(*call).or_default();
        if let Some(kind) = update["kind"].as_str() {
            call.kind = Some(kind);
        }
        if let Some(status) = update["status"].as_str() {
            call.status = Some(status);
            call.ran |= matches!(status, "in_progress" | "paused" | "completed");
        }
        // An update's array replaces the call's, and `null` or `[]` clears it.
        if let Some(locations) = update.get("locations") {
            call.paths = locations
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|location| location["path"].as_str())
                .collect();
        }
        call.last = at;
    }
    let mut calls: Vec<Call> = calls
        .into_values()
        .filter(|call| {
            let changes = matches!(call.kind, Some("edit" | "delete" | "move"));
            // One cancelled before it ran changed nothing; one cancelled while
            // it ran may have.
            let changed = match call.status {
                Some("failed") => false,
                Some("cancelled") => call.ran,
                _ => true,
            };
            changes && changed
        })
        .collect();
    calls.sort_by_key(|call| std::cmp::Reverse(call.last));
    let mut paths: Vec<String> = Vec::new();
    for path in calls.iter().flat_map(|call| &call.paths) {
        if paths.len() == limit {
            break;
        }
        if !paths.iter().any(|known| known == path) {
            paths.push(path.to_string());
        }
    }
    paths
}

/// What a tool call's updates told of it together.
#[derive(Default)]
struct Call<'a> {
    kind: Option<&'a str>,
    status: Option<&'a str>,
    /// Whether it was ever told to run.
    ran: bool,
    paths: Vec<&'a str>,
    /// Where its latest update stands in the log.
    last: usize,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn update(update: Value) -> Value {
        of("s1", update)
    }

    fn of(session: &str, update: Value) -> Value {
        json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": session, "update": update}})
    }

    fn call(id: &str, kind: &str, path: &str) -> Value {
        update(json!({
            "sessionUpdate": "tool_call_update", "toolCallId": id, "title": "Tool",
            "kind": kind, "status": "completed", "locations": [{"path": path}],
        }))
    }

    #[test]
    fn edited_files_are_told_the_last_edited_first() {
        let acp = [
            update(
                json!({"sessionUpdate": "tool_call", "toolCallId": "a", "kind": "edit", "locations": [{"path": "/src/a.rs", "line": 3}]}),
            ),
            call("b", "edit", "/src/b.rs"),
        ];

        assert_eq!(edited(&acp, 20), ["/src/b.rs", "/src/a.rs"]);
    }

    #[test]
    fn a_file_edited_again_is_told_once_where_it_was_edited_last() {
        let acp = [
            call("a", "edit", "/src/a.rs"),
            call("b", "edit", "/src/b.rs"),
            call("b", "edit", "/src/b.rs"),
            call("c", "edit", "/src/a.rs"),
        ];

        assert_eq!(edited(&acp, 20), ["/src/a.rs", "/src/b.rs"]);
    }

    #[test]
    fn every_file_of_one_edit_is_told() {
        let acp = [update(json!({
            "sessionUpdate": "tool_call_update", "toolCallId": "a", "kind": "edit",
            "locations": [{"path": "/src/a.rs"}, {"path": "/src/b.rs"}],
        }))];

        assert_eq!(edited(&acp, 20), ["/src/a.rs", "/src/b.rs"]);
    }

    #[test]
    fn an_update_that_leaves_out_the_kind_keeps_the_one_its_call_had() {
        let acp = [
            update(json!({"sessionUpdate": "tool_call", "toolCallId": "a", "kind": "edit"})),
            update(json!({"sessionUpdate": "tool_call", "toolCallId": "b", "kind": "read"})),
            update(
                json!({"sessionUpdate": "tool_call_update", "toolCallId": "a", "locations": [{"path": "/src/a.rs"}]}),
            ),
            update(
                json!({"sessionUpdate": "tool_call_update", "toolCallId": "b", "locations": [{"path": "/src/b.rs"}]}),
            ),
        ];

        assert_eq!(edited(&acp, 20), ["/src/a.rs"]);
    }

    #[test]
    fn an_edit_cancelled_before_it_ran_changed_nothing_but_one_cancelled_while_running_may_have() {
        let cancelled = |id: &str, path: &str, before: &str| {
            [
                update(
                    json!({"sessionUpdate": "tool_call", "toolCallId": id, "kind": "edit", "status": before, "locations": [{"path": path}]}),
                ),
                update(
                    json!({"sessionUpdate": "tool_call_update", "toolCallId": id, "status": "cancelled"}),
                ),
            ]
        };
        let mut acp = cancelled("a", "/src/a.rs", "pending").to_vec();
        acp.extend(cancelled("b", "/src/b.rs", "in_progress"));

        assert_eq!(edited(&acp, 20), ["/src/b.rs"]);
    }

    #[test]
    fn an_update_s_files_replace_its_call_s_and_none_clears_them() {
        let acp = [
            update(
                json!({"sessionUpdate": "tool_call", "toolCallId": "a", "kind": "edit", "locations": [{"path": "/src/a.rs"}]}),
            ),
            update(
                json!({"sessionUpdate": "tool_call_update", "toolCallId": "a", "locations": [{"path": "/src/b.rs"}]}),
            ),
            update(
                json!({"sessionUpdate": "tool_call", "toolCallId": "c", "kind": "edit", "locations": [{"path": "/src/c.rs"}]}),
            ),
            update(
                json!({"sessionUpdate": "tool_call_update", "toolCallId": "c", "locations": null}),
            ),
            update(
                json!({"sessionUpdate": "tool_call", "toolCallId": "d", "kind": "edit", "locations": [{"path": "/src/d.rs"}]}),
            ),
            update(
                json!({"sessionUpdate": "tool_call_update", "toolCallId": "d", "locations": []}),
            ),
            update(
                json!({"sessionUpdate": "tool_call", "toolCallId": "e", "kind": "edit", "locations": [{"path": "/src/e.rs"}]}),
            ),
            update(
                json!({"sessionUpdate": "tool_call_update", "toolCallId": "e", "status": "completed"}),
            ),
        ];

        assert_eq!(edited(&acp, 20), ["/src/e.rs", "/src/b.rs"]);
    }

    #[test]
    fn an_edit_that_ended_last_is_told_first_whichever_began_first() {
        let acp = [
            update(
                json!({"sessionUpdate": "tool_call", "toolCallId": "a", "kind": "edit", "status": "in_progress", "locations": [{"path": "/src/a.rs"}]}),
            ),
            call("b", "edit", "/src/b.rs"),
            update(
                json!({"sessionUpdate": "tool_call_update", "toolCallId": "a", "status": "completed"}),
            ),
        ];

        assert_eq!(edited(&acp, 20), ["/src/a.rs", "/src/b.rs"]);
    }

    #[test]
    fn a_file_deleted_or_moved_was_changed_too() {
        let acp = [
            call("a", "delete", "/src/old.rs"),
            update(json!({
                "sessionUpdate": "tool_call_update", "toolCallId": "b", "kind": "move",
                "locations": [{"path": "/src/from.rs"}, {"path": "/src/to.rs"}],
            })),
        ];

        assert_eq!(
            edited(&acp, 20),
            ["/src/from.rs", "/src/to.rs", "/src/old.rs"]
        );
    }

    #[test]
    fn a_subagent_s_call_with_the_same_id_is_another_call() {
        let acp = [
            of(
                "s1",
                json!({"sessionUpdate": "tool_call", "toolCallId": "same", "kind": "edit", "locations": [{"path": "/src/a.rs"}]}),
            ),
            of(
                "sub",
                json!({"sessionUpdate": "tool_call", "toolCallId": "same", "kind": "read", "locations": [{"path": "/src/b.rs"}]}),
            ),
            of(
                "sub",
                json!({"sessionUpdate": "tool_call_update", "toolCallId": "same", "status": "failed"}),
            ),
        ];

        assert_eq!(edited(&acp, 20), ["/src/a.rs"]);
    }

    #[test]
    fn an_edit_that_failed_edited_nothing() {
        let acp = [
            call("a", "edit", "/src/a.rs"),
            call("b", "edit", "/src/b.rs"),
            update(
                json!({"sessionUpdate": "tool_call_update", "toolCallId": "b", "status": "failed"}),
            ),
        ];

        assert_eq!(edited(&acp, 20), ["/src/a.rs"]);
    }

    #[test]
    fn reads_commands_and_edits_that_name_no_file_are_left_out() {
        let acp = [
            call("a", "read", "/src/a.rs"),
            call("b", "execute", "/src/b.rs"),
            update(json!({"sessionUpdate": "tool_call_update", "toolCallId": "c", "kind": "edit"})),
            update(
                json!({"sessionUpdate": "tool_call_update", "toolCallId": "d", "kind": "edit", "locations": null}),
            ),
            update(json!({"sessionUpdate": "agent_message_chunk", "content": {"type": "text"}})),
            json!({"jsonrpc": "2.0", "id": 1, "result": {"stopReason": "end_turn"}}),
        ];

        assert!(edited(&acp, 20).is_empty());
    }

    #[test]
    fn no_more_than_the_limit_is_told_and_the_oldest_are_dropped() {
        let acp = [
            call("a", "edit", "/src/a.rs"),
            call("b", "edit", "/src/b.rs"),
            call("c", "edit", "/src/c.rs"),
        ];

        assert_eq!(edited(&acp, 2), ["/src/c.rs", "/src/b.rs"]);
    }
}
