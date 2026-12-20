//! What a session's agent asks the user, read from its log, and the answer
//! the command line gives to it.

use serde_json::{Value, json};

const PERMISSION: &str = "session/request_permission";
const ELICITATION: &str = "elicitation/create";

/// What the command line answers with.
#[derive(Debug, PartialEq)]
pub(crate) enum Given {
    Allow,
    Deny,
    /// One of a permission's options, by its id.
    Option(String),
    /// Answers in words: `field=text` for a form's fields, a bare text for
    /// a form of one field, or the name of one option.
    Replies(Vec<String>),
}

/// The requests of the agent in `entries` that no one has answered and the
/// agent has not taken back, oldest first.
pub(crate) fn open(entries: &[Value]) -> Vec<&Value> {
    let mut asked: Vec<&Value> = Vec::new();
    for entry in entries {
        match entry["method"].as_str() {
            Some(PERMISSION | ELICITATION) if entry.get("id").is_some() => asked.push(entry),
            Some(_) => {
                if let Some(withdrawn) = withdrawn(entry) {
                    asked.retain(|one| one["id"] != *withdrawn);
                }
            }
            None => {
                if let Some(id) = entry.get("id") {
                    asked.retain(|one| one["id"] != *id);
                }
            }
        }
    }
    asked
}

/// The request a `$/cancel_request` takes back, said directly or through a
/// proxy.
fn withdrawn(entry: &Value) -> Option<&Value> {
    match entry["method"].as_str()? {
        "$/cancel_request" => entry["params"].get("requestId"),
        "proxy/successor" if entry["params"]["method"] == "$/cancel_request" => {
            entry["params"]["params"].get("requestId")
        }
        _ => None,
    }
}

/// A question as `show` prints it.
pub(crate) fn described(question: &Value) -> Value {
    let params = &question["params"];
    if question["method"] == PERMISSION {
        let options: Vec<Value> = params["options"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|one| json!({"id": one["optionId"], "name": one["name"], "kind": one["kind"]}))
            .collect();
        json!({
            "id": question["id"],
            "kind": "permission",
            "tool": params["toolCall"]["title"],
            "input": params["toolCall"]["rawInput"],
            "options": options,
        })
    } else {
        json!({
            "id": question["id"],
            "kind": "question",
            "message": params["message"],
            "fields": fields(question)
                .iter()
                .map(|(name, schema)| {
                    let mut field = json!({"name": name});
                    if let Some(schema) = schema.as_object() {
                        field.as_object_mut().expect("an object").extend(schema.clone());
                    }
                    field
                })
                .collect::<Vec<_>>(),
        })
    }
}

fn fields(question: &Value) -> Vec<(&String, &Value)> {
    question["params"]["requestedSchema"]["properties"]
        .as_object()
        .map(|properties| properties.iter().collect())
        .unwrap_or_default()
}

/// The `result` that answers `question` with `given`.
pub(crate) fn answer(question: &Value, given: &Given) -> Result<Value, String> {
    if question["method"] == PERMISSION {
        let options = question["params"]["options"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_default();
        let by_kind = |kinds: &[&str]| {
            kinds.iter().find_map(|kind| {
                options
                    .iter()
                    .find(|one| one["kind"] == *kind)
                    .map(|one| one["optionId"].clone())
            })
        };
        let chosen = match given {
            Given::Allow => by_kind(&["allow_once", "allow_always"])
                .ok_or("it offers nothing to allow; choose one of its options")?,
            Given::Deny => match by_kind(&["reject_once", "reject_always"]) {
                Some(option) => option,
                None => return Ok(json!({"outcome": {"outcome": "cancelled"}})),
            },
            Given::Option(id) => options
                .iter()
                .map(|one| &one["optionId"])
                .find(|one| one.as_str() == Some(id))
                .cloned()
                .ok_or_else(|| format!("it offers no option {id}"))?,
            Given::Replies(replies) => match replies.as_slice() {
                [reply] => options
                    .iter()
                    .find(|one| one["name"].as_str() == Some(reply))
                    .map(|one| one["optionId"].clone())
                    .ok_or_else(|| format!("it offers no option named {reply}"))?,
                _ => return Err("it takes one option; reply with its name".into()),
            },
        };
        return Ok(json!({"outcome": {"outcome": "selected", "optionId": chosen}}));
    }
    match given {
        Given::Deny => Ok(json!({"action": "decline"})),
        Given::Replies(replies) => {
            let fields = fields(question);
            let mut content = serde_json::Map::new();
            for reply in replies {
                let (name, text) = match (reply.split_once('='), fields.as_slice()) {
                    (Some((name, text)), _) if fields.iter().any(|(one, _)| *one == name) => {
                        (name.to_string(), text)
                    }
                    (_, [(only, _)]) => ((*only).clone(), reply.as_str()),
                    _ => {
                        return Err(format!(
                            "{reply} names none of what it asks; reply with field=text"
                        ));
                    }
                };
                let schema = fields
                    .iter()
                    .find(|(one, _)| **one == name)
                    .map(|(_, schema)| *schema)
                    .expect("a field it asks");
                let many = schema["type"] == "array";
                let text = typed(if many { &schema["items"] } else { schema }, &name, text)?;
                match content.get_mut(&name) {
                    Some(Value::Array(all)) if many => all.push(text),
                    Some(_) => return Err(format!("{name} takes one reply")),
                    None if many => {
                        content.insert(name, json!([text]));
                    }
                    None => {
                        content.insert(name, text);
                    }
                }
            }
            let required = &question["params"]["requestedSchema"]["required"];
            if let Some(missing) = required
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(Value::as_str)
                .find(|name| !content.contains_key(*name))
            {
                return Err(format!("{missing} needs a reply too"));
            }
            Ok(json!({"action": "accept", "content": content}))
        }
        Given::Allow | Given::Option(_) => Err("it asks for words; give them with --reply".into()),
    }
}

/// `text` as the value `schema` asks for: one of its choices, by its value
/// or its title, where it offers choices.
fn typed(schema: &Value, name: &str, text: &str) -> Result<Value, String> {
    let choices: Vec<(Value, Option<&str>)> =
        match (&schema["enum"], &schema["oneOf"], &schema["anyOf"]) {
            (Value::Array(all), _, _) => all.iter().map(|one| (one.clone(), None)).collect(),
            (_, Value::Array(all), _) | (_, _, Value::Array(all)) => all
                .iter()
                .filter_map(|one| Some((one.get("const")?.clone(), one["title"].as_str())))
                .collect(),
            _ => Vec::new(),
        };
    if !choices.is_empty() {
        return choices
            .iter()
            .find(|(value, title)| {
                value.as_str() == Some(text)
                    || value
                        .as_number()
                        .is_some_and(|number| number.to_string() == text)
                    || *title == Some(text)
            })
            .map(|(value, _)| value.clone())
            .ok_or_else(|| format!("{name} offers no choice {text}"));
    }
    let wrong = || format!("{name} takes {}, not {text}", schema["type"]);
    match schema["type"].as_str() {
        Some("integer") => text.parse::<i64>().map(Value::from).map_err(|_| wrong()),
        Some("number") => text
            .parse::<f64>()
            .ok()
            .and_then(serde_json::Number::from_f64)
            .map(Value::Number)
            .ok_or_else(wrong),
        Some("boolean") => text.parse::<bool>().map(Value::from).map_err(|_| wrong()),
        _ => Ok(json!(text)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn permission(id: &str) -> Value {
        json!({"jsonrpc": "2.0", "id": id, "method": PERMISSION, "params": {
            "toolCall": {"title": "Bash", "rawInput": {"command": "cargo publish"}},
            "options": [
                {"optionId": "yes", "name": "Allow", "kind": "allow_once"},
                {"optionId": "always", "name": "Always", "kind": "allow_always"},
                {"optionId": "no", "name": "Reject", "kind": "reject_once"},
            ],
        }})
    }

    fn form() -> Value {
        json!({"jsonrpc": "2.0", "id": "q", "method": ELICITATION, "params": {
            "mode": "form",
            "message": "Which?",
            "requestedSchema": {"type": "object", "properties": {
                "color": {"type": "string", "title": "Color"},
                "sizes": {"type": "array", "title": "Sizes"},
                "port": {"type": "integer"},
                "sure": {"type": "boolean"},
                "pick": {"type": "string", "oneOf": [
                    {"const": "a", "title": "Apples"},
                    {"const": "b", "title": "Bananas"},
                ]},
            }, "required": ["color"]},
        }})
    }

    #[test]
    fn a_question_stays_open_until_answered_or_taken_back() {
        let entries = [
            permission("a"),
            permission("b"),
            permission("c"),
            json!({"jsonrpc": "2.0", "id": "a", "result": {}}),
            json!({"jsonrpc": "2.0", "method": "$/cancel_request", "params": {"requestId": "b"}}),
        ];
        let open: Vec<&Value> = open(&entries);
        assert_eq!(open.len(), 1);
        assert_eq!(open[0]["id"], "c");
    }

    #[test]
    fn a_permission_is_allowed_or_denied_by_the_kind_of_its_options() {
        let asked = permission("a");
        let chosen = |given| answer(&asked, &given).unwrap()["outcome"]["optionId"].clone();
        assert_eq!(chosen(Given::Allow), "yes");
        assert_eq!(chosen(Given::Deny), "no");
        assert_eq!(chosen(Given::Option("always".into())), "always");
        assert_eq!(chosen(Given::Replies(vec!["Always".into()])), "always");
        assert!(answer(&asked, &Given::Option("never".into())).is_err());
    }

    #[test]
    fn a_form_is_answered_field_by_field() {
        let asked = form();
        let replies =
            |all: &[&str]| Given::Replies(all.iter().map(|one| one.to_string()).collect());
        assert_eq!(
            answer(&asked, &replies(&["sizes=L", "color=red", "sizes=XL"])).unwrap(),
            json!({"action": "accept", "content": {"color": "red", "sizes": ["L", "XL"]}})
        );
        assert_eq!(
            answer(&asked, &replies(&["color=red", "port=8080", "sure=true"])).unwrap()["content"],
            json!({"color": "red", "port": 8080, "sure": true})
        );
        assert!(answer(&asked, &replies(&["color=red", "port=eighty"])).is_err());
        assert_eq!(
            answer(&asked, &replies(&["color=red", "pick=Bananas"])).unwrap()["content"]["pick"],
            "b"
        );
        assert!(answer(&asked, &replies(&["color=red", "pick=cherries"])).is_err());
        assert!(answer(&asked, &replies(&["sizes=L"])).is_err());
        assert!(answer(&asked, &replies(&["red"])).is_err());
        let mut single = form();
        single["params"]["requestedSchema"]["properties"]
            .as_object_mut()
            .unwrap()
            .retain(|name, _| name == "color");
        assert_eq!(
            answer(&single, &replies(&["red=ish"])).unwrap()["content"],
            json!({"color": "red=ish"})
        );
        assert_eq!(
            answer(&asked, &Given::Deny).unwrap(),
            json!({"action": "decline"})
        );
        assert!(answer(&asked, &Given::Replies(Vec::new())).is_err());
        assert!(answer(&asked, &Given::Allow).is_err());
    }

    #[test]
    fn a_question_is_described_with_what_it_offers() {
        let shown = described(&permission("a"));
        assert_eq!(shown["kind"], "permission");
        assert_eq!(shown["tool"], "Bash");
        assert_eq!(shown["options"][1]["id"], "always");
        let shown = described(&form());
        assert_eq!(shown["kind"], "question");
        assert_eq!(shown["fields"][0]["name"], "color");
        assert_eq!(shown["fields"][0]["title"], "Color");
    }
}
