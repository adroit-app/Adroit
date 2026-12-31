//! MCP over standard input and output: newline-delimited JSON-RPC, answering
//! `initialize`, `ping`, `tools/list` and `tools/call`.

use std::io;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};

use crate::tools::{Adroit, call, tools};

/// The revisions of MCP served, oldest first: the client's is answered with
/// when served, the newest otherwise.
const REVISIONS: &[&str] = &["2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25"];

const INSTRUCTIONS: &str = "You run in an Adroit session. These tools reach the machine's other \
Adroit sessions: list them, start one with a prompt, prompt one, read what one said, or stop one. \
Each is shown to the user in Adroit. A `#` and a short code in the user's words, such as `#k2m4`, \
name the session with that code. The user cannot talk with you while your turn runs: do yourself only simple work that is over in a \
few minutes, with your own subagents for its parts, and start a session for work that is complex or takes longer, \
unless you are yourself the child it was given to. Once you know that what this conversation is about belongs to \
one repository, move your session there with move_session, above all out of scratch: there start_session refuses a child outside scratch \
until you have moved, or said with stays_in_scratch that you stay. Give work in a different context \
or another repository than this conversation's to another session too, in the folder it belongs to. Name the model of a session you start: \
the one of those models lists that fits what the work asks. A session you start is your child: you manage it for the user, \
with children, answer_child and continue_session, and are told when its turn ends or it needs something. For multi-step work, keep your plan and progress current \
with timeline_tasks instead of a private to-do list; the user follows that timeline in Adroit. \
Each time you update it, check that your session's name still says what the work is now, and \
change it with rename_session when it does not.";

/// Serves the tools to the agent of the session `caller` until it closes
/// `read`.
pub async fn serve(
    read: impl AsyncRead + Unpin,
    mut write: impl AsyncWrite + Unpin,
    adroit: &impl Adroit,
    caller: &str,
) -> io::Result<()> {
    let mut lines = BufReader::new(read).lines();
    while let Some(line) = lines.next_line().await? {
        if line.trim().is_empty() {
            continue;
        }
        let Some(answer) = answer(&line, adroit, caller).await else {
            continue;
        };
        let mut out = serde_json::to_vec(&answer)?;
        out.push(b'\n');
        write.write_all(&out).await?;
        write.flush().await?;
    }
    Ok(())
}

/// The answer to the message `line`; none to a notification.
pub async fn answer(line: &str, adroit: &impl Adroit, caller: &str) -> Option<Value> {
    let Ok(message) = serde_json::from_str::<Value>(line) else {
        return Some(error(Value::Null, -32700, "the message is not JSON"));
    };
    let id = message.get("id")?.clone();
    let params = &message["params"];
    if let Some(answer) = discovery(&message) {
        return Some(answer);
    }
    let result = match message["method"].as_str() {
        Some("tools/call") => {
            let Some(name) = params["name"].as_str() else {
                return Some(error(id, -32602, "tools/call names no tool"));
            };
            if !tools()
                .as_array()
                .is_some_and(|tools| tools.iter().any(|tool| tool["name"] == name))
            {
                return Some(error(id, -32602, &format!("there is no tool named {name}")));
            }
            let arguments = params.get("arguments").cloned().unwrap_or(json!({}));
            let result = match authorize(adroit, name, params).await {
                Ok(()) => call(adroit, caller, name, &arguments).await,
                Err(reason) => Err(reason),
            };
            let (text, failed) = match result {
                Ok(text) => (text, false),
                Err(reason) => (reason, true),
            };
            json!({"content": [{"type": "text", "text": text}], "isError": failed})
        }
        Some(method) => return Some(error(id, -32601, &format!("no method {method}"))),
        None => return Some(error(id, -32600, "the request names no method")),
    };
    Some(json!({"jsonrpc": "2.0", "id": id, "result": result}))
}

async fn authorize(adroit: &impl Adroit, name: &str, params: &Value) -> Result<(), String> {
    if matches!(
        name,
        "models"
            | "sessions"
            | "children"
            | "read_session"
            | "timeline"
            | "terminals"
            | "terminal_screen"
    ) {
        return Ok(());
    }
    match params.get("_meta").and_then(|meta| meta.get("threadId")) {
        None => Ok(()),
        Some(Value::String(thread)) if !thread.is_empty() => adroit.authorize_thread(thread).await,
        Some(_) => Err("`_meta.threadId` is a nonempty string".into()),
    }
}

fn error(id: Value, code: i64, message: &str) -> Value {
    json!({"jsonrpc": "2.0", "id": id, "error": {"code": code, "message": message}})
}

/// Discovery requires no session operations, so an agent may initialize
/// its MCP client while its own ACP session is still opening.
pub fn discovery(message: &Value) -> Option<Value> {
    let id = message.get("id")?;
    let params = &message["params"];
    let result = match message["method"].as_str() {
        Some("initialize") => {
            let asked = params["protocolVersion"].as_str();
            let revision = REVISIONS
                .iter()
                .find(|revision| Some(**revision) == asked)
                .or(REVISIONS.last())
                .copied();
            json!({
                "protocolVersion": revision,
                "capabilities": {"tools": {}},
                "serverInfo": {"name": "adroit", "version": env!("CARGO_PKG_VERSION")},
                "instructions": INSTRUCTIONS,
            })
        }
        Some("ping") => json!({}),
        Some("tools/list") => json!({"tools": tools()}),
        _ => return None,
    };
    Some(json!({"jsonrpc":"2.0", "id":id, "result":result}))
}

#[cfg(test)]
mod tests {
    use tokio::io::duplex;

    use super::*;
    use crate::tools::tests::{Fake, session};

    /// What the server answers to `requests`, one line each, in order.
    async fn exchange(fake: &Fake, requests: &[Value]) -> Vec<Value> {
        let mut input = String::new();
        for request in requests {
            input.push_str(&request.to_string());
            input.push('\n');
        }
        let (mut out, read_out) = duplex(1 << 16);
        serve(input.as_bytes(), &mut out, fake, "me").await.unwrap();
        drop(out);
        let mut answers = Vec::new();
        let mut lines = BufReader::new(read_out).lines();
        while let Some(line) = lines.next_line().await.unwrap() {
            answers.push(serde_json::from_str(&line).unwrap());
        }
        answers
    }

    #[tokio::test]
    async fn the_client_s_revision_is_kept_when_served_and_the_newest_given_otherwise() {
        let answers = exchange(
            &Fake::default(),
            &[
                json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18"}}),
                json!({"jsonrpc": "2.0", "method": "notifications/initialized"}),
                json!({"jsonrpc": "2.0", "id": 2, "method": "initialize", "params": {"protocolVersion": "2099-01-01"}}),
            ],
        )
        .await;

        assert_eq!(answers.len(), 2);
        assert_eq!(answers[0]["result"]["protocolVersion"], "2025-06-18");
        assert_eq!(answers[0]["result"]["serverInfo"]["name"], "adroit");
        assert_eq!(answers[0]["result"]["capabilities"], json!({"tools": {}}));
        assert_eq!(answers[1]["result"]["protocolVersion"], "2025-11-25");
    }

    #[tokio::test]
    async fn the_tools_are_listed_and_called_with_failures_told_as_errors() {
        let fake = Fake {
            sessions: vec![session("me", true, false)],
            ..Fake::default()
        };

        let answers = exchange(
            &fake,
            &[
                json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}),
                json!({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "sessions", "arguments": {}}}),
                json!({"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "send", "arguments": {"to": "me", "body": "x"}}}),
            ],
        )
        .await;

        let names: Vec<&str> = answers[0]["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect();
        assert_eq!(
            names,
            [
                "models",
                "sessions",
                "start_session",
                "move_session",
                "children",
                "answer_child",
                "continue_session",
                "send",
                "request",
                "propose_relay",
                "read_session",
                "rename_session",
                "wait_for_user",
                "sleep_session",
                "close_session",
                "timeline_tasks",
                "timeline",
                "progress",
                "stop_session",
                "terminals",
                "start_terminal",
                "terminal_input",
                "terminal_screen",
                "watch_terminal",
                "stop_terminal"
            ]
        );
        assert_eq!(answers[1]["result"]["isError"], false);
        assert_eq!(answers[2]["result"]["isError"], true);
        assert_eq!(
            answers[2]["result"]["content"][0]["text"],
            "a session cannot prompt itself"
        );
    }

    #[tokio::test]
    async fn an_agent_is_told_to_sleep_unasked_once_done_and_to_close_only_when_told() {
        let answers = exchange(
            &Fake::default(),
            &[json!({"jsonrpc": "2.0", "id": 1, "method": "tools/list"})],
        )
        .await;

        let described = |name: &str| {
            answers[0]["result"]["tools"]
                .as_array()
                .unwrap()
                .iter()
                .find(|tool| tool["name"] == name)
                .unwrap()["description"]
                .as_str()
                .unwrap()
                .to_string()
        };
        let sleep = described("sleep_session");
        assert!(sleep.contains("on your own"), "{sleep}");
        assert!(sleep.contains("Never ask whether to"), "{sleep}");
        let close = described("close_session");
        assert!(close.contains("only when the user told you to"), "{close}");
    }

    #[tokio::test]
    async fn an_agent_is_told_to_keep_the_session_name_in_step_with_its_plan() {
        let answers = exchange(
            &Fake::default(),
            &[
                json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-11-25"}}),
                json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
            ],
        )
        .await;

        let instructions = answers[0]["result"]["instructions"].as_str().unwrap();
        assert!(instructions.contains("rename_session"), "{instructions}");
        assert!(
            instructions.contains("such as `#k2m4`, name the session with that code"),
            "{instructions}"
        );
        let plan = answers[1]["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|tool| tool["name"] == "timeline_tasks")
            .unwrap();
        let description = plan["description"].as_str().unwrap();
        assert!(description.contains("rename_session"), "{description}");
    }

    #[tokio::test]
    async fn an_agent_is_told_to_give_long_work_and_work_in_another_context_a_session_of_its_own() {
        let answers = exchange(
            &Fake::default(),
            &[
                json!({"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-11-25"}}),
                json!({"jsonrpc": "2.0", "id": 2, "method": "tools/list"}),
            ],
        )
        .await;

        let instructions = answers[0]["result"]["instructions"].as_str().unwrap();
        let start = answers[1]["result"]["tools"]
            .as_array()
            .unwrap()
            .iter()
            .find(|tool| tool["name"] == "start_session")
            .unwrap();
        for told in [instructions, start["description"].as_str().unwrap()] {
            assert!(
                told.contains("a different context or another repository"),
                "{told}"
            );
            assert!(told.contains("subagents"), "{told}");
            assert!(told.contains("complex or takes longer"), "{told}");
        }
    }

    #[tokio::test]
    async fn what_is_not_a_known_request_is_refused_as_json_rpc_says() {
        let answers = exchange(
            &Fake::default(),
            &[
                json!({"jsonrpc": "2.0", "id": 1, "method": "resources/list"}),
                json!({"jsonrpc": "2.0", "id": 2, "method": "ping"}),
                json!({"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "nothing", "arguments": {}}}),
            ],
        )
        .await;

        assert_eq!(answers[0]["error"]["code"], -32601);
        assert_eq!(answers[1]["result"], json!({}));
        assert_eq!(answers[2]["error"]["code"], -32602);
    }
    #[tokio::test]
    async fn a_subagent_cannot_act_for_its_parent_even_when_the_arguments_name_the_parent() {
        for (name, arguments) in [
            (
                "send",
                json!({"to": "other", "body": "do it", "_meta": {"threadId": "me"}}),
            ),
            (
                "start_session",
                json!({"cwd": "/work", "agent": "codex", "prompt": "do it"}),
            ),
            ("request", json!({"to":"other", "body":"do it"})),
            (
                "propose_relay",
                json!({"to":["other"], "body":"User words"}),
            ),
            ("stop_session", json!({"id": "other"})),
            ("start_terminal", json!({"cwd":"/work"})),
            (
                "terminal_input",
                json!({"id":"one","text":"forged","keys":["enter"]}),
            ),
            ("stop_terminal", json!({"id":"one"})),
            ("watch_terminal", json!({"id":"one"})),
            ("rename_session", json!({"name":"Child name"})),
            ("wait_for_user", json!({})),
            ("progress", json!({"title":"Forged","file":"/tmp/p"})),
            ("move_session", json!({"cwd":"/work"})),
            ("sleep_session", json!({})),
            ("close_session", json!({})),
            (
                "timeline_tasks",
                json!({"ops":[{"op":"add","id":"goal","title":"Forged parent plan"}]}),
            ),
        ] {
            let fake = Fake::default();
            let answer = answer(
                &json!({"jsonrpc":"2.0", "id":1,"method":"tools/call", "params":{
                    "name":name,"arguments":arguments,"_meta":{"threadId":"child"}
                }})
                .to_string(),
                &fake,
                "me",
            )
            .await
            .unwrap();
            assert_eq!(answer["result"]["isError"], true, "{name}: {answer}");
            assert!(fake.asked.borrow().is_empty(), "{name}");
        }
    }

    #[tokio::test]
    async fn a_child_can_read_but_only_the_parent_or_an_older_client_can_act() {
        for (name, arguments, thread) in [
            ("terminals", json!({}), Some("child")),
            ("terminal_screen", json!({"id":"one"}), Some("child")),
            ("models", json!({}), Some("child")),
            ("sessions", json!({}), Some("child")),
            ("timeline", json!({}), Some("child")),
            ("read_session", json!({"id":"other"}), Some("child")),
            ("send", json!({"to":"other", "body":"parent"}), Some("me")),
            ("send", json!({"to":"other", "body":"older client"}), None),
        ] {
            let fake = Fake::default();
            let mut request =
                json!({"id":1,"method":"tools/call", "params":{"name":name,"arguments":arguments}});
            if let Some(thread) = thread {
                request["params"]["_meta"] = json!({"threadId":thread});
            }
            let answer = answer(&request.to_string(), &fake, "me").await.unwrap();
            assert_eq!(answer["result"]["isError"], false, "{name}: {answer}");
        }
    }

    #[tokio::test]
    async fn malformed_thread_metadata_never_downgrades_an_action_to_an_older_client() {
        for thread in [json!(null), json!(""), json!(42), json!(["me"])] {
            let fake = Fake::default();
            let answer = answer(&json!({"id":1,"method":"tools/call", "params":{
                "name":"send","arguments":{"to":"other","body":"do it"},"_meta":{"threadId":thread}
            }}).to_string(), &fake, "me").await.unwrap();
            assert_eq!(answer["result"]["isError"], true, "{thread}: {answer}");
            assert!(fake.asked.borrow().is_empty());
        }
    }
}
