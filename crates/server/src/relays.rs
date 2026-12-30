//! Only an admitted window can decide which proposed user words are sent.

use adroit_delegation::Message;
use adroit_link::Stream;
use adroit_protocol::relay::{Decision, Proposal, Reply, Request};
use adroit_protocol::sessions::SessionState;

use crate::serve::Shared;

pub(super) async fn serve(mut stream: Stream, shared: &std::sync::Arc<Shared>) {
    let Ok(Some(bytes)) = stream.recv().await else {
        return;
    };
    let Ok(request) = serde_json::from_slice::<Request>(&bytes) else {
        stream.reset("the relay review request does not read");
        return;
    };
    let Answered { reply, told } = answer(shared, request)
        .await
        .unwrap_or_else(|reason| Reply::Refused { reason }.into());
    crate::serve::recorded_reply(stream, &reply).await;
    // Only after the window has its answer: the proposer may have to be woken.
    if let Some(told) = told
        && let Err(reason) = hint(shared, &told).await
    {
        eprintln!(
            "#{} was not woken for what the user decided on its words: {reason}",
            told.draft.recipient.code
        );
    }
}

/// A reply, and what the proposer was told in the same step as the decision
/// it holds.
struct Answered {
    reply: Reply,
    told: Option<Message>,
}

impl From<Reply> for Answered {
    fn from(reply: Reply) -> Self {
        Self { reply, told: None }
    }
}

fn active(state: Option<SessionState>) -> bool {
    !matches!(
        state,
        Some(SessionState::Stopped | SessionState::Released | SessionState::Failed)
    )
}

async fn proposal(shared: &Shared, id: String) -> Result<Proposal, String> {
    let store = shared.correspondence.clone();
    tokio::task::spawn_blocking(move || store.relay(&id))
        .await
        .map_err(|_| "the relay review is unavailable")?
        .map_err(|error| error.to_string())?
        .ok_or_else(|| "no proposal has this id".into())
}

async fn answer(shared: &std::sync::Arc<Shared>, request: Request) -> Result<Answered, String> {
    match request {
        Request::Read { id } => Ok(Reply::Proposal {
            proposal: Box::new(proposal(shared, id).await?),
        }
        .into()),
        Request::Count => {
            let store = shared.correspondence.clone();
            let pending = tokio::task::spawn_blocking(move || store.pending_relay_count())
                .await
                .map_err(|_| "the relay count is unavailable")?
                .map_err(|error| error.to_string())?;
            Ok(Reply::Count { pending }.into())
        }
        Request::Pending { after } => page(shared, None, after, true).await.map(Into::into),
        Request::List { session, after } => page(
            shared,
            Some(shared.sessions.conversation_code(&session)?),
            after,
            false,
        )
        .await
        .map(Into::into),
        Request::Decline { id } => {
            let store = shared.correspondence.clone();
            let at = crate::mcp::now_ms();
            let (proposal, told) =
                tokio::task::spawn_blocking(move || store.decline_relay_telling(&id, at, became))
                    .await
                    .map_err(|_| "the relay decision is unavailable")?
                    .map_err(|error| error.to_string())?;
            Ok(Answered {
                reply: Reply::Proposal {
                    proposal: Box::new(proposal),
                },
                told,
            })
        }
        Request::Approve { id, to } => approve(shared, id, to).await,
        Request::Wrote { terminal } => wrote(shared, &terminal).await.map(Into::into),
    }
}

async fn page(
    shared: &Shared,
    code: Option<String>,
    after: u64,
    pending: bool,
) -> Result<Reply, String> {
    let store = shared.correspondence.clone();
    tokio::task::spawn_blocking(move || {
        let mut proposals = store.relay_page(code.as_deref(), after, 11, pending)?;
        let next = if proposals.len() > 10 {
            proposals.truncate(10);
            proposals.last().map(|proposal| proposal.sequence)
        } else {
            None
        };
        Ok(Reply::Proposals {
            proposals,
            next,
            pending: store.pending_relay_count()?,
        })
    })
    .await
    .map_err(|_| "the relay history is unavailable".to_string())?
    .map_err(|error: std::io::Error| error.to_string())
}

async fn approve(
    shared: &std::sync::Arc<Shared>,
    id: String,
    to: Vec<String>,
) -> Result<Answered, String> {
    let reviewed = proposal(shared, id.clone()).await?;
    if to.is_empty()
        || to.len() > 32
        || to
            .iter()
            .any(|code| !reviewed.recipients.iter().any(|party| &party.code == code))
    {
        return Err("approval must select recipients from the reviewed proposal".into());
    }
    let mut available = Vec::new();
    if matches!(reviewed.decision, Decision::Pending) {
        let listed = shared
            .sessions
            .list()
            .await
            .map_err(|error| error.to_string())?;
        let proposer = shared.sessions.resolve(&reviewed.proposer.code)?;
        if !listed
            .iter()
            .any(|session| session.id == proposer && active(session.state))
        {
            return Err(
                "the proposing conversation has ended; resume it before passing its words on"
                    .into(),
            );
        }
        let mut checking = tokio::task::JoinSet::new();
        for recipient in reviewed
            .recipients
            .iter()
            .filter(|party| to.contains(&party.code))
        {
            let id = shared.sessions.resolve(&recipient.code)?;
            if listed
                .iter()
                .any(|session| session.id == id && active(session.state))
            {
                let shared = shared.clone();
                checking.spawn(async move { crate::mcp::relay_receiver(&shared, &id).await });
            }
        }
        while let Some(result) = checking.join_next().await {
            if let Ok(Ok(party)) = result {
                available.push(party);
            }
        }
    }
    let store = shared.correspondence.clone();
    let at = crate::mcp::now_ms();
    let (proposal, told) = tokio::task::spawn_blocking(move || {
        store.approve_relay_telling(&id, &to, &available, at, became)
    })
    .await
    .map_err(|_| "the relay decision is unavailable")?
    .map_err(|error| error.to_string())?;
    // Hosts discover the committed inbox even if this window or server goes.
    Ok(Answered {
        reply: Reply::Proposal {
            proposal: Box::new(proposal),
        },
        told,
    })
}

/// Wakes the proposer for what it was `told` with the decision, which it
/// otherwise reads from its inbox once it runs.
async fn hint(shared: &std::sync::Arc<Shared>, told: &Message) -> Result<(), String> {
    let proposer = shared.sessions.resolve(&told.draft.recipient.code)?;
    crate::mcp::Machine::of(shared.clone(), proposer)
        .tell_own(&told.draft.id, told.draft.body.clone())
        .await
}

/// What the user decided on proposed words; none for words the user did not
/// decide on, as those sent for repeating a prompt.
fn became(proposal: &Proposal) -> Option<String> {
    let words = beginning(&proposal.body);
    match &proposal.decision {
        Decision::Pending | Decision::Approved { quoted: true, .. } => None,
        Decision::Declined { .. } => Some(format!(
            "The user declined to pass on the words you proposed (\"{words}\")."
        )),
        Decision::Approved {
            selected, missed, ..
        } => {
            let missed: Vec<&str> = missed.iter().map(|party| party.code.as_str()).collect();
            let reached = selected
                .iter()
                .map(String::as_str)
                .filter(|code| !missed.contains(code));
            let mut told = format!(
                "The user passed on the words you proposed (\"{words}\") to {}.",
                named(reached)
            );
            if !missed.is_empty() {
                told.push_str(&format!(" They did not reach {}.", named(missed)));
            }
            Some(told)
        }
    }
}

fn named<'a>(codes: impl IntoIterator<Item = &'a str>) -> String {
    let codes: Vec<String> = codes.into_iter().map(|code| format!("#{code}")).collect();
    codes.join(", ")
}

/// Enough of `body`, on one line, to know the proposal by.
fn beginning(body: &str) -> String {
    const SHOWN: usize = 80;
    let line = body.split_whitespace().collect::<Vec<_>>().join(" ");
    match line.char_indices().nth(SHOWN) {
        Some((end, _)) => format!("{}…", &line[..end]),
        None => line,
    }
}

/// A trusted window reports a submitted native-console input, not a peer tool.
async fn wrote(shared: &Shared, terminal: &str) -> Result<Reply, String> {
    if adroit_term::id_of(terminal).is_none() {
        return Err("the terminal id does not read".into());
    }
    let listed = shared
        .sessions
        .list()
        .await
        .map_err(|error| error.to_string())?;
    let source = listed.iter().find(|session| {
        shared
            .sessions
            .native_terminal(&session.id)
            .is_ok_and(|known| known.as_deref() == Some(terminal))
    });
    let Some(source) = source else {
        return Ok(Reply::Written { conversation: None });
    };
    if !shared
        .terminals
        .confirmed(terminal)
        .await?
        .is_some_and(|terminal| terminal.running)
    {
        return Err("the native console is no longer running".into());
    }
    let code = shared.sessions.conversation_code(&source.id)?;
    let written = code.clone();
    let token = format!("console:{}", crate::mcp::unique());
    let store = shared.correspondence.clone();
    tokio::task::spawn_blocking(move || {
        let sequence = store.begin_user_input(&code, &token, None)?;
        store.confirm_user_input(&code, sequence)
    })
    .await
    .map_err(|_| "the direct user input could not be recorded")?
    .map_err(|error| error.to_string())?;
    Ok(Reply::Written {
        conversation: Some(written),
    })
}

#[cfg(test)]
mod tests {
    use adroit_protocol::delegation::Party;
    use serde_json::{Value, json};

    use super::*;

    fn party(code: &str) -> Party {
        Party {
            code: code.into(),
            session: format!("s-{code}"),
            name: None,
            cwd: "/work".into(),
        }
    }

    fn decided(body: &str, decision: Decision) -> Proposal {
        Proposal {
            sequence: 1,
            id: "proposal".into(),
            proposer: party("abcd"),
            recipients: vec![party("efgh"), party("ijkm")],
            body: body.into(),
            at: 10,
            decision,
        }
    }

    fn approved(missed: Vec<Party>, quoted: bool) -> Decision {
        Decision::Approved {
            at: 20,
            selected: vec!["efgh".into(), "ijkm".into()],
            sent: vec!["sent".into()],
            missed,
            quoted,
        }
    }

    /// A client tells what became of proposed words by these words
    /// (packages/chat/src/peer-messages.ts), and is tested on the same file.
    #[test]
    fn a_notice_is_worded_as_clients_know_it() {
        let known: Value =
            serde_json::from_str(include_str!("../tests/relay-notices.json")).unwrap();
        let said = |decision| became(&decided("Use the other port", decision));
        let written = json!({
            "passed on": said(approved(vec![], false)),
            "passed on in part": said(approved(vec![party("ijkm")], false)),
            "declined": said(Decision::Declined { at: 20 }),
        });
        assert_eq!(
            written,
            known,
            "clients must learn a new wording: write it into tests/relay-notices.json\n{}",
            serde_json::to_string_pretty(&written).unwrap()
        );
    }

    #[test]
    fn a_notice_names_long_words_by_their_beginning_on_one_line() {
        let body = format!("日本語\n\n{}", "あ".repeat(200));
        let told = became(&decided(&body, Decision::Declined { at: 20 })).unwrap();
        assert!(
            told.contains(&format!("(\"日本語 {}…\")", "あ".repeat(76))),
            "{told}"
        );
    }

    #[test]
    fn nothing_is_told_of_words_the_user_did_not_decide_on() {
        assert_eq!(became(&decided("Words", Decision::Pending)), None);
        assert_eq!(became(&decided("Words", approved(vec![], true))), None);
    }
}
