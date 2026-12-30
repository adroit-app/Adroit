//! Moving the sessions whose agents asked to go on in another folder, once
//! their turns are over, and telling each what came of it.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use adroit_protocol::sessions::Session;
use adroit_sessions::sessions::{Carried, PlannedMove};
use tokio::sync::watch;

use crate::mcp::Machine;
use crate::serve::Shared;

/// How long a session whose turn is over is given to be able to sleep, as
/// its agent settles a moment after it.
const SETTLING: Duration = Duration::from_secs(10);

/// Carries out the moves planned as `sessions` are looked at, until it is
/// let go.
pub(crate) async fn watch_over(shared: Arc<Shared>, mut sessions: watch::Receiver<Vec<Session>>) {
    let carrying: Arc<Mutex<HashSet<String>>> = Arc::default();
    let mut stuck: HashMap<String, Arc<Mutex<Option<Instant>>>> = HashMap::new();
    // Dropped with this, so that nothing goes on for an environment closed.
    let mut moves = tokio::task::JoinSet::new();
    while sessions.changed().await.is_ok() {
        while moves.try_join_next().is_some() {}
        let planned = shared.sessions.planned_moves().unwrap_or_default();
        stuck.retain(|id, _| planned.iter().any(|(_, plan)| plan.id == *id));
        for (id, plan) in planned {
            // One may wait for the user, which must not hold up the others.
            if !locked(&carrying).insert(plan.id.clone()) {
                continue;
            }
            let stuck = stuck.entry(plan.id.clone()).or_default().clone();
            let (shared, carrying) = (shared.clone(), carrying.clone());
            moves.spawn(async move {
                // One that fails here is looked at again the next time.
                let _ = carry(&shared, &id, &plan, &stuck).await;
                locked(&carrying).remove(&plan.id);
            });
        }
    }
}

fn locked<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

async fn carry(
    shared: &Arc<Shared>,
    id: &str,
    plan: &PlannedMove,
    stuck: &Mutex<Option<Instant>>,
) -> Result<(), String> {
    let came = match shared.sessions.carry_out_move(id, &plan.id).await? {
        Carried::NotYet(None) => {
            *locked(stuck) = None;
            return Ok(());
        }
        Carried::NotYet(Some(reason)) => {
            let since = *locked(stuck).get_or_insert_with(Instant::now);
            if since.elapsed() < SETTLING {
                return Ok(());
            }
            let ended = Carried::Failed { reason };
            shared.sessions.end_move(id, &plan.id, ended).await?
        }
        came => came,
    };
    let told = match came {
        Carried::NotYet(_) | Carried::Dropped => None,
        Carried::LeftBehind { note } => Some(left(plan, &note)),
        Carried::Moved { folder } => Some(moved(plan, &folder)),
        Carried::Failed { reason } => Some(stayed(plan, &reason)),
    };
    if let Some(told) = told {
        Machine::of(shared.clone(), id.into())
            .tell_own(&plan.id, told)
            .await?;
    }
    shared.sessions.settle_move(id, &plan.id).await
}

fn moved(plan: &PlannedMove, folder: &str) -> String {
    format!(
        "You asked to move, and work in {folder} now, under that folder's instructions and settings. Files you made in {} are still there. Go on with the work.",
        plan.from
    )
}

fn stayed(plan: &PlannedMove, reason: &str) -> String {
    format!(
        "You asked to move to {}, and still work in {}: {reason}. Go on with what can be done from here, or tell the user what stands in the way.",
        plan.to.cwd, plan.from
    )
}

fn left(plan: &PlannedMove, note: &str) -> String {
    format!(
        "You asked to move to {}, which was called off, but {note}. Leave it as it is, and tell the user where it is.",
        plan.to.cwd
    )
}

#[cfg(test)]
mod tests {
    use adroit_sessions::sessions::Destination;
    use serde_json::{Value, json};

    use super::*;

    /// A client tells what became of a move by these words
    /// (packages/chat/src/peer-messages.ts), and is tested on the same file.
    #[test]
    fn a_notice_is_worded_as_clients_know_it() {
        let known: Value =
            serde_json::from_str(include_str!("../tests/move-notices.json")).unwrap();
        let plan = PlannedMove::new(
            "/scratch".into(),
            Destination {
                cwd: "/src/app".into(),
                worktree: None,
                from: None,
            },
            false,
        );
        let written = json!({
            "moved": moved(&plan, "/src/app"),
            "stayed": stayed(&plan, "the user declined it"),
            "left": left(&plan, "the worktree made for it is left at /src/app-wt/fix: files in it were changed or added"),
        });
        assert_eq!(
            written,
            known,
            "clients must learn a new wording: write it into tests/move-notices.json\n{}",
            serde_json::to_string_pretty(&written).unwrap()
        );
    }
}
