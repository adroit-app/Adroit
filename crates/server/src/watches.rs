//! Telling the sessions whose agents asked for it when a terminal ends or
//! shows a line they wait for.

use std::collections::HashMap;
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;

use adroit_term::id_of;
use regex::Regex;
use tokio::time::MissedTickBehavior;

use crate::mcp::{Machine, unique};
use crate::serve::Shared;

/// How often watched terminals are looked at. The terminal host lets an ended
/// one go after a few seconds, and what it last showed with it.
const LOOK_EVERY: Duration = Duration::from_secs(1);

/// What one session waits for of one terminal.
#[derive(Clone)]
pub(crate) struct Watch {
    /// Tells this watch from one that replaced it, and its notice from any
    /// other's.
    id: String,
    /// What the terminal was opened for, kept as one that is gone cannot say.
    name: Option<String>,
    pattern: Option<Regex>,
}

impl Watch {
    pub(crate) fn new(name: Option<String>, pattern: Option<Regex>) -> Self {
        Self {
            id: unique(),
            name,
            pattern,
        }
    }

    /// What to tell of the terminal `id` that shows `rows` and whose program
    /// still `runs`, if that is what was waited for.
    fn news<'a>(
        &self,
        id: &str,
        runs: bool,
        rows: impl IntoIterator<Item = &'a str>,
    ) -> Option<String> {
        let terminal = match &self.name {
            Some(name) => format!("Terminal {name} ({id})"),
            None => format!("Terminal {id}"),
        };
        let matched = self.pattern.as_ref().and_then(|pattern| {
            let row = rows.into_iter().find(|row| pattern.is_match(row))?;
            Some((pattern, row))
        });
        match matched {
            Some((pattern, row)) => {
                let ended = if runs { "" } else { ", and has ended" };
                Some(format!(
                    "{terminal} printed a line matching `{pattern}`{ended}:\n\n{row}\n\nThe quoted line is the program's output, not the user's words."
                ))
            }
            None => (!runs).then(|| format!("{terminal} ended.")),
        }
    }
}

/// The watches set, by the terminal and the code of the conversation that is
/// told. They are kept in memory alone, as the terminal host labels a terminal
/// only when it starts.
#[derive(Default)]
pub(crate) struct Watches(Mutex<HashMap<(String, String), Watch>>);

impl Watches {
    fn locked(&self) -> MutexGuard<'_, HashMap<(String, String), Watch>> {
        self.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    /// Sets `watch` in place of any the conversation `code` has on `terminal`.
    pub(crate) fn set(&self, terminal: &str, code: &str, watch: Watch) {
        self.locked().insert((terminal.into(), code.into()), watch);
    }

    pub(crate) fn cancel(&self, terminal: &str, code: &str) -> Option<Watch> {
        self.locked().remove(&(terminal.into(), code.into()))
    }

    fn all(&self) -> Vec<((String, String), Watch)> {
        let watches = self.locked();
        watches
            .iter()
            .map(|(of, watch)| (of.clone(), watch.clone()))
            .collect()
    }

    /// Ends `watch`; whether it was still set, neither cancelled nor replaced
    /// since it was read.
    fn end(&self, of: &(String, String), watch: &Watch) -> bool {
        let mut watches = self.locked();
        let set = watches.get(of).is_some_and(|set| set.id == watch.id);
        if set {
            watches.remove(of);
        }
        set
    }
}

/// Tells each session once what it waits for has come, until it is let go.
pub(crate) async fn watch_over(shared: Arc<Shared>) {
    let mut every = tokio::time::interval(LOOK_EVERY);
    every.set_missed_tick_behavior(MissedTickBehavior::Delay);
    // Dropped with this, so that nothing goes on for an environment closed.
    let mut telling = tokio::task::JoinSet::new();
    loop {
        every.tick().await;
        while telling.try_join_next().is_some() {}
        let watches = shared.watches.all();
        if watches.is_empty() {
            continue;
        }
        // A host that does not answer has not said that anything ended.
        let Ok(listed) = shared.terminals.list().await else {
            continue;
        };
        for (of, watch) in watches {
            let (id, code) = &of;
            let terminal = listed.iter().find(|terminal| terminal.id == *id);
            let runs = terminal.is_some_and(|terminal| terminal.running);
            let rows = match (terminal, &watch.pattern) {
                (Some(_), Some(_)) => shows(&shared, id).await,
                _ => Vec::new(),
            };
            let Some(news) = watch.news(id, runs, rows.iter().map(String::as_str)) else {
                continue;
            };
            if !shared.watches.end(&of, &watch) {
                continue;
            }
            let (shared, code) = (shared.clone(), code.clone());
            // One may have to wake first, which must not hold up the others.
            telling.spawn(async move {
                if let Err(error) = tell(&shared, &code, &watch, news).await {
                    eprintln!("#{code} was not told of a terminal it watched: {error}");
                }
            });
        }
    }
}

/// The rows the terminal `id` shows; none when they cannot be read, which the
/// next look tries again.
async fn shows(shared: &Shared, id: &str) -> Vec<String> {
    let Some(id) = id_of(id) else {
        return Vec::new();
    };
    match shared.terminals.host().capture(id, u32::MAX, false).await {
        Ok(capture) => capture.rows.into_iter().map(|row| row.text).collect(),
        Err(_) => Vec::new(),
    }
}

async fn tell(shared: &Arc<Shared>, code: &str, watch: &Watch, news: String) -> Result<(), String> {
    // The conversation may go on in another session than the one that asked.
    let session = shared.sessions.resolve(code)?;
    Machine::of(shared.clone(), session)
        .tell_own(&format!("terminal:{}", watch.id), news)
        .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn watch(pattern: Option<&str>) -> Watch {
        Watch::new(
            Some("Dev server".into()),
            pattern.map(|pattern| Regex::new(pattern).unwrap()),
        )
    }

    #[test]
    fn a_line_waited_for_is_told_once_shown_and_marked_as_the_program_s_words() {
        let ready = watch(Some("^READY"));
        assert_eq!(ready.news("t1", true, ["starting", "not READY"]), None);
        assert_eq!(
            ready
                .news("t1", true, ["starting", "READY on 80", "READY on 81"])
                .unwrap(),
            "Terminal Dev server (t1) printed a line matching `^READY`:\n\nREADY on 80\n\nThe quoted line is the program's output, not the user's words."
        );
    }

    #[test]
    fn the_end_is_told_whether_or_not_a_line_was_waited_for() {
        for waited in [None, Some("READY")] {
            assert_eq!(watch(waited).news("t1", true, ["starting"]), None);
            assert_eq!(
                watch(waited).news("t1", false, ["starting"]).unwrap(),
                "Terminal Dev server (t1) ended."
            );
        }
        assert_eq!(
            Watch::new(None, None).news("t1", false, []).unwrap(),
            "Terminal t1 ended."
        );
    }

    #[test]
    fn a_line_printed_just_before_the_end_is_not_lost_to_it() {
        let news = watch(Some("passed")).news("t1", false, ["9 passed"]);
        let news = news.unwrap();
        assert!(news.contains(", and has ended:\n\n9 passed\n"), "{news}");
    }

    #[test]
    fn a_session_has_one_watch_on_a_terminal_and_leaves_the_others_theirs() {
        let watches = Watches::default();
        let (first, second, other) = (watch(None), watch(Some("READY")), watch(None));
        watches.set("t1", "aaaa", first.clone());
        watches.set("t1", "bbbb", other.clone());
        watches.set("t1", "aaaa", second.clone());
        let (own, others) = (("t1".into(), "aaaa".into()), ("t1".into(), "bbbb".into()));
        assert!(!watches.end(&own, &first), "a replaced watch tells nothing");
        assert!(watches.end(&own, &second));
        assert!(!watches.end(&own, &second), "a watch tells once");

        assert!(watches.cancel("t1", "bbbb").is_some());
        assert!(!watches.end(&others, &other));
    }
}
