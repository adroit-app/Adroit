//! Sessions that manage others: telling windows who answers to whom, and
//! telling a parent how its children stand.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant, SystemTime};

use adroit_delegation::Kin;
use adroit_protocol::delegation::{Draft, Kind};
use adroit_protocol::sessions::{
    Parent, Session, SessionState, SessionsReply, SessionsRequest, TurnEnding,
};
use adroit_protocol::timeline::Tree;
use tokio::sync::watch;

use crate::mcp::{Machine, now_ms, unique};
use crate::serve::Shared;

#[cfg(test)]
mod notice_tests;

/// How long a working child logs nothing before its parent is told.
const QUIET: Duration = Duration::from_secs(15 * 60);

/// How long a parent that could not be told is left before it is tried again.
const AGAIN: Duration = Duration::from_secs(60);

/// About how much of a child's last answer its parent is told.
const TOLD: usize = 8_000;

/// The children whose parent could not be told how they stand, and when that
/// was last tried. Such a parent does not deal with what its child needs, as
/// one whose host is from before a parent was told of anything.
#[derive(Default)]
pub(crate) struct Untold(Mutex<HashMap<(String, String), Instant>>);

/// The children left waiting: their parent took in what they ask, and rests
/// without having answered. Each is kept by the news of what it asks, so one
/// left to the user stays so whatever else its parent does.
#[derive(Default)]
pub(crate) struct Unanswered(Mutex<HashMap<String, Left>>);

struct Left {
    parent: String,
    told: String,
    /// The parent's last turn when it was first seen to rest.
    completed: u64,
    sure: bool,
}

impl Unanswered {
    fn has(&self, kin: &Kin) -> bool {
        self.lock().get(&kin.child).is_some_and(|left| {
            left.sure && left.parent == kin.parent.code && Some(&left.told) == kin.told.as_ref()
        })
    }

    /// Notes at each look whether the parent of `kin`, told what the child
    /// asks, rests after its turn `completed`; none while it does not. It
    /// counts from the second look alike: the news is marked as taken in just
    /// before the parent is seen to work on it.
    fn look(&self, kin: &Kin, completed: Option<u64>) {
        if self.has(kin) {
            return;
        }
        let mut all = self.lock();
        let (Some(completed), Some(told)) = (completed, &kin.told) else {
            all.remove(&kin.child);
            return;
        };
        let again = all.get(&kin.child).is_some_and(|left| {
            left.parent == kin.parent.code && left.told == *told && left.completed == completed
        });
        all.insert(
            kin.child.clone(),
            Left {
                parent: kin.parent.code.clone(),
                told: told.clone(),
                completed,
                sure: again,
            },
        );
    }

    fn answered(&self, child: &str) {
        self.lock().remove(child);
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<String, Left>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

impl Untold {
    fn of(kin: &Kin) -> (String, String) {
        (kin.child.clone(), kin.parent.code.clone())
    }

    fn has(&self, kin: &Kin) -> bool {
        self.lock().contains_key(&Self::of(kin))
    }

    fn just_tried(&self, kin: &Kin) -> bool {
        self.lock()
            .get(&Self::of(kin))
            .is_some_and(|at| at.elapsed() < AGAIN)
    }

    fn tried(&self, kin: &Kin, told: bool) {
        if told {
            self.lock().remove(&Self::of(kin));
        } else {
            self.lock().insert(Self::of(kin), Instant::now());
        }
    }

    fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<(String, String), Instant>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

/// Answers `request` as the sessions do, with the parent of each session
/// listed.
pub(crate) async fn answer(shared: &Shared, request: SessionsRequest) -> SessionsReply {
    let mut reply = shared.sessions.answer(request).await;
    if let SessionsReply::Sessions { sessions, .. } = &mut reply {
        name_parents(shared, sessions).await;
    }
    reply
}

async fn name_parents(shared: &Shared, sessions: &mut [Session]) {
    let store = shared.correspondence.clone();
    // Who manages a session must not hide the sessions.
    let Ok(Ok(family)) = tokio::task::spawn_blocking(move || store.family()).await else {
        return;
    };
    set_parents(family, sessions, &shared.untold, &shared.unanswered);
}

fn set_parents(
    family: Vec<Kin>,
    sessions: &mut [Session],
    untold: &Untold,
    unanswered: &Unanswered,
) {
    if family.is_empty() {
        return;
    }
    let there: HashMap<String, bool> = latest(sessions)
        .into_iter()
        .map(|(code, session)| (code.to_string(), present(session)))
        .collect();
    let parents: HashMap<String, Parent> = family
        .into_iter()
        .map(|kin| {
            let present = there.get(&kin.parent.code).copied().unwrap_or_default()
                && !untold.has(&kin)
                && !unanswered.has(&kin);
            let code = kin.parent.code;
            (kin.child, Parent { code, present })
        })
        .collect();
    for session in sessions {
        session.parent = session
            .code
            .as_ref()
            .and_then(|code| parents.get(code))
            .cloned();
    }
}

/// The latest session of each conversation, `sessions` being in the order
/// they started.
pub(crate) fn latest(sessions: &[Session]) -> HashMap<&str, &Session> {
    sessions
        .iter()
        .filter_map(|session| Some((session.code.as_deref()?, session)))
        .collect()
}

/// Whether a session can be told something: it runs, or wakes to it.
fn present(session: &Session) -> bool {
    session.running || session.state == Some(SessionState::Sleeping)
}

/// Whether a session waits for an answer, to a dialog or to its last words.
fn waits(session: &Session) -> bool {
    match session.state {
        Some(SessionState::Waiting) => true,
        Some(SessionState::Idle | SessionState::Sleeping) => {
            session.ending == Some(TurnEnding::Asked)
        }
        _ => false,
    }
}

/// Whether a session does nothing more by itself, nor waits for the user,
/// whom it may have asked what its child asks.
fn rests(session: &Session) -> bool {
    matches!(
        session.state,
        Some(SessionState::Idle | SessionState::Sleeping | SessionState::Failed)
    ) && !session.background
        && !waits(session)
}

/// How long nothing was logged of a session that works.
pub(crate) fn quiet(shared: &Shared, session: &Session) -> Option<Duration> {
    (session.state == Some(SessionState::Working))
        .then(|| last_logged(shared, session))
        .flatten()
        .and_then(|at| at.elapsed().ok())
}

fn last_logged(shared: &Shared, session: &Session) -> Option<SystemTime> {
    std::fs::metadata(shared.sessions.dir.join(format!("{}.jsonl", session.id)))
        .ok()?
        .modified()
        .ok()
}

/// What of a child its parent is told once each time it comes about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum News {
    Asks,
    TurnEnded,
    Quiet(Duration),
    Interrupted,
    Ended,
}

impl News {
    fn of(session: &Session, quiet: Option<Duration>) -> Option<Self> {
        match session.state? {
            SessionState::Waiting => Some(Self::Asks),
            SessionState::Working => quiet.filter(|quiet| *quiet >= QUIET).map(Self::Quiet),
            SessionState::Failed => Some(Self::TurnEnded),
            // One yet to take its first prompt has nothing to tell.
            SessionState::Idle | SessionState::Sleeping => {
                (session.completed > 0).then_some(Self::TurnEnded)
            }
            SessionState::Suspended => Some(Self::Interrupted),
            SessionState::Stopped | SessionState::Released => Some(Self::Ended),
            SessionState::Starting => None,
        }
    }

    /// What tells this news from the last, so a restart does not repeat it.
    fn named(self, session: &Session, detail: &str) -> String {
        let id = &session.id;
        match self {
            Self::Asks => format!("asks {id} {detail}"),
            Self::TurnEnded => format!("turn {id} {}", session.completed),
            Self::Quiet(_) => format!("quiet {id} {detail}"),
            Self::Interrupted => format!("interrupted {id}"),
            Self::Ended => format!("ended {id}"),
        }
    }
}

/// Tells parents how their children stand, as `sessions` change, until it
/// is let go.
pub(crate) async fn watch_over(shared: Arc<Shared>, mut sessions: watch::Receiver<Vec<Session>>) {
    while sessions.changed().await.is_ok() {
        let listed = sessions.borrow_and_update().clone();
        let store = shared.correspondence.clone();
        let Ok(Ok(family)) = tokio::task::spawn_blocking(move || store.family()).await else {
            continue;
        };
        let latest = latest(&listed);
        for kin in family {
            let (Some(child), Some(parent)) = (
                latest.get(kin.child.as_str()),
                latest.get(kin.parent.code.as_str()),
            ) else {
                continue;
            };
            if !waits(child) {
                shared.unanswered.answered(&kin.child);
            }
            // Told once the parent is back, of how the child stands then.
            if !present(parent) || shared.untold.just_tried(&kin) {
                continue;
            }
            let Some(news) = News::of(child, quiet(&shared, child)) else {
                continue;
            };
            let told = tell(&shared, parent, child, news, kin.told.as_deref()).await;
            shared.untold.tried(&kin, told.is_ok());
            // News told only now is looked at the next time, with its name.
            if told == Ok(false) && waits(child) {
                let left = rests(parent) && heard(&shared, &kin).await;
                shared
                    .unanswered
                    .look(&kin, left.then_some(parent.completed));
            }
        }
    }
}

async fn heard(shared: &Shared, kin: &Kin) -> bool {
    let store = shared.correspondence.clone();
    let (parent, child) = (kin.parent.code.clone(), kin.child.clone());
    tokio::task::spawn_blocking(move || store.heard(&parent, &child))
        .await
        .is_ok_and(|heard| heard.unwrap_or_default())
}

/// Tells `parent` the `news` of `child` unless it was `told` it before;
/// whether it was told now.
async fn tell(
    shared: &Arc<Shared>,
    parent: &Session,
    child: &Session,
    news: News,
    told: Option<&str>,
) -> Result<bool, String> {
    let machine = Machine::of(shared.clone(), child.id.clone());
    let asks = match news {
        News::Asks => machine.questions(&child.id).await?,
        _ => Vec::new(),
    };
    let detail = match news {
        News::Asks => {
            // Answered since the sessions were listed.
            if asks.is_empty() {
                return Ok(true);
            }
            asks.iter()
                .map(|ask| ask["id"].to_string())
                .collect::<Vec<_>>()
                .join(" ")
        }
        News::Quiet(_) => last_logged(shared, child)
            .and_then(|at| at.duration_since(SystemTime::UNIX_EPOCH).ok())
            .map(|at| at.as_millis().to_string())
            .unwrap_or_default(),
        _ => String::new(),
    };
    let named = news.named(child, &detail);
    if told == Some(named.as_str()) {
        return Ok(false);
    }
    let said = match news {
        News::TurnEnded | News::Ended => adroit_mcp::said(&machine, &child.id, 1)
            .await
            .unwrap_or_default()
            .pop()
            .filter(|message| message.from == adroit_mcp::Speaker::Agent)
            .map(|message| message.text),
        _ => None,
    };
    let plan = match news {
        News::TurnEnded | News::Ended => plan_of(shared, child).await,
        _ => Vec::new(),
    };
    let draft = Draft {
        relay: None,
        kind: Kind::Notice,
        id: unique(),
        sender: shared.sessions.party(&child.id)?,
        recipient: shared.sessions.party(&parent.id)?,
        body: body(child, news, &asks, said.as_deref(), &plan),
        at: now_ms(),
    };
    machine.notify(&parent.id, draft, named).await?;
    Ok(true)
}

/// The plan `child` recorded; none when it cannot be read, as the news must
/// reach its parent all the same.
async fn plan_of(shared: &Shared, child: &Session) -> Vec<Tree> {
    let Some(code) = child.code.clone() else {
        return Vec::new();
    };
    let store = shared.correspondence.clone();
    tokio::task::spawn_blocking(move || store.timeline(&code).map(|plan| plan.trees()))
        .await
        .ok()
        .and_then(Result::ok)
        .unwrap_or_default()
}

fn body(
    child: &Session,
    news: News,
    asks: &[serde_json::Value],
    said: Option<&str>,
    plan: &[Tree],
) -> String {
    let code = child.code.as_deref().unwrap_or(&child.id);
    let name = child.title.as_deref().unwrap_or("Your child session");
    let stands = match news {
        News::Asks => format!(
            "waits for an answer. Answer with `answer_child`, or ask the user when it is theirs to decide. It asks:\n\n{}",
            asks.iter()
                .map(|ask| end_of(&adroit_mcp::asked(ask).to_string(), TOLD))
                .collect::<Vec<_>>()
                .join("\n\n")
        ),
        News::TurnEnded if child.state == Some(SessionState::Failed) => {
            "ended its turn with an error. Read it with `read_session`, and `send` it what to do."
                .into()
        }
        News::TurnEnded => match child.ending {
            Some(TurnEnding::Asked) => {
                "ended its turn and waits for an answer. Answer it with `send`, or ask the user when it is theirs to decide."
            },
            Some(TurnEnding::Finished) => "ended its turn with nothing left open.",
            None => "ended its turn with its plan unfinished, or was cut short.",
        }
        .into(),
        News::Quiet(quiet) => format!(
            "works, but nothing was heard of it for {} minutes. Look into it with `read_session`.",
            quiet.as_secs() / 60
        ),
        News::Interrupted => {
            "was interrupted: its host ended unexpectedly. `continue_session` brings it back."
                .into()
        }
        News::Ended => "was closed. `continue_session` opens it again.".into(),
    };
    let mut body = format!("{name} (#{code}) {stands}");
    if child.background {
        body.push_str(" Work it started goes on in the background.");
    }
    if let Some(plan) = adroit_mcp::plan_in_words(plan) {
        body.push_str("\n\nIts plan:\n\n");
        body.push_str(&plan);
    }
    if let Some(said) = said.filter(|said| !said.trim().is_empty()) {
        body.push_str("\n\nIts last answer:\n\n");
        body.push_str(&end_of(said.trim(), TOLD));
    }
    body
}

/// The last `most` or so bytes of `text`, where an answer sums up and asks.
fn end_of(text: &str, most: usize) -> String {
    if text.len() <= most {
        return text.into();
    }
    let from = text.ceil_char_boundary(text.len() - most);
    format!("(cut; `read_session` has all of it) …{}", &text[from..])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(state: SessionState, completed: u64) -> Session {
        serde_json::from_value(serde_json::json!({
            "id": "s1", "code": "abcd", "title": "Fix the parser", "state": state,
            "completed": completed, "cwd": "/w", "workspace": "/w", "worktree": "/w",
            "agent": "claude", "started": 1, "running": true, "waiting": false,
        }))
        .unwrap()
    }

    fn named(session: &Session, quiet: Option<Duration>) -> Option<String> {
        News::of(session, quiet).map(|news| news.named(session, ""))
    }

    #[test]
    fn a_child_is_left_to_the_user_until_its_parent_could_be_told() {
        let mut parent = session(SessionState::Working, 0);
        parent.id = "p1".into();
        parent.code = Some("top1".into());
        let kin = Kin {
            child: "abcd".into(),
            parent: serde_json::from_value(serde_json::json!({
                "code": "top1", "session": "p1", "name": null, "cwd": "/w",
            }))
            .unwrap(),
            told: None,
        };
        let untold = Untold::default();
        let present = || {
            let mut listed = [parent.clone(), session(SessionState::Waiting, 0)];
            set_parents(
                vec![kin.clone()],
                &mut listed,
                &untold,
                &Unanswered::default(),
            );
            assert_eq!(listed[0].parent, None);
            listed[1].parent.clone().unwrap().present
        };
        assert!(present());
        untold.tried(&kin, false);
        assert!(!present());
        assert!(untold.just_tried(&kin));
        untold.tried(&kin, true);
        assert!(present());
    }

    #[test]
    fn a_question_its_parent_left_is_the_users_until_the_child_asks_something_else() {
        let kin = |told: &str| Kin {
            child: "abcd".into(),
            parent: serde_json::from_value(serde_json::json!({
                "code": "top1", "session": "p1", "name": null, "cwd": "/w",
            }))
            .unwrap(),
            told: Some(told.into()),
        };
        let unanswered = Unanswered::default();
        let asks = kin("turn s1 9");
        unanswered.look(&asks, Some(4));
        assert!(!unanswered.has(&asks), "it may be about to take it up");
        unanswered.look(&asks, None);
        unanswered.look(&asks, Some(7));
        assert!(!unanswered.has(&asks), "it worked in between");
        unanswered.look(&asks, Some(7));
        assert!(unanswered.has(&asks));
        unanswered.look(&asks, None);
        assert!(unanswered.has(&asks), "its parent works on something else");
        assert!(!unanswered.has(&kin("turn s1 12")));
        unanswered.answered("abcd");
        assert!(!unanswered.has(&asks));
    }

    #[test]
    fn a_parent_that_works_or_asked_the_user_has_not_left_its_child() {
        let mut parent = session(SessionState::Idle, 4);
        parent.ending = Some(TurnEnding::Finished);
        assert!(rests(&parent) && !waits(&parent));
        parent.background = true;
        assert!(!rests(&parent));
        parent.background = false;
        parent.ending = Some(TurnEnding::Asked);
        assert!(!rests(&parent) && waits(&parent));
        for state in [SessionState::Working, SessionState::Waiting] {
            assert!(!rests(&session(state, 4)));
        }
    }

    #[test]
    fn a_turn_is_news_once_it_ended_and_still_the_same_once_the_child_sleeps() {
        assert_eq!(named(&session(SessionState::Starting, 0), None), None);
        assert_eq!(named(&session(SessionState::Idle, 0), None), None);
        assert_eq!(named(&session(SessionState::Working, 4), None), None);
        let ended = named(&session(SessionState::Idle, 9), None);
        assert!(ended.is_some());
        assert_eq!(ended, named(&session(SessionState::Sleeping, 9), None));
        assert_ne!(ended, named(&session(SessionState::Idle, 12), None));
    }

    #[test]
    fn a_working_child_is_news_only_after_a_long_silence() {
        let working = session(SessionState::Working, 4);
        assert_eq!(News::of(&working, Some(QUIET / 2)), None);
        assert_eq!(News::of(&working, Some(QUIET)), Some(News::Quiet(QUIET)));
    }

    #[test]
    fn a_child_that_died_or_was_closed_is_news() {
        for (state, news) in [
            (SessionState::Suspended, News::Interrupted),
            (SessionState::Stopped, News::Ended),
            (SessionState::Released, News::Ended),
            (SessionState::Failed, News::TurnEnded),
            (SessionState::Waiting, News::Asks),
        ] {
            assert_eq!(News::of(&session(state, 0), None), Some(news));
        }
    }

    #[test]
    fn news_names_the_child_and_quotes_how_its_answer_ends() {
        let mut child = session(SessionState::Idle, 9);
        child.ending = Some(TurnEnding::Asked);
        let long = format!("start{}これでよいですか？", "あ".repeat(TOLD));
        let body = body(&child, News::TurnEnded, &[], Some(&long), &[]);
        assert!(body.starts_with("Fix the parser (#abcd)"), "{body}");
        assert!(body.contains("waits for an answer"));
        assert!(body.contains("`send`"));
        assert!(body.ends_with("これでよいですか？"));
        assert!(!body.contains("start"));
    }
}
