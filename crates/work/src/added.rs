//! What extensions add to the subjects a window looks at, as it is shown
//! to that window.

use std::collections::{BTreeMap, BTreeSet};

use adroit_extension_host::{Added, Host};
use adroit_protocol::extension::{Contribution, Subject};
use adroit_protocol::work::{Sight, WorkChange};
use tokio::sync::broadcast::{self, error::RecvError};

type Kept = BTreeMap<(String, Subject), Vec<Contribution>>;

/// What one window watches of what the extensions add.
pub(crate) struct Extended<'a> {
    host: &'a Host,
    watched: BTreeSet<Subject>,
    /// Everything the extensions add, as the host last told it.
    all: Kept,
    changes: broadcast::Receiver<Added>,
    /// What the window was last told.
    shown: Kept,
}

impl<'a> Extended<'a> {
    pub(crate) fn new(host: &'a Host) -> Self {
        let (now, changes) = host.subscribe();
        Self {
            host,
            watched: BTreeSet::new(),
            all: kept(now),
            changes,
            shown: Kept::new(),
        }
    }

    /// Watches what `sight` looks at, and lets go of what it no longer does.
    pub(crate) fn look(&mut self, sight: &Sight) {
        for subject in sight.subjects.difference(&self.watched) {
            self.host.watch(subject);
        }
        for subject in self.watched.difference(&sight.subjects) {
            self.host.unwatch(subject);
        }
        self.watched = sight.subjects.clone();
    }

    /// Waits until the extensions add something new; never, once the host
    /// is gone.
    pub(crate) async fn changed(&mut self) {
        match self.changes.recv().await {
            Ok(added) => {
                let key = (added.extension, added.subject);
                if added.contributions.is_empty() {
                    self.all.remove(&key);
                } else {
                    self.all.insert(key, added.contributions);
                }
            }
            Err(RecvError::Lagged(_)) => {
                let (now, changes) = self.host.subscribe();
                self.all = kept(now);
                self.changes = changes;
            }
            Err(RecvError::Closed) => std::future::pending().await,
        }
    }

    /// What the window is to be told for `sight` to show what is added now.
    pub(crate) fn changes(&mut self, sight: &Sight) -> Vec<WorkChange> {
        let mut now = Kept::new();
        for ((extension, subject), contributions) in &self.all {
            if !sight.subjects.contains(subject) {
                continue;
            }
            let added = self.host.for_client(
                &Added {
                    extension: extension.clone(),
                    subject: subject.clone(),
                    contributions: contributions.clone(),
                },
                sight.client.as_ref(),
            );
            if !added.contributions.is_empty() {
                now.insert((added.extension, added.subject), added.contributions);
            }
        }
        let mut changes = Vec::new();
        for (key, contributions) in &now {
            if self.shown.get(key) != Some(contributions) {
                changes.push(told(key, contributions.clone()));
            }
        }
        for key in self.shown.keys() {
            if !now.contains_key(key) {
                changes.push(told(key, Vec::new()));
            }
        }
        self.shown = now;
        changes
    }
}

impl Drop for Extended<'_> {
    fn drop(&mut self) {
        for subject in &self.watched {
            self.host.unwatch(subject);
        }
    }
}

fn kept(added: Vec<Added>) -> Kept {
    added
        .into_iter()
        .map(|added| ((added.extension, added.subject), added.contributions))
        .collect()
}

fn told((extension, subject): &(String, Subject), contributions: Vec<Contribution>) -> WorkChange {
    WorkChange::Added {
        extension: extension.clone(),
        subject: subject.clone(),
        contributions,
    }
}
