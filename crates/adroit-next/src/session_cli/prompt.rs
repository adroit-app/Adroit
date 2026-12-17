//! Starting, prompting, answering and interrupting a session: each returns
//! once the session's log holds what it sent.

use super::*;

pub async fn send(
    state: &Path,
    name: &str,
    from: Option<&str>,
    prompt: &str,
    as_json: bool,
) -> Result<(), Failure> {
    if prompt.trim().is_empty() {
        return Err("there is nothing to send".into());
    }
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    if ended(session) {
        return Err(format!("{name} has ended; resume it to ask it again").into());
    }
    let text = match from {
        Some(from) => format!("From {from}, a program outside Adroit:\n\n{prompt}"),
        None => prompt.to_string(),
    };
    let sent = prompted(&connection, &session.id, &text, from).await?;
    if as_json {
        print(&json!({
            "sent": sent,
            "session": {"id": session.id, "code": session.code, "name": session.title},
        }));
    }
    Ok(())
}

/// Prompts the session `id` with `text`, returning once the session holds
/// it, with what tells this prompt from another.
async fn prompted(
    connection: &Connection,
    id: &str,
    text: &str,
    from: Option<&str>,
) -> Result<String, Failure> {
    let mut conversation = Conversation::open(connection, id)?;
    let (_, last, _, _) = conversation.status().await?;
    let (hello, _) = conversation.catch_up(last + 1).await?;
    let sent = format!(
        "cli-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    );
    let mut request = json!({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "session/prompt",
        "params": {
            "sessionId": hello.session,
            "prompt": [{"type": "text", "text": text}],
            "idempotencyKey": sent,
        },
    });
    if let Some(from) = from {
        request["params"]["_meta"] = json!({"adroit": {"from": from}});
    }
    acted(&mut conversation, request, "prompt", |entry| {
        entry["method"] == "session/prompt" && entry["params"]["idempotencyKey"] == sent
    })
    .await?;
    Ok(sent)
}

/// Sends `acp` to the session, returning once its log holds what `ours`
/// picks out: the log every window reads.
async fn acted(
    conversation: &mut Conversation,
    acp: Value,
    what: &str,
    ours: impl Fn(&Value) -> bool,
) -> Result<(), Failure> {
    conversation.send(&SessionRequest::Acp { acp }).await?;
    let lost = || Failure {
        code: MAYBE_DONE,
        message: format!(
            "the connection was lost after the {what} was sent; it may have reached the session"
        ),
    };
    loop {
        match conversation.next().await.map_err(|_| lost())? {
            Some(SessionReply::Entry(entry)) if ours(&entry.acp) => return Ok(()),
            Some(SessionReply::AlreadyAnswered { .. }) => {
                return Err(Failure {
                    code: NOT_ASKED,
                    message: "it was answered already".into(),
                });
            }
            Some(SessionReply::Acp { acp }) if acp.get("error").is_some() => {
                let reason = acp["error"]["message"]
                    .as_str()
                    .unwrap_or("the agent refused it");
                return Err(format!("the {what} was refused: {reason}").into());
            }
            Some(_) => {}
            None => return Err(lost()),
        }
    }
}

/// A name for a new worktree out of the words that start `text`.
fn slug(text: &str) -> String {
    let words: Vec<String> = text
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .take(4)
        .map(str::to_ascii_lowercase)
        .collect();
    if words.is_empty() {
        "session".into()
    } else {
        words.join("-")
    }
}

pub async fn start(
    state: &Path,
    mut launch: Launch,
    prompt: Option<&str>,
    as_json: bool,
) -> Result<(), Failure> {
    if launch.worktree.as_deref() == Some("") {
        launch.worktree = Some(slug(launch.name.as_deref().or(prompt).unwrap_or_default()));
    }
    let connection = link(state).await?;
    let reply = changed(ask(&connection, SessionsRequest::Launch(launch)).await)?;
    let SessionsReply::Started { session } = reply else {
        return Err("the server answered something other than the session started".into());
    };
    if let Some(prompt) = prompt.filter(|prompt| !prompt.trim().is_empty()) {
        prompted(&connection, &session.id, prompt, None)
            .await
            .map_err(|failure| Failure {
                code: failure.code,
                message: format!(
                    "the session {} started, but {}",
                    session.id, failure.message
                ),
            })?;
    }
    // The name the agent gave it, if it has; the start stands without it.
    let sessions = listed(&connection).await.unwrap_or_default();
    let session = sessions
        .iter()
        .find(|one| one.id == session.id)
        .unwrap_or(&session);
    if as_json {
        print(&json!({
            "id": session.id, "code": session.code, "name": session.title, "dir": session.cwd,
        }));
    } else {
        println!(
            "{}",
            session
                .title
                .as_deref()
                .or(session.code.as_deref())
                .unwrap_or(&session.id)
        );
    }
    Ok(())
}

pub async fn answer(
    state: &Path,
    name: &str,
    question: Option<&str>,
    given: &Given,
    as_json: bool,
) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    let not_asked = |message: String| Failure {
        code: NOT_ASKED,
        message,
    };
    if ended(session) {
        return Err(not_asked(format!("{name} has ended")));
    }
    if !session.waiting {
        return Err(not_asked(format!("{name} asks nothing now")));
    }
    let mut conversation = Conversation::open(&connection, &session.id)?;
    let (_, entries) = conversation.catch_up(1).await?;
    let open = crate::questions::open(&entries);
    let asked = match (question, open.as_slice()) {
        (Some(id), _) => open
            .iter()
            .find(|one| one["id"].as_str() == Some(id))
            .ok_or_else(|| not_asked(format!("{name} asks no question {id} now")))?,
        (None, [one]) => one,
        (None, []) => return Err(not_asked(format!("{name} asks nothing now"))),
        (None, _) => {
            return Err("it asks several things; say which with --question".into());
        }
    };
    let id = asked["id"].clone();
    let result = crate::questions::answer(asked, given)?;
    let reply = json!({"jsonrpc": "2.0", "id": id, "result": result});
    // Another window's answer to the same question is logged too; only
    // this one means it was taken.
    acted(&mut conversation, reply, "answer", |entry| {
        entry.get("method").is_none() && entry["id"] == id && entry["result"] == result
    })
    .await?;
    if as_json {
        print(&json!({
            "answered": id,
            "session": {"id": session.id, "code": session.code, "name": session.title},
        }));
    }
    Ok(())
}

pub async fn interrupt(state: &Path, name: &str, as_json: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let sessions = listed(&connection).await?;
    let session = resolve(&sessions, name)?;
    if ended(session) {
        return Err(format!("{name} has ended").into());
    }
    let mut conversation = Conversation::open(&connection, &session.id)?;
    let (_, last, _, _) = conversation.status().await?;
    let (hello, _) = conversation.catch_up(last + 1).await?;
    let cancel = json!({
        "jsonrpc": "2.0",
        "method": "session/cancel",
        "params": {"sessionId": hello.session},
    });
    acted(&mut conversation, cancel, "interrupt", |entry| {
        entry["method"] == "session/cancel"
    })
    .await?;
    report(&connection, &session.id, as_json).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_worktree_is_named_from_the_first_words_of_the_prompt() {
        assert_eq!(
            slug("Find why the login test is flaky"),
            "find-why-the-login"
        );
        assert_eq!(slug("日本語だけ"), "session");
    }
}
