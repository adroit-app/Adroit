//! The `metrics` stream: how fast a window reacted to what its user did, kept
//! on the machine for whoever works on Adroit's speed.
//!
//! A client opens the stream for one request, and the server answers once
//! and ends it.

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum MetricsRequest {
    /// Adds what a window measured to what the machine keeps.
    Add {
        /// The version of the window's page, which a page left open keeps when
        /// the server is updated.
        version: String,
        window: Window,
        measured: Vec<Measured>,
    },
    /// What is kept of the last `days` days, today included.
    Read { days: u32 },
}

/// What draws a window, as the same page is not equally fast in each.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Window {
    Desktop,
    Browser,
}

/// The times one kind of reaction took, in milliseconds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Measured {
    /// What was done, by a name the page has for it, such as `tab.next`;
    /// never what was typed or opened.
    pub what: String,
    /// Whether an agent worked meanwhile, so that its answer was drawn too.
    pub busy: bool,
    /// From what the user did until the frame that shows it.
    pub shown: Vec<u32>,
    /// The part of each spent working rather than waiting for the frame.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub work: Vec<u32>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum MetricsReply {
    Added,
    Kept { reactions: Vec<Reaction> },
    Refused { reason: String },
}

/// Every time one kind of reaction took in one version.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reaction {
    pub what: String,
    pub version: String,
    pub window: Window,
    pub busy: bool,
    pub shown: Times,
    pub work: Times,
}

/// How many times took how long: pairs of milliseconds, rising, and a count.
/// Long times are kept to within a twentieth.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(transparent)]
pub struct Times(Vec<(u32, u64)>);

impl Times {
    pub fn add(&mut self, ms: u32) {
        self.add_many(kept_as(ms), 1);
    }

    pub fn merge(&mut self, other: &Self) {
        for &(ms, count) in &other.0 {
            self.add_many(ms, count);
        }
    }

    fn add_many(&mut self, ms: u32, count: u64) {
        match self.0.binary_search_by_key(&ms, |&(ms, _)| ms) {
            Ok(at) => self.0[at].1 = self.0[at].1.saturating_add(count),
            Err(at) => self.0.insert(at, (ms, count)),
        }
    }

    pub fn count(&self) -> u64 {
        self.0
            .iter()
            .fold(0, |sum, &(_, count)| sum.saturating_add(count))
    }

    /// The time that `percent` of them did not exceed; none when there are none.
    pub fn percentile(&self, percent: u64) -> Option<u32> {
        let rank = (self.count().saturating_mul(percent)).div_ceil(100).max(1);
        let mut passed = 0u64;
        self.0
            .iter()
            .find(|&&(_, count)| {
                passed = passed.saturating_add(count);
                passed >= rank
            })
            .map(|&(ms, _)| ms)
    }
}

/// `ms` as it is kept: itself while a millisecond matters, else rounded up.
fn kept_as(ms: u32) -> u32 {
    const LONGEST: u32 = 60_000;
    let ms = ms.min(LONGEST);
    let step = match ms {
        0..=40 => 1,
        41..=100 => 2,
        101..=400 => 5,
        401..=1_000 => 20,
        1_001..=4_000 => 50,
        _ => 200,
    };
    ms.div_ceil(step) * step
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn times(all: impl IntoIterator<Item = u32>) -> Times {
        let mut times = Times::default();
        all.into_iter().for_each(|ms| times.add(ms));
        times
    }

    #[test]
    fn a_window_adds_what_it_measured() {
        let add = json!({
            "op": "add",
            "window": "desktop",
            "version": "0.23.0",
            "measured": [
                {"what": "tab.next", "busy": true, "shown": [16, 21], "work": [9, 12]},
                {"what": "frame", "busy": true, "shown": [17]},
            ],
        });
        let read: MetricsRequest = serde_json::from_value(add.clone()).unwrap();
        assert_eq!(serde_json::to_value(&read).unwrap(), add);
    }

    #[test]
    fn a_percentile_is_a_time_that_many_did_not_exceed() {
        let hundred = times(1..=40).percentile(50);
        assert_eq!(hundred, Some(20));
        let slow_once = times(std::iter::repeat_n(5, 19).chain([300]));
        assert_eq!(slow_once.percentile(50), Some(5));
        assert_eq!(slow_once.percentile(95), Some(5));
        assert_eq!(slow_once.percentile(100), Some(300));
        assert_eq!(Times::default().percentile(50), None);
    }

    #[test]
    fn a_long_time_is_kept_to_within_a_twentieth_and_never_as_shorter() {
        for ms in 0..=60_000 {
            let kept = times([ms]).percentile(50).unwrap();
            assert!(kept >= ms, "{ms} was kept as {kept}");
            assert!((kept - ms) * 20 <= ms, "{ms} was kept as {kept}");
        }
        assert_eq!(times([u32::MAX]).percentile(50), Some(60_000));
    }

    #[test]
    fn times_of_several_days_are_one_distribution() {
        let mut both = times([3, 9]);
        both.merge(&times([3, 4]));
        assert_eq!(both, times([3, 3, 4, 9]));
        assert_eq!(both.count(), 4);
    }
}
