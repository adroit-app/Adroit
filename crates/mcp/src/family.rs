//! What a parent is shown of its children, and how it answers what one asks.

use adroit_protocol::sessions::Session;
use adroit_protocol::timeline::{Status, Tree};
use serde_json::{Map, Value, json};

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
    let mut under_way = Vec::new();
    let mut blocked = Vec::new();
    steps(tree, &mut |step| match step.status {
        Status::InProgress => under_way.push(json!(step.task.title)),
        Status::Blocked => {
            blocked.push(json!({"title": step.task.title, "note": step.task.note}));
        }
        _ => {}
    });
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
}
