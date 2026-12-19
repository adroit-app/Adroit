//! The root conversation's turn state, as the agent reports through ACP.

use adroit_protocol::sessions::{SessionActivity, SessionState};
use serde_json::Value;

pub(crate) struct Activity {
    session: String,
    status: SessionActivity,
    quiescent: bool,
}
impl Activity {
    pub(crate) fn new(session: String) -> Self {
        Self {
            session,
            quiescent: false,
            status: SessionActivity {
                state: SessionState::Idle,
                completed: 0,
                background: false,
            },
        }
    }
    pub(crate) fn retain_completed(&mut self, completed: u64) {
        self.status.completed = completed;
    }
    pub(crate) fn checkpoint_candidate(&self) -> bool {
        self.quiescent
    }
    pub(crate) fn sent(&mut self) {
        self.quiescent = false;
    }
    pub(crate) fn status(&self) -> SessionActivity {
        self.status.clone()
    }
    pub(crate) fn received(&mut self, message: &Value, seq: u64) {
        if message["method"] != "session/update" || message["params"]["sessionId"] != self.session {
            return;
        }
        let update = &message["params"]["update"];
        if update["sessionUpdate"] != "state_update" {
            return;
        }
        self.status.background = update["background"]
            .as_array()
            .is_some_and(|work| !work.is_empty());
        self.quiescent = update["state"] == "idle"
            && update["background"].as_array().is_some_and(Vec::is_empty)
            && update["stopReason"] != "error"
            && update.get("error").is_none();
        match update["state"].as_str() {
            Some("running") => self.status.state = SessionState::Working,
            Some("requires_action") => self.status.state = SessionState::Waiting,
            Some("idle") => {
                if matches!(
                    self.status.state,
                    SessionState::Working | SessionState::Waiting
                ) {
                    self.status.completed = seq;
                }
                self.status.state =
                    if update["stopReason"] == "error" || update.get("error").is_some() {
                        SessionState::Failed
                    } else {
                        SessionState::Idle
                    };
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn report(activity: &mut Activity, session: &str, state: &str, seq: u64) {
        activity.received(&json!({"method":"session/update","params":{"sessionId":session,"update":{"sessionUpdate":"state_update","state":state}}}), seq);
    }
    #[test]
    fn accepting_a_v2_prompt_does_not_finish_its_turn() {
        let mut activity = Activity::new("root".into());
        report(&mut activity, "root", "running", 1);
        activity.received(&json!({"id":1,"result":{"messageId":"m1"}}), 4);
        assert_eq!(activity.status().state, SessionState::Working);
        assert_eq!(activity.status().completed, 0);
        report(&mut activity, "root", "idle", 5);
        assert_eq!(activity.status().state, SessionState::Idle);
        assert_eq!(activity.status().completed, 5);
    }
    #[test]
    fn child_updates_cannot_finish_the_root_turn_and_a_reported_failure_is_retained() {
        let mut activity = Activity::new("root".into());
        report(&mut activity, "root", "running", 1);
        report(&mut activity, "child", "idle", 2);
        assert_eq!(activity.status().state, SessionState::Working);
        activity.received(&json!({"method":"session/update","params":{"sessionId":"root","update":{"sessionUpdate":"state_update","state":"idle","stopReason":"error"}}}), 3);
        assert_eq!(activity.status().state, SessionState::Failed);
        assert_eq!(activity.status().completed, 3);
    }
    #[test]
    fn work_left_in_the_background_is_told_until_the_agent_reports_it_gone() {
        let mut activity = Activity::new("root".into());
        for (session, background, left) in [
            ("root", Value::Null, false),
            ("child", json!([{"type":"_vendor/work"}]), false),
            ("root", json!([{"type":"_vendor/work"}]), true),
            ("child", json!([]), true),
            ("root", json!([]), false),
        ] {
            activity.received(&json!({"method":"session/update","params":{"sessionId":session,"update":{"sessionUpdate":"state_update","state":"idle","background":background}}}), 1);
            assert_eq!(activity.status().background, left, "{session} {background}");
            assert_eq!(activity.status().state, SessionState::Idle);
        }
    }
    #[test]
    fn only_an_explicit_root_idle_with_no_background_work_can_be_checkpointed() {
        let mut activity = Activity::new("root".into());
        assert!(!activity.checkpoint_candidate());
        for (session, state, background, ready) in [
            ("child", "idle", json!([]), false),
            ("root", "idle", Value::Null, false),
            ("root", "running", json!([]), false),
            ("root", "requires_action", json!([]), false),
            ("root", "idle", json!([{"type":"_vendor/work"}]), false),
            ("root", "idle", json!([]), true),
            ("child", "running", json!([]), true),
            ("root", "idle", Value::Null, false),
            ("root", "idle", json!([]), true),
        ] {
            activity.received(&json!({"method":"session/update","params":{"sessionId":session,"update":{"sessionUpdate":"state_update","state":state,"background":background}}}), 1);
            assert_eq!(
                activity.checkpoint_candidate(),
                ready,
                "{session} {state} {background}"
            );
        }
        activity.received(&json!({"method":"session/update","params":{"sessionId":"root","update":{"sessionUpdate":"state_update","state":"idle","background":[],"stopReason":"error"}}}), 2);
        assert!(!activity.checkpoint_candidate());
    }
}
