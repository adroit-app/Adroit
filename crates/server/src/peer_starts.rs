//! The server offers attention; a window alone decides whether to move.

use adroit_protocol::sessions::SessionsReply;
use std::collections::HashMap;
use std::sync::Mutex;

#[derive(Default)]
pub(super) struct PeerStarts(Mutex<HashMap<String, String>>);

impl PeerStarts {
    pub(super) fn record(&self, id: &str, parent: &str) {
        self.0
            .lock()
            .expect("peer openings")
            .insert(id.into(), parent.into());
    }

    pub(super) fn apply(&self, mut reply: SessionsReply) -> SessionsReply {
        let hints = self.0.lock().expect("peer openings");
        match &mut reply {
            SessionsReply::Sessions { sessions, .. } => {
                for session in sessions {
                    session.reveal_from = hints.get(&session.id).cloned();
                }
            }
            SessionsReply::Started { session } | SessionsReply::Renamed { session } => {
                session.reveal_from = hints.get(&session.id).cloned();
            }
            _ => {}
        }
        reply
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn listing() -> SessionsReply {
        serde_json::from_value(json!({"op":"sessions","sessions":[{
            "id":"child","cwd":"/work","workspace":"/work","worktree":"/work",
            "agent":"test","started":0,"running":true,"waiting":false
        }]}))
        .unwrap()
    }

    #[test]
    fn an_attention_offer_is_visible_without_changing_the_retained_conversation() {
        let starts = PeerStarts::default();
        let original = listing();
        starts.record("child", "parent-code");
        let public = serde_json::to_value(starts.apply(original.clone())).unwrap();
        assert_eq!(public["sessions"][0]["reveal_from"], "parent-code");
        assert!(
            serde_json::to_value(&original).unwrap()["sessions"][0]
                .get("reveal_from")
                .is_none()
        );
        let restarted = PeerStarts::default();
        assert!(
            serde_json::to_value(restarted.apply(original)).unwrap()["sessions"][0]
                .get("reveal_from")
                .is_none()
        );
    }

    #[test]
    fn a_background_or_unknown_opening_has_no_attention_offer() {
        let starts = PeerStarts::default();
        starts.record("another-child", "parent-code");
        assert!(
            serde_json::to_value(starts.apply(listing())).unwrap()["sessions"][0]
                .get("reveal_from")
                .is_none()
        );
    }
}
