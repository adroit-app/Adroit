//! The turns a session's log holds, and waiting for the one under way to end.

use super::*;

/// The turns `acp` holds, the last `count` of them: each begins with a
/// prompt, and holds what the agent answered until the next. What the agent
/// said before any prompt is a turn of its own, with no prompt.
pub(super) fn turns<'a>(acp: impl IntoIterator<Item = &'a Value>, count: usize) -> Vec<Value> {
    let mut turns: Vec<(Option<String>, Option<String>)> = Vec::new();
    for message in messages(acp) {
        match message.from {
            Speaker::User => turns.push((Some(message.text), None)),
            Speaker::Agent => {
                if turns.is_empty() {
                    turns.push((None, None));
                }
                let reply = &mut turns.last_mut().expect("a turn").1;
                match reply {
                    Some(reply) => {
                        reply.push_str("\n\n");
                        reply.push_str(&message.text);
                    }
                    None => *reply = Some(message.text),
                }
            }
        }
    }
    let skip = turns.len().saturating_sub(count);
    turns
        .into_iter()
        .enumerate()
        .skip(skip)
        .map(|(at, (prompt, reply))| json!({"turn": at + 1, "prompt": prompt, "reply": reply}))
        .collect()
}

/// Whether a session's turn has ended, followed through its log from the
/// last turn it completed.
#[derive(Debug)]
struct Turn {
    /// The agent tells when its turns run and end; one that does not ends a
    /// turn with an answer the log does not hold.
    tells: bool,
    /// The agent's id of the session; its subagents tell of turns of their own.
    session: String,
    asked: bool,
    working: bool,
    waiting: bool,
}

impl Turn {
    fn new(tells: bool, session: &str, state: Option<SessionState>, waiting: bool) -> Self {
        Self {
            tells,
            session: session.to_string(),
            asked: false,
            working: matches!(state, Some(SessionState::Starting | SessionState::Working)),
            waiting: waiting || state == Some(SessionState::Waiting),
        }
    }

    fn observe(&mut self, acp: &Value) {
        match acp["method"].as_str() {
            Some("session/prompt") if self.tells => self.asked = true,
            Some("session/request_permission" | "elicitation/create")
                if acp.get("id").is_some() =>
            {
                self.waiting = true
            }
            Some("session/update")
                if acp["params"]["sessionId"] == self.session
                    && acp["params"]["update"]["sessionUpdate"] == "state_update" =>
            {
                match acp["params"]["update"]["state"].as_str() {
                    Some("running") => {
                        self.asked = false;
                        self.working = true;
                    }
                    Some("requires_action") => self.waiting = true,
                    Some("idle") => {
                        self.asked = false;
                        self.working = false;
                        self.waiting = false;
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    /// Takes what the host says stands now over what the log told before
    /// it: an answer to the user's question is not logged.
    fn settle(&mut self, state: Option<SessionState>, waiting: bool) {
        self.working = matches!(state, Some(SessionState::Starting | SessionState::Working));
        self.waiting = waiting || state == Some(SessionState::Waiting);
    }

    fn ended(&self) -> bool {
        self.waiting || !(self.asked || self.working)
    }
}
pub async fn wait(
    state: &Path,
    name: &str,
    timeout: Duration,
    as_json: bool,
) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let id = resolve(&sessions, name)?.id.clone();
    let followed = tokio::time::timeout(timeout, follow(&connection, &id)).await;
    let timed_out = match followed {
        Ok(followed) => {
            followed?;
            false
        }
        Err(_) => true,
    };
    let sessions = listed(&connection).await?;
    let session = sessions
        .iter()
        .find(|one| one.id == id)
        .ok_or("the session is gone")?;
    let mut shown = described(session);
    shown["timed_out"] = json!(timed_out);
    if as_json {
        print(&shown);
    } else {
        println!("{}", crate::operator::line(session));
    }
    if timed_out {
        return Err(Failure {
            code: TIMED_OUT,
            message: "the session's turn had not ended in time".into(),
        });
    }
    Ok(())
}

/// Returns once the session `id`'s turn ends, it waits on the user or it ends.
async fn follow(connection: &Connection, id: &str) -> Result<(), String> {
    let session = listed(connection)
        .await?
        .into_iter()
        .find(|one| one.id == id)
        .ok_or("the session is gone")?;
    if ended(&session) {
        return Ok(());
    }
    let mut conversation = Conversation::open(connection, id)?;
    let (_, _, _, completed) = conversation.status().await?;
    let (hello, entries) = conversation.catch_up(completed + 1).await?;
    let mut turn = Turn::new(hello.protocol >= 2, &hello.session, None, false);
    for entry in &entries {
        turn.observe(entry);
    }
    // Asked once subscribed, so nothing logged since goes unseen.
    let (waiting, _, state, _) = conversation.status().await?;
    turn.settle(state, waiting);
    while !turn.ended() {
        match conversation.next().await? {
            Some(SessionReply::Entry(entry)) => turn.observe(&entry.acp),
            Some(_) => {}
            None => return Ok(()),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn prompt(text: &str) -> Value {
        json!({"method": "session/prompt", "params": {"prompt": [{"type": "text", "text": text}]}})
    }

    fn said(text: &str) -> Value {
        json!({"method": "session/update", "params": {"update": {
            "sessionUpdate": "agent_message_chunk", "content": {"type": "text", "text": text}}}})
    }

    #[test]
    fn turns_pair_each_prompt_with_what_was_answered_and_keep_the_last() {
        let log = [said("hello"), prompt("one"), said("first"), prompt("two")];
        assert_eq!(
            turns(&log, 10),
            vec![
                json!({"turn": 1, "prompt": null, "reply": "hello"}),
                json!({"turn": 2, "prompt": "one", "reply": "first"}),
                json!({"turn": 3, "prompt": "two", "reply": null}),
            ]
        );
        assert_eq!(
            turns(&log, 1),
            vec![json!({"turn": 3, "prompt": "two", "reply": null})]
        );
    }

    fn state(state: &str) -> Value {
        told("s", state)
    }

    fn told(session: &str, state: &str) -> Value {
        json!({"method": "session/update", "params": {"sessionId": session, "update": {
            "sessionUpdate": "state_update", "state": state}}})
    }

    #[test]
    fn a_turn_asked_for_lasts_until_the_agent_tells_it_ended() {
        let mut turn = Turn::new(true, "s", Some(SessionState::Idle), false);
        assert!(turn.ended());
        turn.observe(&prompt("go"));
        assert!(!turn.ended());
        turn.observe(&state("running"));
        assert!(!turn.ended());
        turn.observe(&state("idle"));
        assert!(turn.ended());
    }

    #[test]
    fn a_turn_ends_for_now_when_the_agent_waits_on_the_user() {
        let mut turn = Turn::new(true, "s", Some(SessionState::Working), false);
        assert!(!turn.ended());
        turn.observe(&json!({"id": "p1", "method": "session/request_permission", "params": {}}));
        assert!(turn.ended());
        let mut turn = Turn::new(true, "s", Some(SessionState::Working), false);
        turn.observe(&state("requires_action"));
        assert!(turn.ended());
        assert!(Turn::new(true, "s", Some(SessionState::Working), true).ended());
    }

    #[test]
    fn a_subagent_ending_its_turn_does_not_end_the_session_turn() {
        let mut turn = Turn::new(true, "s", Some(SessionState::Working), false);
        turn.observe(&told("sub", "idle"));
        assert!(!turn.ended());
    }

    #[test]
    fn a_question_the_agent_asks_the_user_ends_the_turn_for_now() {
        let mut turn = Turn::new(true, "s", Some(SessionState::Working), false);
        turn.observe(&json!({"id": 3, "method": "elicitation/create", "params": {}}));
        assert!(turn.ended());
    }

    #[test]
    fn what_the_host_says_stands_now_outweighs_a_question_the_log_told_of() {
        let mut turn = Turn::new(true, "s", None, false);
        turn.observe(&state("running"));
        turn.observe(&json!({"id": "p1", "method": "session/request_permission", "params": {}}));
        turn.settle(Some(SessionState::Working), false);
        assert!(!turn.ended());
    }

    #[test]
    fn an_agent_that_tells_no_turns_is_not_waited_for_after_a_prompt() {
        let mut turn = Turn::new(false, "s", Some(SessionState::Idle), false);
        turn.observe(&prompt("go"));
        assert!(turn.ended());
    }
}
