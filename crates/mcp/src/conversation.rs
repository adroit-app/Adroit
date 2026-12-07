//! A session's conversation as words, read from the ACP messages its log
//! holds: what the user prompted and what the agent answered.

use serde_json::Value;

/// Who said a message.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Speaker {
    User,
    Agent,
}

impl Speaker {
    pub fn name(self) -> &'static str {
        match self {
            Self::User => "user",
            Self::Agent => "agent",
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Message {
    pub from: Speaker,
    pub text: String,
}

/// The messages `acp` holds, in order: each prompt, and each message one
/// speaker sent, its chunks joined, or replaced by the whole of it. Chunks
/// that name no message go on the one before when the same speaker sent it.
/// Tool calls, plans and anything else not words are left out.
pub fn messages<'a>(acp: impl IntoIterator<Item = &'a Value>) -> Vec<Message> {
    // Each message, and the id the agent gave it.
    let mut said: Vec<(Option<String>, Message)> = Vec::new();
    // Where the prompts are, which the agent may tell back.
    let mut prompted: Vec<usize> = Vec::new();
    for message in acp {
        match message["method"].as_str() {
            Some("session/prompt") => {
                let text = texts(message["params"]["prompt"].as_array().into_iter().flatten());
                prompted.push(said.len());
                said.push((
                    None,
                    Message {
                        from: Speaker::User,
                        text,
                    },
                ));
            }
            Some("session/update") => {
                let update = &message["params"]["update"];
                let (from, whole) = match update["sessionUpdate"].as_str() {
                    Some("user_message_chunk") => (Speaker::User, false),
                    Some("agent_message_chunk") => (Speaker::Agent, false),
                    Some("user_message") => (Speaker::User, true),
                    Some("agent_message") => (Speaker::Agent, true),
                    _ => continue,
                };
                let id = update["messageId"].as_str().map(str::to_string);
                let at = match &id {
                    Some(_) => said.iter().rposition(|(known, _)| *known == id),
                    None => said
                        .len()
                        .checked_sub(1)
                        .filter(|last| said[*last].0.is_none() && said[*last].1.from == from),
                };
                // A prompt the agent tells back as the user's message is that
                // message: it takes the id and what the agent says it holds.
                let told_back = || {
                    let last = said.len().checked_sub(1)?;
                    let (known, message) = &said[last];
                    (id.is_some()
                        && known.is_none()
                        && from == Speaker::User
                        && message.from == Speaker::User
                        && prompted.contains(&last))
                    .then_some(last)
                };
                let at = match at.or_else(told_back) {
                    Some(at) if said[at].0.is_none() && id.is_some() => {
                        said[at].0.clone_from(&id);
                        prompted.retain(|one| *one != at);
                        said[at].1.text.clear();
                        Some(at)
                    }
                    at => at,
                };
                let at = at.unwrap_or_else(|| {
                    said.push((
                        id,
                        Message {
                            from,
                            text: String::new(),
                        },
                    ));
                    said.len() - 1
                });
                let text = &mut said[at].1.text;
                if !whole {
                    text.push_str(&texts([&update["content"]]));
                } else if let Some(content) = update["content"].as_array() {
                    *text = texts(content);
                } else if update["content"].is_null() && update.get("content").is_some() {
                    text.clear();
                }
            }
            _ => {}
        }
    }
    said.into_iter().map(|(_, message)| message).collect()
}

fn texts<'a>(blocks: impl IntoIterator<Item = &'a Value>) -> String {
    blocks
        .into_iter()
        .filter(|block| block["type"] == "text")
        .filter_map(|block| block["text"].as_str())
        .collect()
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn chunk(kind: &str, text: &str) -> Value {
        json!({"jsonrpc": "2.0", "method": "session/update", "params": {
            "sessionId": "s1",
            "update": {"sessionUpdate": kind, "content": {"type": "text", "text": text}},
        }})
    }

    #[test]
    fn a_prompt_and_the_chunks_answering_it_are_two_messages() {
        let acp = [
            json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt", "params": {
                "sessionId": "s1",
                "prompt": [{"type": "text", "text": "Fix "}, {"type": "image", "data": "…"}, {"type": "text", "text": "the login"}],
            }}),
            chunk("agent_message_chunk", "On "),
            chunk("agent_message_chunk", "it."),
        ];

        assert_eq!(
            messages(&acp),
            [
                Message {
                    from: Speaker::User,
                    text: "Fix the login".into()
                },
                Message {
                    from: Speaker::Agent,
                    text: "On it.".into()
                },
            ]
        );
    }

    fn update(update: Value) -> Value {
        json!({"jsonrpc": "2.0", "method": "session/update", "params": {"sessionId": "s1", "update": update}})
    }

    #[test]
    fn chunks_of_different_messages_stay_apart_and_a_whole_message_replaces_its_chunks() {
        let text = |text: &str| json!({"type": "text", "text": text});
        let acp = [
            update(
                json!({"sessionUpdate": "agent_message_chunk", "messageId": "a", "content": text("Found ")}),
            ),
            update(
                json!({"sessionUpdate": "agent_message_chunk", "messageId": "a", "content": text("it")}),
            ),
            update(
                json!({"sessionUpdate": "agent_message_chunk", "messageId": "b", "content": text("Fixed")}),
            ),
            update(
                json!({"sessionUpdate": "agent_message", "messageId": "a", "content": [text("Found the bug")]}),
            ),
            update(
                json!({"sessionUpdate": "user_message", "messageId": "u", "content": [text("Thanks")]}),
            ),
        ];

        assert_eq!(
            messages(&acp),
            [
                Message {
                    from: Speaker::Agent,
                    text: "Found the bug".into()
                },
                Message {
                    from: Speaker::Agent,
                    text: "Fixed".into()
                },
                Message {
                    from: Speaker::User,
                    text: "Thanks".into()
                },
            ]
        );
    }

    #[test]
    fn a_prompt_the_agent_tells_back_is_one_message() {
        let text = |text: &str| json!({"type": "text", "text": text});
        let acp = [
            json!({"jsonrpc": "2.0", "id": 1, "method": "session/prompt", "params": {"prompt": [text("Hi")]}}),
            update(
                json!({"sessionUpdate": "user_message", "messageId": "u", "content": [text("Hi")]}),
            ),
            json!({"jsonrpc": "2.0", "id": 2, "method": "session/prompt", "params": {"prompt": [text("Again")]}}),
            update(
                json!({"sessionUpdate": "user_message_chunk", "messageId": "v", "content": text("Again")}),
            ),
        ];

        assert_eq!(
            messages(&acp),
            [
                Message {
                    from: Speaker::User,
                    text: "Hi".into()
                },
                Message {
                    from: Speaker::User,
                    text: "Again".into()
                },
            ]
        );
    }

    #[test]
    fn what_is_not_words_neither_shows_nor_splits_a_message() {
        let acp = [
            chunk("agent_message_chunk", "Reading "),
            json!({"jsonrpc": "2.0", "method": "session/update", "params": {
                "update": {"sessionUpdate": "tool_call", "title": "Read"},
            }}),
            json!({"jsonrpc": "2.0", "id": 1, "result": {"stopReason": "end_turn"}}),
            chunk("agent_message_chunk", "the file."),
            chunk("user_message_chunk", "Thanks"),
        ];

        assert_eq!(
            messages(&acp),
            [
                Message {
                    from: Speaker::Agent,
                    text: "Reading the file.".into()
                },
                Message {
                    from: Speaker::User,
                    text: "Thanks".into()
                },
            ]
        );
    }
}
