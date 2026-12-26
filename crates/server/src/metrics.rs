//! The `metrics` stream: how fast windows reacted, kept on this machine a
//! file for each day and sent nowhere.

use std::collections::BTreeMap;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

use adroit_protocol::metrics::{Measured, MetricsReply, MetricsRequest, Reaction, Window};

/// Enough to compare a release with those of the season before it.
const DAYS_KEPT: u64 = 90;
/// More than the page has names for in every version run in a day.
const KINDS_A_DAY: usize = 2_000;

pub(crate) struct Metrics {
    folder: PathBuf,
    /// Held while the days are read or changed, so no addition is lost and no
    /// day goes while another request looks at it.
    alone: Mutex<()>,
}

impl Metrics {
    pub(crate) fn new(folder: PathBuf) -> Self {
        Self {
            folder,
            alone: Mutex::new(()),
        }
    }

    pub(crate) fn answer(&self, request: MetricsRequest) -> MetricsReply {
        self.answer_on(today(), request)
    }

    fn answer_on(&self, day: u64, request: MetricsRequest) -> MetricsReply {
        let _alone = self
            .alone
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let kept = self.forget_before(day.saturating_sub(DAYS_KEPT - 1));
        let answered = kept.and_then(|()| match request {
            MetricsRequest::Add {
                version,
                window,
                measured,
            } => self
                .add(day, &version, window, &measured)
                .map(|()| MetricsReply::Added),
            MetricsRequest::Read { days } => self
                .read(day, days)
                .map(|reactions| MetricsReply::Kept { reactions }),
        });
        answered.unwrap_or_else(|error| MetricsReply::Refused {
            reason: error.to_string(),
        })
    }

    fn add(
        &self,
        day: u64,
        version: &str,
        window: Window,
        measured: &[Measured],
    ) -> io::Result<()> {
        if !is_name(version) || !measured.iter().all(|one| is_name(&one.what)) {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "only the name of what was done is kept",
            ));
        }
        let path = self.path(day);
        let mut kept = Kept::default();
        kept.merge(read_day(&path)?);
        for one in measured {
            let reaction = kept.of(&one.what, version, window, one.busy);
            one.shown.iter().for_each(|&ms| reaction.shown.add(ms));
            one.work.iter().for_each(|&ms| reaction.work.add(ms));
        }
        if kept.0.len() > KINDS_A_DAY {
            return Err(io::Error::other("too many kinds of reactions in one day"));
        }
        std::fs::create_dir_all(&self.folder)?;
        let mut file = tempfile::NamedTempFile::new_in(&self.folder)?;
        serde_json::to_writer(&mut file, &kept.reactions())?;
        file.persist(&path).map_err(|error| error.error)?;
        Ok(())
    }

    fn read(&self, day: u64, days: u32) -> io::Result<Vec<Reaction>> {
        let mut kept = Kept::default();
        for one in self.days()? {
            if one <= day && day - one < u64::from(days) {
                kept.merge(read_day(&self.path(one))?);
            }
        }
        Ok(kept.reactions())
    }

    fn forget_before(&self, day: u64) -> io::Result<()> {
        for one in self.days()?.into_iter().filter(|&one| one < day) {
            std::fs::remove_file(self.path(one))?;
        }
        Ok(())
    }

    fn days(&self) -> io::Result<Vec<u64>> {
        let entries = match std::fs::read_dir(&self.folder) {
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            entries => entries?,
        };
        let mut days = Vec::new();
        for entry in entries {
            let name = entry?.file_name();
            let day = name.to_str().and_then(|name| name.strip_suffix(".json"));
            days.extend(day.and_then(|day| day.parse::<u64>().ok()));
        }
        Ok(days)
    }

    fn path(&self, day: u64) -> PathBuf {
        self.folder.join(format!("{day}.json"))
    }
}

type Kind = (String, String, Window, bool);

#[derive(Default)]
struct Kept(BTreeMap<Kind, Reaction>);

impl Kept {
    fn of(&mut self, what: &str, version: &str, window: Window, busy: bool) -> &mut Reaction {
        self.0
            .entry((what.into(), version.into(), window, busy))
            .or_insert_with(|| Reaction {
                what: what.into(),
                version: version.into(),
                window,
                busy,
                shown: Default::default(),
                work: Default::default(),
            })
    }

    fn merge(&mut self, reactions: Vec<Reaction>) {
        for one in reactions {
            let reaction = self.of(&one.what, &one.version, one.window, one.busy);
            reaction.shown.merge(&one.shown);
            reaction.work.merge(&one.work);
        }
    }

    fn reactions(self) -> Vec<Reaction> {
        self.0.into_values().collect()
    }
}

fn read_day(path: &Path) -> io::Result<Vec<Reaction>> {
    match std::fs::read(path) {
        Ok(bytes) => Ok(serde_json::from_slice(&bytes)?),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(Vec::new()),
        Err(error) => Err(error),
    }
}

/// Whether `text` has the shape of a name, as what a user wrote seldom has.
fn is_name(text: &str) -> bool {
    (1..=48).contains(&text.len())
        && text
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || b"._-+".contains(&byte))
}

/// The days since the epoch.
fn today() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
        / (24 * 60 * 60)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tab(shown: &[u32]) -> MetricsRequest {
        named("tab.next", shown)
    }

    fn named(what: &str, shown: &[u32]) -> MetricsRequest {
        MetricsRequest::Add {
            version: "1.2.0".into(),
            window: Window::Desktop,
            measured: vec![Measured {
                what: what.into(),
                busy: false,
                shown: shown.into(),
                work: vec![],
            }],
        }
    }

    fn kept(metrics: &Metrics, day: u64, days: u32) -> Vec<(String, u64)> {
        match metrics.answer_on(day, MetricsRequest::Read { days }) {
            MetricsReply::Kept { reactions } => reactions
                .into_iter()
                .map(|one| (one.what, one.shown.count()))
                .collect(),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn what_windows_add_is_kept_after_the_server_starts_again() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("metrics");
        let metrics = Metrics::new(path.clone());
        assert_eq!(kept(&metrics, 100, 7), []);
        assert_eq!(metrics.answer_on(100, tab(&[8, 9])), MetricsReply::Added);
        assert_eq!(metrics.answer_on(100, tab(&[10])), MetricsReply::Added);
        assert_eq!(kept(&Metrics::new(path), 100, 7), [("tab.next".into(), 3)]);
    }

    #[test]
    fn windows_that_add_at_once_as_a_day_expires_lose_nothing() {
        let folder = tempfile::tempdir().unwrap();
        let metrics = Metrics::new(folder.path().into());
        for day in 1..=60 {
            metrics.answer_on(day, tab(&[8]));
        }
        std::thread::scope(|scope| {
            for _ in 0..8 {
                scope.spawn(|| {
                    assert_eq!(metrics.answer_on(500, tab(&[8])), MetricsReply::Added);
                });
            }
        });
        assert_eq!(kept(&metrics, 500, 1), [("tab.next".into(), 8)]);
    }

    #[test]
    fn the_days_asked_for_end_with_today() {
        let folder = tempfile::tempdir().unwrap();
        let metrics = Metrics::new(folder.path().into());
        for day in 98..=100 {
            metrics.answer_on(day, tab(&[8]));
        }
        assert_eq!(kept(&metrics, 100, 1), [("tab.next".into(), 1)]);
        assert_eq!(kept(&metrics, 100, 2), [("tab.next".into(), 2)]);
        assert_eq!(kept(&metrics, 101, 1), []);
    }

    #[test]
    fn a_day_is_forgotten_after_ninety_though_nothing_is_added() {
        let folder = tempfile::tempdir().unwrap();
        let metrics = Metrics::new(folder.path().into());
        metrics.answer_on(100, tab(&[8]));
        metrics.answer_on(189, tab(&[8]));
        assert_eq!(kept(&metrics, 189, 1000), [("tab.next".into(), 2)]);
        let read = metrics.answer_on(190, MetricsRequest::Read { days: 0 });
        assert!(matches!(read, MetricsReply::Kept { .. }));
        assert_eq!(kept(&metrics, 190, 1000), [("tab.next".into(), 1)]);
    }

    #[test]
    fn versions_windows_and_working_agents_are_kept_apart() {
        let folder = tempfile::tempdir().unwrap();
        let metrics = Metrics::new(folder.path().into());
        for (version, window, busy) in [
            ("1.2.0", Window::Desktop, false),
            ("1.3.0", Window::Desktop, false),
            ("1.3.0", Window::Desktop, true),
            ("1.3.0", Window::Browser, false),
        ] {
            let measured = vec![Measured {
                what: "tab.next".into(),
                busy,
                shown: vec![8],
                work: vec![3],
            }];
            let version = version.into();
            metrics.answer_on(
                100,
                MetricsRequest::Add {
                    version,
                    window,
                    measured,
                },
            );
        }
        assert_eq!(kept(&metrics, 100, 1).len(), 4);
    }

    #[test]
    fn what_could_be_a_users_words_is_refused() {
        let folder = tempfile::tempdir().unwrap();
        let metrics = Metrics::new(folder.path().into());
        for what in ["", "a secret", "src/main.rs", "秘密", &"a".repeat(49)] {
            let answered = metrics.answer_on(100, named(what, &[8]));
            assert!(matches!(answered, MetricsReply::Refused { .. }), "{what}");
        }
        assert_eq!(kept(&metrics, 100, 1), []);
    }
}
