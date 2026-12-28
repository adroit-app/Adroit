//! What still holds of a session from before the entries a client reads.

use std::collections::{BTreeMap, BTreeSet};

use serde_json::Value;

use super::{Entry, SessionReply, progress_row};

/// What `standing` follows of one transcript, the session's or a subagent's.
#[derive(Default)]
struct Following<'a> {
    state: Option<&'a Entry>,
    /// What began the turn still running.
    turn: Option<&'a Entry>,
    /// Whether each tool told of is yet to end.
    tools: BTreeMap<&'a str, bool>,
    /// The terminals its tools show, by the tool showing each.
    terminals: Vec<(&'a str, &'a str)>,
}

impl<'a> Following<'a> {
    fn hear(&mut self, entry: &'a Entry, update: &'a Value, kind: &str) {
        match kind {
            "state_update" => {
                self.state = Some(entry);
                if update["state"] == "idle" {
                    self.turn = None;
                    for (id, open) in &mut self.tools {
                        *open &= lists(update, "tool_call", "toolCallId", id);
                    }
                } else {
                    self.turn.get_or_insert(entry);
                }
            }
            "tool_call_update" | "tool_call_content_chunk" => {
                let Some(id) = update["toolCallId"].as_str() else {
                    return;
                };
                match update["status"].as_str() {
                    Some("completed" | "failed" | "cancelled") => {
                        self.tools.insert(id, false);
                    }
                    Some(_) => {
                        self.tools.insert(id, true);
                    }
                    None => {
                        self.tools.entry(id).or_insert(true);
                    }
                }
                let content = &update["content"];
                let shown = content.as_array().into_iter().flatten();
                self.terminals.extend(
                    shown
                        .chain([content])
                        .filter(|content| content["type"] == "terminal")
                        .filter_map(|content| Some((id, content["terminalId"].as_str()?))),
                );
            }
            _ => {}
        }
    }

    fn state(&self) -> &'a Value {
        self.state
            .map_or(&Value::Null, |entry| &entry.acp["params"]["update"])
    }

    fn runs(&self, tool: &str) -> bool {
        self.tools.get(tool).copied().unwrap_or_default()
    }

    /// Whether `update` tells of a tool still running, or of a terminal such
    /// a tool shows or that runs in the background.
    fn tells_of_work(&self, update: &Value, kind: &str) -> bool {
        let named = |id: &str| update[id].as_str().unwrap_or_default().to_owned();
        match kind {
            "tool_call_update" | "tool_call_content_chunk" => self.runs(&named("toolCallId")),
            "terminal_update" | "terminal_output_chunk" => {
                let id = named("terminalId");
                lists(self.state(), "terminal", "terminalId", &id)
                    || self
                        .terminals
                        .iter()
                        .any(|(tool, shown)| *shown == id && self.runs(tool))
            }
            _ => false,
        }
    }
}

/// Whether the `state_update` lists the work of `kind` whose `key` is `id` as
/// running in the background.
fn lists(state: &Value, kind: &str, key: &str, id: &str) -> bool {
    state["background"]
        .as_array()
        .is_some_and(|works| works.iter().any(|w| w["type"] == kind && w[key] == id))
}

/// The answer to `standing` from `log`: of the entries before `before`, the
/// latest to say each thing the agent's session `session` keeps until it is
/// said anew, such as its options and whether it is running; and what was
/// told of the tools, subagents and terminals it then had at work.
pub fn standing<'a>(
    log: impl IntoIterator<Item = &'a Entry>,
    session: &str,
    before: u64,
) -> SessionReply {
    let updates: Vec<(&Entry, &str, &Value, &str)> = log
        .into_iter()
        .take_while(|entry| entry.seq < before)
        .filter(|entry| entry.acp["method"] == "session/update")
        .filter_map(|entry| {
            let params = &entry.acp["params"];
            let update = &params["update"];
            let kind = update["sessionUpdate"].as_str()?;
            Some((entry, params["sessionId"].as_str()?, update, kind))
        })
        .collect();
    let mut latest = BTreeMap::new();
    let mut transcripts: BTreeMap<&str, Following> = BTreeMap::new();
    let mut at_work = BTreeSet::new();
    for &(entry, of, update, kind) in &updates {
        let following = transcripts.entry(of).or_default();
        // The host's own, which runs on whatever the agent says of its work.
        if let Some(id) = progress_row(update) {
            if update["status"] == "in_progress" {
                latest.insert(("progress", Some(id)), entry);
            } else {
                latest.remove(&("progress", Some(id)));
            }
            continue;
        }
        following.hear(entry, update, kind);
        if of != session {
            if kind == "state_update" {
                if update["state"] == "idle" {
                    at_work.remove(of);
                } else {
                    at_work.insert(of);
                }
            }
            continue;
        }
        match kind {
            "config_option_update" | "available_commands_update" => {
                latest.insert((kind, None), entry);
            }
            "state_update" if update["state"] == "idle" => {
                at_work.retain(|id| lists(update, "subagent", "sessionId", id));
            }
            "subagent_update" => {
                let state = update["state"]["state"].as_str();
                match (update["sessionId"].as_str(), state) {
                    (Some(id), Some("idle")) => {
                        at_work.remove(id);
                    }
                    (Some(id), Some(_)) => {
                        at_work.insert(id);
                    }
                    _ => {}
                }
            }
            "usage_update" => {
                latest.insert((kind, None), entry);
                // What one leaves out stays as it was.
                for said in ["used", "size", "cost"] {
                    if update.get(said).is_some() {
                        latest.insert((kind, Some(said)), entry);
                    }
                }
            }
            // One without a title leaves the title as it was.
            "session_info_update" if update.get("title").is_some() => {
                latest.insert((kind, None), entry);
            }
            "plan_update" => {
                latest.insert((kind, update["plan"]["planId"].as_str()), entry);
            }
            "plan_removed" => {
                latest.remove(&("plan_update", update["planId"].as_str()));
            }
            _ => {}
        }
    }
    let state = transcripts
        .get(session)
        .map_or(&Value::Null, Following::state);
    let working = |id: &str| at_work.contains(id) || lists(state, "subagent", "sessionId", id);
    let work = updates.iter().filter(|(entry, of, update, kind)| {
        let following = &transcripts[of];
        if *of == session && *kind == "subagent_update" {
            return update["sessionId"].as_str().is_some_and(working);
        }
        (*of == session || working(of))
            && (following.tells_of_work(update, kind)
                || [following.state, following.turn]
                    .into_iter()
                    .flatten()
                    .any(|kept| kept.seq == entry.seq))
    });
    let mut entries: Vec<Entry> = latest
        .into_values()
        .chain(work.map(|(entry, ..)| *entry))
        .cloned()
        .collect();
    entries.sort_by_key(|entry| entry.seq);
    entries.dedup_by_key(|entry| entry.seq);
    SessionReply::Standing { entries }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn what_stands_is_the_latest_of_each_thing_the_session_said_before_the_entry_named() {
        let of = |session: &str, update: Value| json!({"method": "session/update", "params": {"sessionId": session, "update": update}});
        let own = |update: Value| of("s1", update);
        let plan = |id: &str| own(json!({"sessionUpdate": "plan_update", "plan": {"planId": id}}));
        let log: Vec<Entry> = [
            own(json!({"sessionUpdate": "session_info_update", "title": "Named"})),
            own(json!({"sessionUpdate": "config_option_update", "configOptions": [1]})),
            own(json!({"sessionUpdate": "config_option_update", "configOptions": [2]})),
            own(json!({"sessionUpdate": "available_commands_update"})),
            own(json!({"sessionUpdate": "usage_update"})),
            plan("kept"),
            plan("gone"),
            own(json!({"sessionUpdate": "plan_removed", "planId": "gone"})),
            own(json!({"sessionUpdate": "state_update", "state": "running"})),
            of(
                "child",
                json!({"sessionUpdate": "state_update", "state": "idle"}),
            ),
            own(json!({"sessionUpdate": "session_info_update"})),
            own(json!({"sessionUpdate": "agent_message_chunk"})),
            json!({"method": "session/prompt", "params": {"sessionId": "s1"}}),
            own(json!({"sessionUpdate": "state_update", "state": "idle"})),
        ]
        .into_iter()
        .zip(1..)
        .map(|(acp, seq)| Entry { seq, at: 0, acp })
        .collect();
        let seqs = |before| match standing(&log, "s1", before) {
            SessionReply::Standing { entries } => {
                entries.iter().map(|entry| entry.seq).collect::<Vec<_>>()
            }
            other => panic!("expected what stands, got {other:?}"),
        };

        assert_eq!(seqs(14), vec![1, 3, 4, 5, 6, 9]);
        assert_eq!(seqs(8), vec![1, 3, 4, 5, 6, 7]);
        assert_eq!(seqs(1), Vec::<u64>::new());
    }

    #[test]
    fn what_stands_tells_the_latest_of_each_progress_row_still_running_once_the_turn_is_over() {
        let own = |update: Value| json!({"method": "session/update", "params": {"sessionId": "s1", "update": update}});
        let row = |id: &str, status: &str| {
            own(
                json!({"sessionUpdate": "tool_call_update", "toolCallId": format!("adroit-progress-{id}"), "status": status}),
            )
        };
        let log: Vec<Entry> = [
            row("a", "in_progress"),
            row("b", "in_progress"),
            row("a", "in_progress"),
            row("b", "completed"),
            own(json!({"sessionUpdate": "state_update", "state": "idle", "background": []})),
            row("a", "in_progress"),
            own(json!({"sessionUpdate": "agent_message_chunk"})),
        ]
        .into_iter()
        .zip(1..)
        .map(|(acp, seq)| Entry { seq, at: 0, acp })
        .collect();
        let seqs = |before| match standing(&log, "s1", before) {
            SessionReply::Standing { entries } => {
                entries.iter().map(|entry| entry.seq).collect::<Vec<_>>()
            }
            other => panic!("expected what stands, got {other:?}"),
        };

        assert_eq!(seqs(8), vec![5, 6]);
        assert_eq!(seqs(4), vec![2, 3]);
    }

    #[test]
    fn what_stands_keeps_what_a_later_usage_left_unsaid() {
        let usage = |mut said: Value| {
            said["sessionUpdate"] = json!("usage_update");
            json!({"method": "session/update", "params": {"sessionId": "s1", "update": said}})
        };
        let log: Vec<Entry> = [
            usage(json!({"cost": {"amount": 1}})),
            usage(json!({"cost": {"amount": 2}})),
            usage(json!({"used": 1, "size": 9})),
            usage(json!({"used": null})),
            usage(json!({})),
            usage(json!({})),
        ]
        .into_iter()
        .zip(1..)
        .map(|(acp, seq)| Entry { seq, at: 0, acp })
        .collect();
        let seqs = |before| match standing(&log, "s1", before) {
            SessionReply::Standing { entries } => {
                entries.iter().map(|entry| entry.seq).collect::<Vec<_>>()
            }
            other => panic!("expected what stands, got {other:?}"),
        };

        assert_eq!(seqs(7), vec![2, 3, 4, 6]);
        assert_eq!(seqs(3), vec![2]);
    }

    #[test]
    fn what_stands_tells_of_the_work_still_running_in_the_background_and_no_other() {
        let own = |update: Value| json!({"method": "session/update", "params": {"sessionId": "s1", "update": update}});
        let state = |background: Value| {
            own(json!({"sessionUpdate": "state_update", "state": "idle", "background": background}))
        };
        let terminal = json!({"type": "terminal", "terminalId": "t1"});
        let ended = json!({"type": "terminal", "terminalId": "t2"});
        let subagent = json!({"type": "subagent", "sessionId": "a1"});
        let log: Vec<Entry> = [
            own(json!({"sessionUpdate": "terminal_update", "terminalId": "t1"})),
            own(json!({"sessionUpdate": "terminal_update", "terminalId": "t2"})),
            own(json!({"sessionUpdate": "subagent_update", "sessionId": "a1"})),
            own(json!({"sessionUpdate": "subagent_update", "sessionId": "a2"})),
            state(json!([terminal, ended, subagent])),
            state(json!([terminal, subagent])),
            own(json!({"sessionUpdate": "terminal_output_chunk", "terminalId": "t1"})),
            own(json!({"sessionUpdate": "terminal_output_chunk", "terminalId": "t2"})),
        ]
        .into_iter()
        .zip(1..)
        .map(|(acp, seq)| Entry { seq, at: 0, acp })
        .collect();

        let SessionReply::Standing { entries } = standing(&log, "s1", 9) else {
            panic!("expected what stands");
        };

        assert_eq!(
            entries.iter().map(|entry| entry.seq).collect::<Vec<_>>(),
            vec![1, 3, 6, 7]
        );
    }

    #[test]
    fn what_stands_tells_of_the_tools_still_running_with_their_terminals() {
        let own = |update: Value| json!({"method": "session/update", "params": {"sessionId": "s1", "update": update}});
        let tool = |id: &str, status: &str| {
            own(json!({"sessionUpdate": "tool_call_update", "toolCallId": id, "status": status}))
        };
        let log: Vec<Entry> = [
            tool("cut short", "in_progress"),
            own(json!({"sessionUpdate": "state_update", "state": "idle"})),
            own(json!({"sessionUpdate": "state_update", "state": "running"})),
            tool("done", "in_progress"),
            tool("open", "in_progress"),
            own(json!({"sessionUpdate": "tool_call_update", "toolCallId": "open", "content": [{"type": "terminal", "terminalId": "t1"}]})),
            own(json!({"sessionUpdate": "tool_call_content_chunk", "toolCallId": "open"})),
            own(json!({"sessionUpdate": "terminal_update", "terminalId": "t1"})),
            own(json!({"sessionUpdate": "terminal_output_chunk", "terminalId": "t1"})),
            own(json!({"sessionUpdate": "terminal_update", "terminalId": "t2"})),
            tool("done", "completed"),
            tool("open", "completed"),
        ]
        .into_iter()
        .zip(1..)
        .map(|(acp, seq)| Entry { seq, at: 0, acp })
        .collect();
        let seqs = |before| match standing(&log, "s1", before) {
            SessionReply::Standing { entries } => {
                entries.iter().map(|entry| entry.seq).collect::<Vec<_>>()
            }
            other => panic!("expected what stands, got {other:?}"),
        };

        assert_eq!(seqs(12), vec![3, 5, 6, 7, 8, 9]);
        assert_eq!(seqs(13), vec![3]);
        assert_eq!(seqs(3), vec![2]);
    }

    #[test]
    fn what_stands_tells_of_a_tool_the_turn_left_running_in_the_background() {
        let own = |update: Value| json!({"method": "session/update", "params": {"sessionId": "s1", "update": update}});
        let tool = |id: &str| {
            own(
                json!({"sessionUpdate": "tool_call_update", "toolCallId": id, "status": "in_progress"}),
            )
        };
        let log: Vec<Entry> = [
            tool("left"),
            tool("kept"),
            own(json!({"sessionUpdate": "state_update", "state": "idle", "background": [{"type": "tool_call", "toolCallId": "kept"}]})),
        ]
        .into_iter()
        .zip(1..)
        .map(|(acp, seq)| Entry { seq, at: 0, acp })
        .collect();

        let SessionReply::Standing { entries } = standing(&log, "s1", 4) else {
            panic!("expected what stands");
        };

        assert_eq!(
            entries.iter().map(|entry| entry.seq).collect::<Vec<_>>(),
            vec![2, 3]
        );
    }

    #[test]
    fn what_stands_takes_a_tool_that_never_said_how_it_is_for_one_yet_to_run() {
        let own = |update: Value| json!({"method": "session/update", "params": {"sessionId": "s1", "update": update}});
        let tool = |id: &str| own(json!({"sessionUpdate": "tool_call_update", "toolCallId": id}));
        let log: Vec<Entry> = [
            tool("pending"),
            own(json!({"sessionUpdate": "tool_call_update", "toolCallId": "done", "status": "completed"})),
            tool("done"),
        ]
        .into_iter()
        .zip(1..)
        .map(|(acp, seq)| Entry { seq, at: 0, acp })
        .collect();

        let SessionReply::Standing { entries } = standing(&log, "s1", 4) else {
            panic!("expected what stands");
        };

        assert_eq!(
            entries.iter().map(|entry| entry.seq).collect::<Vec<_>>(),
            vec![1]
        );
    }

    #[test]
    fn what_stands_tells_where_the_turn_still_running_began() {
        let state = |state: &str| json!({"method": "session/update", "params": {"sessionId": "s1", "update": {"sessionUpdate": "state_update", "state": state}}});
        let log: Vec<Entry> = [
            state("running"),
            state("idle"),
            state("running"),
            state("requires_action"),
            state("running"),
            state("idle"),
        ]
        .into_iter()
        .zip(1..)
        .map(|(acp, seq)| Entry { seq, at: 0, acp })
        .collect();
        let seqs = |before| match standing(&log, "s1", before) {
            SessionReply::Standing { entries } => {
                entries.iter().map(|entry| entry.seq).collect::<Vec<_>>()
            }
            other => panic!("expected what stands, got {other:?}"),
        };

        assert_eq!(seqs(6), vec![3, 5]);
        assert_eq!(seqs(7), vec![6]);
    }

    #[test]
    fn what_stands_tells_of_the_subagents_at_work_and_the_tools_they_run() {
        let of = |session: &str, update: Value| json!({"method": "session/update", "params": {"sessionId": session, "update": update}});
        let subagent = |id: &str, state: &str| {
            of(
                "s1",
                json!({"sessionUpdate": "subagent_update", "sessionId": id, "state": {"state": state}}),
            )
        };
        let tool = |session: &str, id: &str, status: &str| {
            of(
                session,
                json!({"sessionUpdate": "tool_call_update", "toolCallId": id, "status": status}),
            )
        };
        let log: Vec<Entry> = [
            of(
                "s1",
                json!({"sessionUpdate": "state_update", "state": "running"}),
            ),
            subagent("ended", "running"),
            subagent("busy", "running"),
            tool("ended", "same id", "in_progress"),
            tool("busy", "same id", "in_progress"),
            tool("busy", "done", "in_progress"),
            tool("busy", "done", "completed"),
            of(
                "busy",
                json!({"sessionUpdate": "state_update", "state": "running"}),
            ),
            of("busy", json!({"sessionUpdate": "agent_message_chunk"})),
            subagent("ended", "idle"),
            of(
                "s1",
                json!({"sessionUpdate": "state_update", "state": "idle", "background": []}),
            ),
        ]
        .into_iter()
        .zip(1..)
        .map(|(acp, seq)| Entry { seq, at: 0, acp })
        .collect();
        let seqs = |before| match standing(&log, "s1", before) {
            SessionReply::Standing { entries } => {
                entries.iter().map(|entry| entry.seq).collect::<Vec<_>>()
            }
            other => panic!("expected what stands, got {other:?}"),
        };

        assert_eq!(seqs(11), vec![1, 3, 5, 8]);
        assert_eq!(seqs(12), vec![11]);
    }
}
