//! Only an admitted window can decide which proposed user words are sent.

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
    let reply = answer(shared, request)
        .await
        .unwrap_or_else(|reason| Reply::Refused { reason });
    crate::serve::recorded_reply(stream, &reply).await;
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

async fn answer(shared: &std::sync::Arc<Shared>, request: Request) -> Result<Reply, String> {
    match request {
        Request::Read { id } => Ok(Reply::Proposal {
            proposal: Box::new(proposal(shared, id).await?),
        }),
        Request::Count => {
            let store = shared.correspondence.clone();
            let pending = tokio::task::spawn_blocking(move || store.pending_relay_count())
                .await
                .map_err(|_| "the relay count is unavailable")?
                .map_err(|error| error.to_string())?;
            Ok(Reply::Count { pending })
        }
        Request::Pending { after } => page(shared, None, after, true).await,
        Request::List { session, after } => {
            page(
                shared,
                Some(shared.sessions.conversation_code(&session)?),
                after,
                false,
            )
            .await
        }
        Request::Decline { id } => {
            let store = shared.correspondence.clone();
            let at = crate::mcp::now_ms();
            let proposal = tokio::task::spawn_blocking(move || store.decline_relay(&id, at))
                .await
                .map_err(|_| "the relay decision is unavailable")?
                .map_err(|error| error.to_string())?;
            Ok(Reply::Proposal {
                proposal: Box::new(proposal),
            })
        }
        Request::Approve { id, to } => approve(shared, id, to).await,
        Request::Wrote { terminal } => wrote(shared, &terminal).await,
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
) -> Result<Reply, String> {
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
    let proposal =
        tokio::task::spawn_blocking(move || store.approve_relay(&id, &to, &available, at))
            .await
            .map_err(|_| "the relay decision is unavailable")?
            .map_err(|error| error.to_string())?;
    // Hosts discover the committed inbox even if this window or server goes.
    Ok(Reply::Proposal {
        proposal: Box::new(proposal),
    })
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
