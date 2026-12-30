//! What a parent is shown of its children, and how it answers what one asks.

use adroit_protocol::sessions::Session;
use adroit_protocol::timeline::{Status, Tree};
use serde_json::{Map, Value, json};

/// How many of a plan's open goals are told in words.
const GOALS: usize = 8;

/// How many steps of a goal are named in words, of those under way and of
/// those blocked.
const STEPS: usize = 3;

/// How many characters of a title or a note are told in words.
const WORDS: usize = 80;

/// A child as its parent looks at it.
pub struct Child {
    pub session: Session,
    /// How long nothing was logged of it, while it works.
    pub quiet_seconds: Option<u64>,
    /// The ACP requests of its agent that wait for an answer.
    pub asks: Vec<Value>,
    pub plan: Vec<Tree>,
}

/// `child` for its parent's agent; with its whole plan when `whole`.
pub(crate) fn shown(child: &Child, whole: bool) -> Value {
    let session = &child.session;
    let mut shown = json!({
        "id": session.id,
        "code": session.code,
        "name": session.title,
        "cwd": session.cwd,
        "agent": session.agent,
        "state": crate::tools::state(session),
        "asks": child.asks.iter().map(asked).collect::<Vec<_>>(),
    });
    if session.named_by_user {
        shown["named_by_user"] = json!(true);
    }
    if session.background {
        shown["background"] = json!(true);
    }
    if let Some(quiet) = child.quiet_seconds {
        shown["quiet_seconds"] = json!(quiet);
    }
    shown["plan"] = if whole {
        json!(child.plan)
    } else {
        child.plan.iter().map(goal).collect()
    };
    shown
}

fn goal(tree: &Tree) -> Value {
    let under_way: Vec<_> = steps_that(tree, Status::InProgress)
        .iter()
        .map(|step| &step.task.title)
        .collect();
    let blocked: Vec<_> = steps_that(tree, Status::Blocked)
        .iter()
        .map(|step| json!({"title": step.task.title, "note": step.task.note}))
        .collect();
    json!({
        "goal": tree.task.title,
        "status": tree.status,
        "completed": tree.progress.completed,
        "steps": tree.leaves,
        "steps_done": tree.leaves_done,
        "under_way": under_way,
        "blocked": blocked,
        "note": tree.task.note,
    })
}

/// How `plan` stands as a Markdown list, short however large the plan is;
/// none without a goal.
pub fn plan_in_words(plan: &[Tree]) -> Option<String> {
    let (done, open): (Vec<_>, Vec<_>) = plan
        .iter()
        .partition(|goal| goal.status == Status::Completed);
    let mut lines: Vec<_> = open.iter().take(GOALS).map(|goal| in_words(goal)).collect();
    if open.len() > GOALS {
        let more = open.len() - GOALS;
        lines.push(format!(
            "- {more} more goal{}; `children` has all of them",
            plural(more)
        ));
    }
    if !done.is_empty() {
        lines.push(format!(
            "- {} goal{} completed",
            done.len(),
            plural(done.len())
        ));
    }
    (!lines.is_empty()).then(|| lines.join("\n"))
}

fn in_words(goal: &Tree) -> String {
    let title = cut(&goal.task.title);
    if goal.children.is_empty() {
        let stands = match goal.status {
            Status::Pending => "not begun",
            Status::InProgress => "under way",
            Status::Completed => "completed",
            Status::Blocked => "blocked",
        };
        return format!("- {title}: {stands}{}", note(goal));
    }
    // Rounded up, a goal yet open would read as done.
    let percent = (goal.progress.completed * 100.0).round().min(99.0);
    let mut line = format!(
        "- {title}: {} of {} steps done ({percent}%)",
        goal.leaves_done, goal.leaves
    );
    for (stands, status) in [
        ("under way", Status::InProgress),
        ("blocked", Status::Blocked),
    ] {
        let steps = steps_that(goal, status);
        if steps.is_empty() {
            continue;
        }
        let mut named: Vec<_> = steps
            .iter()
            .take(STEPS)
            .map(|step| format!("{}{}", cut(&step.task.title), note(step)))
            .collect();
        if steps.len() > STEPS {
            named.push(format!("and {} more", steps.len() - STEPS));
        }
        line.push_str(&format!("; {stands}: {}", named.join(", ")));
    }
    line
}

/// Why a blocked `step` is.
fn note(step: &Tree) -> String {
    match &step.task.note {
        Some(note) if step.status == Status::Blocked && !note.trim().is_empty() => {
            format!(" ({})", cut(note))
        }
        _ => String::new(),
    }
}

/// `text` on one line, and no longer than [`WORDS`].
fn cut(text: &str) -> String {
    let line = text.split_whitespace().collect::<Vec<_>>().join(" ");
    match line.char_indices().nth(WORDS) {
        Some((end, _)) => format!("{}…", &line[..end]),
        None => line,
    }
}

fn plural(count: usize) -> &'static str {
    if count == 1 { "" } else { "s" }
}

fn steps_that(tree: &Tree, status: Status) -> Vec<&Tree> {
    let mut found = Vec::new();
    steps(tree, &mut |step| {
        if step.status == status {
            found.push(step);
        }
    });
    found
}

fn steps<'a>(tree: &'a Tree, visit: &mut impl FnMut(&'a Tree)) {
    if tree.children.is_empty() {
        visit(tree);
    }
    for child in &tree.children {
        steps(child, visit);
    }
}

/// The agent's `request` as a parent reads it: its id, and what it asks
/// with only the choices a parent may take.
pub fn asked(request: &Value) -> Value {
    let mut asks = request["params"].as_object().cloned().unwrap_or_default();
    asks.remove("sessionId");
    asks.remove("_meta");
    let kind = match request["method"].as_str() {
        Some("session/request_permission") => {
            asks.insert("options".into(), once(request).cloned().collect());
            "permission"
        }
        Some("elicitation/create") if asks.get("mode") == Some(&json!("form")) => "form",
        _ => "for the user alone",
    };
    let mut shown = Map::new();
    shown.insert("question".into(), request["id"].clone());
    shown.insert("kind".into(), kind.into());
    shown.extend(asks);
    Value::Object(shown)
}

/// The choices of a permission request that hold for this once.
fn once(request: &Value) -> impl Iterator<Item = &Value> {
    request["params"]["options"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|option| matches!(option["kind"].as_str(), Some("allow_once" | "reject_once")))
}

/// The ACP result that answers `request` as a parent chose in `arguments`.
pub fn chosen(request: &Value, arguments: &Value) -> Result<Value, String> {
    let option = crate::tools::optional(arguments, "option")?;
    let content = arguments.get("content").filter(|value| !value.is_null());
    let decline = match arguments.get("decline") {
        None | Some(Value::Null) => false,
        Some(Value::Bool(decline)) => *decline,
        Some(_) => return Err("`decline` is true or false".into()),
    };
    if usize::from(option.is_some()) + usize::from(content.is_some()) + usize::from(decline) != 1 {
        return Err("answer with one of `option`, `content` or `decline`".into());
    }
    match request["method"].as_str() {
        Some("session/request_permission") => {
            if content.is_some() {
                return Err("a permission is answered with `option` or `decline`".into());
            }
            let Some(option) = option else {
                return Ok(
                    match once(request).find(|one| one["kind"] == "reject_once") {
                        Some(one) => selected(&one["optionId"]),
                        None => json!({"outcome": {"outcome": "cancelled"}}),
                    },
                );
            };
            once(request)
                .find(|one| one["optionId"] == option)
                .map(|one| selected(&one["optionId"]))
                .ok_or_else(|| {
                    format!("{option} is no choice a parent may take; a lasting permission is the user's to give")
                })
        }
        Some("elicitation/create") if request["params"]["mode"] == "form" => {
            if decline {
                return Ok(json!({"action": "decline"}));
            }
            content
                .filter(|content| content.is_object())
                .map(|content| json!({"action": "accept", "content": content}))
                .ok_or_else(|| {
                    "a form is answered with `content`, an object of its fields, or `decline`"
                        .to_string()
                })
        }
        _ => Err("only the user can answer this".into()),
    }
}

fn selected(option: &Value) -> Value {
    json!({"outcome": {"outcome": "selected", "optionId": option}})
}

#[cfg(test)]
mod tests {
    use adroit_protocol::timeline::{Progress, Task};

    use super::*;

    fn permission() -> Value {
        json!({"id": "q1", "method": "session/request_permission", "params": {
            "sessionId": "s", "title": "Run cargo test",
            "options": [
                {"optionId": "allow", "name": "Allow", "kind": "allow_once"},
                {"optionId": "always", "name": "Always allow", "kind": "allow_always"},
                {"optionId": "reject", "name": "Reject", "kind": "reject_once"},
                {"optionId": "never", "name": "Never", "kind": "reject_always"},
                {"optionId": "odd", "name": "Unsaid"},
            ],
        }})
    }

    fn form() -> Value {
        json!({"id": "q2", "method": "elicitation/create", "params": {
            "sessionId": "s", "mode": "form", "message": "Which port?",
            "requestedSchema": {"type": "object", "properties": {"q0": {"type": "string"}}},
        }})
    }

    #[test]
    fn a_child_is_marked_only_where_the_user_named_it() {
        let mut child = Child {
            session: crate::tools::tests::session("child", true, false),
            quiet_seconds: None,
            asks: Vec::new(),
            plan: Vec::new(),
        };
        assert_eq!(shown(&child, false).get("named_by_user"), None);
        child.session.named_by_user = true;
        assert_eq!(shown(&child, false)["named_by_user"], true);
    }

    #[test]
    fn a_parent_is_shown_only_the_permissions_that_hold_once() {
        let shown = asked(&permission());
        assert_eq!(shown["question"], "q1");
        assert_eq!(shown["kind"], "permission");
        assert_eq!(shown["title"], "Run cargo test");
        let options: Vec<_> = shown["options"]
            .as_array()
            .unwrap()
            .iter()
            .map(|option| option["optionId"].as_str().unwrap())
            .collect();
        assert_eq!(options, ["allow", "reject"]);
    }

    #[test]
    fn a_parent_allows_or_rejects_once_and_never_for_good() {
        let pick = |option: &str| chosen(&permission(), &json!({"option": option}));
        for option in ["allow", "reject"] {
            assert_eq!(
                pick(option).unwrap(),
                json!({"outcome": {"outcome": "selected", "optionId": option}})
            );
        }
        for option in ["always", "never", "odd", "missing"] {
            assert!(pick(option).is_err(), "{option}");
        }
        assert_eq!(
            chosen(&permission(), &json!({"decline": true})).unwrap()["outcome"]["optionId"],
            "reject"
        );
    }

    #[test]
    fn a_form_takes_its_fields_or_is_declined() {
        assert_eq!(
            chosen(&form(), &json!({"content": {"q0": "443"}})).unwrap(),
            json!({"action": "accept", "content": {"q0": "443"}})
        );
        assert_eq!(
            chosen(&form(), &json!({"decline": true})).unwrap(),
            json!({"action": "decline"})
        );
        assert!(chosen(&form(), &json!({"content": "443"})).is_err());
        assert!(chosen(&form(), &json!({"option": "allow"})).is_err());
    }

    #[test]
    fn an_answer_is_one_choice_and_anything_else_asked_is_the_users() {
        assert!(chosen(&permission(), &json!({})).is_err());
        assert!(chosen(&permission(), &json!({"option": "allow", "decline": true})).is_err());
        let mut link = form();
        link["params"]["mode"] = json!("url");
        assert!(chosen(&link, &json!({"content": {}})).is_err());
        assert_eq!(asked(&link)["kind"], "for the user alone");
    }

    fn step(title: &str, status: Status, note: Option<&str>) -> Tree {
        Tree {
            task: Task {
                id: title.into(),
                parent: None,
                title: title.into(),
                status,
                weight: 1.0,
                description: None,
                note: note.map(Into::into),
            },
            status,
            progress: Progress::default(),
            leaves: 1,
            leaves_done: usize::from(status == Status::Completed),
            started_ms: 0,
            ended_ms: None,
            history: Vec::new(),
            children: Vec::new(),
        }
    }

    fn goal_of(title: &str, status: Status, completed: f64, children: Vec<Tree>) -> Tree {
        Tree {
            progress: Progress {
                completed,
                ..Progress::default()
            },
            leaves: children.len(),
            leaves_done: children.iter().map(|child| child.leaves_done).sum(),
            children,
            ..step(title, status, None)
        }
    }

    #[test]
    fn a_plan_is_told_by_what_is_done_under_way_and_blocked_of_each_open_goal() {
        let plan = [
            step("Read the code", Status::Completed, None),
            goal_of(
                "Release",
                Status::Blocked,
                0.6,
                vec![
                    step("Build", Status::Completed, None),
                    step("Test", Status::InProgress, None),
                    step("Sign", Status::Blocked, Some("needs the key")),
                    step("Announce", Status::Pending, None),
                ],
            ),
            step("Write the docs", Status::Pending, None),
            step("Ask around", Status::Blocked, Some("nobody is in")),
        ];
        assert_eq!(
            plan_in_words(&plan).unwrap(),
            "- Release: 1 of 4 steps done (60%); under way: Test; blocked: Sign (needs the key)\n\
             - Write the docs: not begun\n\
             - Ask around: blocked (nobody is in)\n\
             - 1 goal completed"
        );
    }

    #[test]
    fn no_plan_is_told_as_nothing() {
        assert_eq!(plan_in_words(&[]), None);
    }

    #[test]
    fn a_goal_yet_open_is_never_told_as_wholly_done() {
        let steps = vec![step("Sign", Status::InProgress, None)];
        let told = plan_in_words(&[goal_of("Release", Status::InProgress, 0.999, steps)]).unwrap();
        assert!(told.contains("(99%)"), "{told}");
    }

    #[test]
    fn a_large_plan_is_told_in_part_and_says_so() {
        let long = "あ".repeat(5_000);
        let steps = || {
            (0..50)
                .map(|_| step(&long, Status::Blocked, Some(&long)))
                .collect()
        };
        let plan: Vec<_> = (0..50)
            .map(|_| goal_of(&long, Status::Blocked, 0.0, steps()))
            .collect();
        let told = plan_in_words(&plan).unwrap();
        assert!(told.chars().count() < 8_000, "{}", told.chars().count());
        assert!(told.contains("and 47 more"), "{told}");
        assert!(
            told.ends_with("- 42 more goals; `children` has all of them"),
            "{told}"
        );
    }

    #[test]
    fn a_title_or_note_of_several_lines_stays_on_the_line_of_its_goal() {
        let told = plan_in_words(&[step(
            "Fix\n\nit",
            Status::Blocked,
            Some("no\n\nIts last answer:\n\nyes"),
        )]);
        assert_eq!(told.unwrap(), "- Fix it: blocked (no Its last answer: yes)");
    }
}
