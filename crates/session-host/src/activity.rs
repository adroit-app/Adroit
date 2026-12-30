//! The root conversation's turn state, as the agent reports through ACP.

use adroit_protocol::sessions::{SessionActivity, SessionState, TurnEnding};
use serde_json::Value;

pub(crate) struct Activity {
    session: String,
    status: SessionActivity,
    quiescent: bool,
    /// Whether the agent is idle without telling what runs in the background.
    unaccounted: bool,
    /// The last thing the agent said in the turn, and the message it is.
    said: String,
    /// Whether the agent told that this turn ends with the user needed.
    awaits: bool,
    saying: Option<Value>,
    /// Whether the agent runs outside a turn it was prompted for, which it
    /// reports as work beside its idle state and never as running.
    unprompted: bool,
    /// Whether it spoke, or said that it needs the user, while it does.
    in_own_turn: bool,
}
impl Activity {
    pub(crate) fn new(session: String) -> Self {
        Self {
            session,
            quiescent: false,
            unaccounted: false,
            said: String::new(),
            awaits: false,
            saying: None,
            unprompted: false,
            in_own_turn: false,
            status: SessionActivity {
                state: SessionState::Idle,
                completed: 0,
                background: false,
                ending: None,
                cancelled: None,
            },
        }
    }
    pub(crate) fn retain_completed(&mut self, completed: u64) {
        self.status.completed = completed;
    }
    pub(crate) fn retain_ending(&mut self, ending: Option<TurnEnding>) {
        self.status.ending = ending;
    }
    pub(crate) fn retain_cancelled(&mut self, cancelled: Option<u64>) {
        self.status.cancelled = cancelled;
    }
    pub(crate) fn retain_rest(&mut self) {
        self.quiescent = true;
        self.unaccounted = false;
    }
    pub(crate) fn checkpoint_candidate(&self) -> bool {
        self.quiescent
    }
    pub(crate) fn unaccounted(&self) -> bool {
        self.unaccounted
    }
    pub(crate) fn sent(&mut self) {
        self.quiescent = false;
        self.unaccounted = false;
    }
    /// Takes the agent's word that the turn under way ends with the user
    /// `needed`, or no longer; whether one is.
    pub(crate) fn await_user(&mut self, needed: bool) -> bool {
        self.enter_own_turn();
        self.awaits = needed && self.in_turn();
        self.in_turn()
    }
    fn in_turn(&self) -> bool {
        self.in_own_turn
            || matches!(
                self.status.state,
                SessionState::Working | SessionState::Waiting
            )
    }
    /// Begins a turn of the agent's own, if it runs one not begun yet. Running
    /// alone does not: it is also reported while a prompted turn winds down,
    /// whose question still stands.
    fn enter_own_turn(&mut self) {
        if self.unprompted && !self.in_turn() {
            self.in_own_turn = true;
            self.forget_said();
            self.status.ending = None;
        }
    }
    /// How a turn that ran to its end did, by what was said in it.
    fn ended(&self) -> TurnEnding {
        if self.awaits || crate::question::asks(&self.said) {
            TurnEnding::Asked
        } else {
            TurnEnding::Finished
        }
    }
    fn forget_said(&mut self) {
        self.awaits = false;
        self.said.clear();
        self.saying = None;
    }
    /// The user spoke, which may be what the agent said it waits for.
    pub(crate) fn prompted(&mut self) {
        self.awaits = false;
    }
    pub(crate) fn status(&self) -> SessionActivity {
        self.status.clone()
    }
    pub(crate) fn received(&mut self, message: &Value, seq: u64) {
        if message["method"] != "session/update" || message["params"]["sessionId"] != self.session {
            return;
        }
        let update = &message["params"]["update"];
        self.hear(update);
        if update["sessionUpdate"] != "state_update" {
            return;
        }
        self.status.background = update["background"]
            .as_array()
            .is_some_and(|work| !work.is_empty());
        self.unprompted = update["state"] == "idle"
            && update["background"].as_array().is_some_and(|work| {
                work.iter().any(|one| {
                    one["type"] == "_acp-adapter/unreported-work"
                        && one["reason"] != "uncertain"
                        && one["reason"] != "coverage_lost"
                })
            });
        self.unaccounted = update["state"] == "idle" && !update["background"].is_array();
        self.quiescent = update["state"] == "idle"
            && update["background"].as_array().is_some_and(Vec::is_empty)
            && update["stopReason"] != "error"
            && update.get("error").is_none();
        match update["state"].as_str() {
            Some("running") => {
                // Also told within a turn, as its background work changes.
                if !matches!(
                    self.status.state,
                    SessionState::Working | SessionState::Waiting
                ) {
                    self.forget_said();
                }
                self.in_own_turn = false;
                self.status.state = SessionState::Working;
                self.status.ending = None;
            }
            Some("requires_action") => self.status.state = SessionState::Waiting,
            Some("idle") => {
                if self.in_turn() && !(self.in_own_turn && self.unprompted) {
                    self.status.completed = seq;
                    if update["stopReason"] == "cancelled" {
                        self.status.cancelled = Some(crate::run::now());
                    }
                    self.status.ending = match update["stopReason"].as_str() {
                        // Tells of the prompted turn before one of the agent's own.
                        _ if self.in_own_turn => Some(self.ended()),
                        None | Some("end_turn") => Some(self.ended()),
                        // Cut short, by the user or by a limit.
                        Some(_) => None,
                    };
                    self.in_own_turn = false;
                }
                self.status.state =
                    if update["stopReason"] == "error" || update.get("error").is_some() {
                        self.status.ending = None;
                        SessionState::Failed
                    } else {
                        SessionState::Idle
                    };
            }
            _ => {}
        }
    }

    fn hear(&mut self, update: &Value) {
        let whole = match update["sessionUpdate"].as_str() {
            Some("agent_message") => true,
            Some("agent_message_chunk") => false,
            // An agent that does not name its messages starts another after a tool.
            Some("tool_call") if self.saying == Some(Value::Null) => {
                self.saying = None;
                return;
            }
            _ => return,
        };
        self.enter_own_turn();
        let id = &update["messageId"];
        if whole || self.saying.as_ref() != Some(id) {
            self.said.clear();
            self.saying = Some(id.clone());
        }
        let content = &update["content"];
        let blocks = content
            .as_array()
            .map_or(std::slice::from_ref(content), Vec::as_slice);
        self.said
            .extend(blocks.iter().filter_map(|block| block["text"].as_str()));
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
    fn when_the_user_cut_a_turn_short_is_told_past_the_turns_after_it() {
        let mut activity = Activity::new("root".into());
        let before = crate::run::now();
        for (stop, cancelled) in [
            ("end_turn", false),
            ("max_tokens", false),
            ("cancelled", true),
            ("end_turn", true),
        ] {
            report(&mut activity, "root", "running", 1);
            activity.received(&json!({"method":"session/update","params":{"sessionId":"root","update":{"sessionUpdate":"state_update","state":"idle","stopReason":stop}}}), 2);
            let told = activity.status().cancelled;
            assert_eq!(told.is_some_and(|at| at >= before), cancelled, "{stop}");
        }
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

    fn says(activity: &mut Activity, session: &str, message: &str, text: &str) {
        activity.received(&json!({"method":"session/update","params":{"sessionId":session,"update":{"sessionUpdate":"agent_message_chunk","messageId":message,"content":{"type":"text","text":text}}}}), 1);
    }

    #[test]
    fn a_turn_ends_asked_or_finished_by_the_last_thing_said_in_it() {
        let mut activity = Activity::new("root".into());
        report(&mut activity, "root", "running", 1);
        says(&mut activity, "root", "a", "Shall I look?");
        assert_eq!(activity.status().ending, None);
        says(&mut activity, "root", "b", "Shall I me");
        report(&mut activity, "root", "running", 2);
        says(&mut activity, "root", "b", "rge it?");
        says(&mut activity, "child", "c", "Merged.");
        report(&mut activity, "root", "idle", 3);
        assert_eq!(activity.status().ending, Some(TurnEnding::Asked));
        // Told again once its background work is gone.
        report(&mut activity, "root", "idle", 4);
        assert_eq!(activity.status().ending, Some(TurnEnding::Asked));

        report(&mut activity, "root", "running", 5);
        assert_eq!(activity.status().ending, None);
        says(&mut activity, "root", "d", "Shall I?");
        says(&mut activity, "root", "e", "Merged.");
        report(&mut activity, "root", "idle", 6);
        assert_eq!(activity.status().ending, Some(TurnEnding::Finished));

        report(&mut activity, "root", "running", 7);
        report(&mut activity, "root", "idle", 8);
        assert_eq!(activity.status().ending, Some(TurnEnding::Finished));
    }

    #[test]
    fn a_turn_ends_asked_by_a_japanese_question_without_a_mark() {
        let mut activity = Activity::new("root".into());
        report(&mut activity, "root", "running", 1);
        says(&mut activity, "root", "a", "どうしますか。");
        report(&mut activity, "root", "idle", 2);
        assert_eq!(activity.status().ending, Some(TurnEnding::Asked));
    }

    #[test]
    fn a_turn_whose_agent_said_it_needs_the_user_ends_asked_whatever_it_said_last() {
        let mut activity = Activity::new("root".into());
        assert!(!activity.await_user(true), "no turn runs");
        report(&mut activity, "root", "running", 1);
        assert!(activity.await_user(true));
        report(&mut activity, "root", "requires_action", 2);
        report(&mut activity, "root", "running", 3);
        says(&mut activity, "root", "a", "Tell me once it is merged.");
        report(&mut activity, "root", "idle", 4);
        assert_eq!(activity.status().ending, Some(TurnEnding::Asked));

        report(&mut activity, "root", "running", 5);
        report(&mut activity, "root", "idle", 6);
        assert_eq!(activity.status().ending, Some(TurnEnding::Finished));

        // What it needed came before the turn was over.
        report(&mut activity, "root", "running", 7);
        assert!(activity.await_user(true));
        activity.prompted();
        report(&mut activity, "root", "idle", 8);
        assert_eq!(activity.status().ending, Some(TurnEnding::Finished));
    }

    fn rests(activity: &mut Activity, background: Value, seq: u64) {
        activity.received(&json!({"method":"session/update","params":{"sessionId":"root","update":{"sessionUpdate":"state_update","state":"idle","stopReason":"end_turn","background":background}}}), seq);
    }

    /// A root at rest whose last turn asked, with a command left running.
    fn asked_with_work_left() -> Activity {
        let mut activity = Activity::new("root".into());
        report(&mut activity, "root", "running", 1);
        says(&mut activity, "root", "a", "Shall I push it?");
        rests(&mut activity, json!([{"type":"terminal"}]), 2);
        assert_eq!(activity.status().ending, Some(TurnEnding::Asked));
        activity
    }

    fn on_its_own() -> Value {
        json!([{"type":"terminal"},{"type":"_acp-adapter/unreported-work","reason":"native_running"}])
    }

    #[test]
    fn a_turn_the_agent_starts_on_its_own_ends_by_what_it_said_in_it() {
        for (said, ending) in [
            ("CI passed. Nothing to decide.", TurnEnding::Finished),
            ("CI passed. Shall I merge it?", TurnEnding::Asked),
        ] {
            let mut activity = asked_with_work_left();
            rests(&mut activity, on_its_own(), 3);
            says(&mut activity, "root", "b", said);
            assert_eq!(activity.status().ending, None);
            // Told again as its background work changes.
            rests(&mut activity, on_its_own(), 4);
            assert_eq!(activity.status().ending, None);
            assert_eq!(activity.status().completed, 2);
            rests(&mut activity, json!([]), 5);
            assert_eq!(activity.status().ending, Some(ending), "{said}");
            assert_eq!(activity.status().completed, 5);
        }
    }

    #[test]
    fn an_agent_can_say_it_needs_the_user_in_a_turn_it_started_on_its_own() {
        let mut activity = asked_with_work_left();
        assert!(!activity.await_user(true), "no turn runs");
        rests(&mut activity, on_its_own(), 3);
        assert!(activity.await_user(true));
        says(&mut activity, "root", "b", "Tell me once it is merged.");
        rests(&mut activity, json!([]), 4);
        assert_eq!(activity.status().ending, Some(TurnEnding::Asked));

        rests(&mut activity, on_its_own(), 5);
        says(&mut activity, "root", "c", "It is merged.");
        rests(&mut activity, json!([]), 6);
        assert_eq!(activity.status().ending, Some(TurnEnding::Finished));
    }

    #[test]
    fn a_question_stands_while_the_agent_says_nothing_after_it() {
        let mut activity = asked_with_work_left();
        rests(&mut activity, on_its_own(), 3);
        says(&mut activity, "child", "b", "Built.");
        rests(&mut activity, json!([]), 4);
        assert_eq!(activity.status().ending, Some(TurnEnding::Asked));
        assert_eq!(activity.status().completed, 2);
    }

    #[test]
    fn a_turn_of_the_agents_own_is_over_once_only_work_it_lost_track_of_is_left() {
        let lost = || json!([{"type":"_acp-adapter/unreported-work","reason":"uncertain"}]);
        for (said, ending) in [
            ("I schedule a check.", TurnEnding::Finished),
            ("Shall I merge it?", TurnEnding::Asked),
        ] {
            let mut activity = asked_with_work_left();
            rests(&mut activity, on_its_own(), 3);
            says(&mut activity, "root", "b", said);
            assert_eq!(activity.status().ending, None);
            assert_eq!(activity.status().completed, 2);

            rests(&mut activity, lost(), 4);
            assert_eq!(activity.status().ending, Some(ending), "{said}");
            assert_eq!(activity.status().completed, 4);
            assert!(activity.status().background);
            assert!(!activity.checkpoint_candidate());
            assert!(!activity.await_user(true), "no turn runs");

            // That work can stay listed for as long as the session lives.
            rests(&mut activity, lost(), 5);
            assert_eq!(activity.status().completed, 4);
        }
    }

    #[test]
    fn unreported_work_of_a_reason_not_known_is_taken_for_a_turn_of_the_agents_own() {
        for (reason, own) in [
            ("native_running", true),
            ("something_new", true),
            ("uncertain", false),
            ("coverage_lost", false),
        ] {
            let mut activity = asked_with_work_left();
            rests(
                &mut activity,
                json!([{"type":"_acp-adapter/unreported-work","reason":reason}]),
                3,
            );
            assert_eq!(activity.await_user(true), own, "{reason}");
        }
    }

    #[test]
    fn how_the_prompted_turn_before_it_stopped_says_nothing_of_a_turn_of_the_agents_own() {
        let mut activity = Activity::new("root".into());
        let stopped = |background| json!({"method":"session/update","params":{"sessionId":"root","update":{"sessionUpdate":"state_update","state":"idle","stopReason":"cancelled","background":background}}});
        report(&mut activity, "root", "running", 1);
        activity.received(&stopped(json!([])), 2);
        assert_eq!(activity.status().ending, None);
        activity.received(&stopped(on_its_own()), 3);
        says(
            &mut activity,
            "root",
            "a",
            "The build ended. Shall I go on?",
        );
        activity.received(&stopped(json!([])), 4);
        assert_eq!(activity.status().ending, Some(TurnEnding::Asked));
    }

    #[test]
    fn an_agent_can_take_back_that_it_needs_the_user_before_its_turn_is_over() {
        let mut activity = Activity::new("root".into());
        assert!(!activity.await_user(false), "no turn runs");
        report(&mut activity, "root", "running", 1);
        assert!(activity.await_user(true));
        assert!(activity.await_user(false));
        says(&mut activity, "root", "a", "Nothing to decide.");
        report(&mut activity, "root", "idle", 2);
        assert_eq!(activity.status().ending, Some(TurnEnding::Finished));
    }

    #[test]
    fn a_turn_cut_short_or_failed_neither_asked_nor_finished() {
        for stop in ["cancelled", "max_tokens", "refusal", "error"] {
            let mut activity = Activity::new("root".into());
            report(&mut activity, "root", "running", 1);
            assert!(activity.await_user(true));
            says(&mut activity, "root", "a", "Shall I?");
            activity.received(&json!({"method":"session/update","params":{"sessionId":"root","update":{"sessionUpdate":"state_update","state":"idle","stopReason":stop}}}), 2);
            assert_eq!(activity.status().ending, None, "{stop}");
        }
    }
}
