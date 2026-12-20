//! Following how the machine's sessions stand.

use super::*;

/// A change as `watch` prints it: the session as it then stood, numbered.
fn change(change: &SessionChange) -> Value {
    let mut shown = described(&change.session);
    shown["seq"] = json!(change.seq);
    shown["at_ms"] = json!(change.at_ms);
    shown
}

async fn stand_changes(
    connection: &Connection,
    since: Option<u64>,
) -> Result<(Vec<SessionChange>, u64, bool), String> {
    match ask(connection, SessionsRequest::Changes { since }).await? {
        SessionsReply::Changes {
            events,
            next,
            missed,
        } => Ok((events, next, missed)),
        _ => Err("the server answered something other than the changes".into()),
    }
}

/// How often a watch asks for what changed.
const WATCH_EVERY: Duration = Duration::from_millis(500);
/// How long `watch --once` waits for a change.
const ONCE_WITHIN: Duration = Duration::from_secs(10);

pub async fn watch(state: &Path, since: Option<u64>, once: bool) -> Result<(), Failure> {
    let connection = link(state).await?;
    let mut since = match since {
        Some(since) => since,
        None => stand_changes(&connection, None).await?.1,
    };
    let until = tokio::time::Instant::now() + ONCE_WITHIN;
    loop {
        let (events, next, missed) = stand_changes(&connection, Some(since)).await?;
        if once {
            if events.is_empty() && !missed && tokio::time::Instant::now() < until {
                tokio::time::sleep(WATCH_EVERY).await;
                continue;
            }
            print(&json!({
                "events": events.iter().map(change).collect::<Vec<_>>(),
                "next": next,
                "missed": missed,
            }));
            return Ok(());
        }
        if missed {
            print(&json!({"missed": true, "next": next}));
        }
        for one in &events {
            print(&change(one));
        }
        since = next;
        tokio::time::sleep(WATCH_EVERY).await;
    }
}
