//! A provisional native continuation: no command may run until its controller
//! commits the fenced boundary and the old process group has ended.
use std::collections::BTreeSet;
use std::time::{Duration, Instant};

use super::*;

pub(super) struct Native {
    pub(super) owner: ClientId,
    pub(super) fences: crate::idle::Fences,
    pub(super) paused: BTreeSet<ClientId>,
    pub(super) through: u64,
    pub(super) requested: Option<String>,
    pub(super) ready: bool,
}

impl Native {
    pub(super) fn new(owner: ClientId, epoch: u64, through: u64) -> Self {
        Self {
            owner,
            fences: crate::idle::Fences::new(epoch, Instant::now() + Duration::from_secs(15)),
            paused: BTreeSet::new(),
            through,
            requested: None,
            ready: false,
        }
    }

    pub(super) fn join(
        &mut self,
        client: ClientId,
        clients: &mut HashMap<ClientId, Outbox>,
    ) -> io::Result<()> {
        self.fences.join(client);
        self.paused.insert(client);
        private(
            clients,
            client,
            host::Reply::Pause {
                epoch: self.fences.epoch,
            },
        )
    }

    pub(super) fn unchanged(&self, hub: &Hub) -> bool {
        hub.checkpoint_candidate() && hub.position() == self.through
    }
}

pub(super) fn refuse(
    clients: &mut HashMap<ClientId, Outbox>,
    client: ClientId,
    reason: &str,
) -> io::Result<()> {
    private(
        clients,
        client,
        host::Reply::NativeTuiRefused {
            reason: reason.into(),
        },
    )
}

pub(super) fn cancel(
    native: &mut Option<Native>,
    clients: &mut HashMap<ClientId, Outbox>,
    reason: Option<&str>,
) -> io::Result<()> {
    if let Some(native) = native.take() {
        if let Some(reason) = reason {
            refuse(clients, native.owner, reason)?;
        }
        for client in native.paused {
            private(
                clients,
                client,
                host::Reply::Resume {
                    epoch: native.fences.epoch,
                },
            )?;
        }
    }
    Ok(())
}

/// Before readiness, prior input cancels the handoff and is delivered normally.
/// After readiness, a relay violating its pause is disconnected without an
/// acknowledgment, so it can retry its retained input after the handoff.
pub(super) fn input(
    native: &mut Option<Native>,
    clients: &mut HashMap<ClientId, Outbox>,
    client: ClientId,
) -> io::Result<bool> {
    if let Some(native) = native.as_mut().filter(|native| native.ready) {
        native.fences.left(client);
        native.paused.remove(&client);
        clients.remove(&client);
        return Ok(false);
    }
    cancel(
        native,
        clients,
        Some("session input arrived during native preparation"),
    )?;
    Ok(true)
}
