//! Quiescence must last continuously, then every input path must reach a fence.

use std::collections::BTreeSet;
use std::time::{Duration, Instant};

use crate::router::ClientId;

/// How long a session told to sleep after its turn stays quiet first, so that
/// a turn the agent goes straight on with is not cut off.
pub(crate) const SETTLED: Duration = Duration::from_secs(2);

pub(crate) struct Idle {
    after: Duration,
    since: Option<Instant>,
}

impl Idle {
    pub(crate) fn new(after: Duration) -> Self {
        Self { after, since: None }
    }

    pub(crate) fn observe(&mut self, eligible: bool, now: Instant) -> bool {
        if !eligible {
            self.since = None;
            return false;
        }
        let since = self.since.get_or_insert(now);
        now.saturating_duration_since(*since) >= self.after
    }

    pub(crate) fn input(&mut self) {
        self.since = None;
    }
}

pub(crate) struct Fences {
    pub(crate) epoch: u64,
    until: Instant,
    waiting: BTreeSet<ClientId>,
}

impl Fences {
    pub(crate) fn new(epoch: u64, until: Instant) -> Self {
        Self {
            epoch,
            until,
            waiting: BTreeSet::new(),
        }
    }

    pub(crate) fn join(&mut self, client: ClientId) {
        self.waiting.insert(client);
    }

    pub(crate) fn reached(&mut self, client: ClientId, epoch: u64) {
        if epoch == self.epoch {
            self.waiting.remove(&client);
        }
    }

    pub(crate) fn left(&mut self, client: ClientId) {
        self.waiting.remove(&client);
    }

    pub(crate) fn expired(&self, now: Instant) -> bool {
        now >= self.until
    }

    pub(crate) fn ready(&self, now: Instant) -> bool {
        self.waiting.is_empty() && !self.expired(now)
    }
}

pub(crate) struct Preparing {
    pub(crate) fences: Fences,
    pub(crate) paused: BTreeSet<ClientId>,
    pub(crate) requested: Option<(String, u64)>,
    pub(crate) token: Option<String>,
    pub(crate) parking: bool,
    /// Whether the host sleeps once this is done, or only keeps a checkpoint.
    pub(crate) sleeps: bool,
}

impl Preparing {
    pub(crate) fn new(epoch: u64, until: Instant, sleeps: bool) -> Self {
        Self {
            fences: Fences::new(epoch, until),
            paused: BTreeSet::new(),
            requested: None,
            token: None,
            parking: false,
            sleeps,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{Duration, Instant};

    #[test]
    fn eligibility_must_hold_continuously_and_repeated_idle_reports_do_not_restart_the_clock() {
        let start = Instant::now();
        let mut idle = Idle::new(Duration::from_secs(1800));
        assert!(!idle.observe(false, start));
        assert!(!idle.observe(true, start));
        assert!(!idle.observe(true, start + Duration::from_secs(1799)));
        assert!(idle.observe(true, start + Duration::from_secs(1800)));
        assert!(!idle.observe(false, start + Duration::from_secs(1801)));
        assert!(!idle.observe(true, start + Duration::from_secs(1802)));
        assert!(!idle.observe(true, start + Duration::from_secs(3601)));
        assert!(idle.observe(true, start + Duration::from_secs(3602)));
    }

    #[test]
    fn a_new_input_resets_the_idle_period_even_if_the_agent_still_reports_idle() {
        let start = Instant::now();
        let mut idle = Idle::new(Duration::from_secs(30));
        idle.observe(true, start);
        idle.input();
        assert!(!idle.observe(true, start + Duration::from_secs(60)));
        assert!(idle.observe(true, start + Duration::from_secs(90)));
    }

    #[test]
    fn preparation_waits_for_every_connection_including_new_arrivals_and_ignores_old_epochs() {
        let start = Instant::now();
        let mut fence = Fences::new(17, start + Duration::from_secs(10));
        fence.join(1);
        fence.join(2);
        assert!(!fence.ready(start));
        fence.reached(1, 16);
        fence.reached(2, 17);
        assert!(!fence.ready(start));
        fence.join(3);
        fence.reached(1, 17);
        assert!(!fence.ready(start));
        fence.left(3);
        assert!(fence.ready(start));
        assert!(!fence.ready(start + Duration::from_secs(10)));
        assert!(fence.expired(start + Duration::from_secs(10)));
    }
}
