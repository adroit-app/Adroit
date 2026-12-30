//! The terminal tools share the machine's terminal host, without a window gesture.
use adroit_protocol::terminals::Terminal;
use serde_json::{Value, json};
use std::future::Future;

pub trait TerminalTools {
    fn terminals(&self) -> impl Future<Output = Result<Vec<Terminal>, String>>;
    fn start_terminal(
        &self,
        name: &str,
        cwd: Option<&str>,
        command: Vec<String>,
        cols: u16,
        rows: u16,
    ) -> impl Future<Output = Result<Terminal, String>>;
    fn terminal_input(
        &self,
        id: &str,
        text: &str,
        keys: &[String],
        wait_ms: Option<u64>,
    ) -> impl Future<Output = Result<Value, String>>;
    fn terminal_screen(
        &self,
        id: &str,
        last: u32,
        history: bool,
    ) -> impl Future<Output = Result<Value, String>>;
    fn stop_terminal(&self, id: &str) -> impl Future<Output = Result<(), String>>;
    /// Tells the calling session once when the terminal ends, or first shows a
    /// line that `pattern` matches.
    fn watch_terminal(
        &self,
        id: &str,
        pattern: Option<&str>,
    ) -> impl Future<Output = Result<(), String>>;
    fn unwatch_terminal(&self, id: &str) -> impl Future<Output = Result<(), String>>;
}

/// The longest pattern a terminal is watched for, in characters.
const PATTERN: usize = 256;

pub(crate) fn tools() -> Vec<Value> {
    let id = json!({"type":"string","description":"The full terminal id from terminals or start_terminal."});
    vec![
        json!({"name":"terminals","description":"List the machine's terminals, what each was opened for (name), their current folders, titles, the program in front, sizes and whether their programs run.","inputSchema":{"type":"object","properties":{}}}),
        json!({"name":"start_terminal","description":"Start a terminal, listed in Adroit, in the calling session's folder unless cwd is supplied. Name it for what it is for, so the user can tell it from the others. Command is an argv array, not shell syntax; empty starts the user's shell.","inputSchema":{"type":"object","properties":{"name":{"type":"string","minLength":1,"description":"Why this terminal is opened, in a few words in the user's language, such as `Watch the tests` or `Dev server for the login page`; not the program's name."},"cwd":{"type":"string"},"command":{"type":"array","items":{"type":"string"}},"cols":{"type":"integer","minimum":1,"maximum":65535,"default":80},"rows":{"type":"integer","minimum":1,"maximum":65535,"default":24}},"required":["name"]}}),
        json!({"name":"terminal_input","description":"Paste text, then send native key chords such as enter or ctrl+c. No Enter is implicit. With wait_ms, watch command completion before writing; completion requires OSC 133 shell marks. A timeout never means input was not sent. Input is an agent action, never the user's words or approval; never repeat an unconfirmed write automatically.","inputSchema":{"type":"object","properties":{"id":id,"text":{"type":"string"},"keys":{"type":"array","items":{"type":"string"}},"wait_ms":{"type":"integer","minimum":1,"maximum":5000}},"required":["id"]}}),
        json!({"name":"terminal_screen","description":"Read plain text rows from the live screen. history includes retained scrollback. last bounds the tail; no window is attached or scrolled.","inputSchema":{"type":"object","properties":{"id":id,"last":{"type":"integer","minimum":1,"maximum":2000,"default":100},"history":{"type":"boolean","default":false}},"required":["id"]}}),
        json!({"name":"watch_terminal","description":"Be told in this conversation when a terminal ends or, with a pattern, when its screen shows a line the pattern matches: end your turn instead of polling terminal_screen or sleeping. It returns at once; you are told once, between turns, and woken if this session sleeps, and the watch is then over. The pattern is matched against each row of the visible screen, looked at about once a second, so lines that scroll past between two looks are missed. A line already on the screen counts, the echoed command that would print it included. Watching a terminal again replaces this session's watch on it; cancel removes it.","inputSchema":{"type":"object","properties":{"id":id,"pattern":{"type":"string","minLength":1,"maxLength":PATTERN,"description":"A regular expression in Rust's syntax, without look-around or backreferences. Omit it to be told only of the end."},"cancel":{"type":"boolean","default":false}},"required":["id"]}}),
        json!({"name":"stop_terminal","description":"End a terminal and its program.","inputSchema":{"type":"object","properties":{"id":id},"required":["id"]}}),
    ]
}

fn strings(arguments: &Value, key: &str) -> Result<Vec<String>, String> {
    match arguments.get(key) {
        None => Ok(Vec::new()),
        Some(Value::Array(items)) => items
            .iter()
            .map(|item| {
                item.as_str()
                    .map(str::to_string)
                    .ok_or_else(|| format!("`{key}` is an array of strings"))
            })
            .collect(),
        Some(_) => Err(format!("`{key}` is an array of strings")),
    }
}

fn flag(arguments: &Value, key: &str) -> Result<bool, String> {
    match arguments.get(key) {
        None => Ok(false),
        Some(Value::Bool(value)) => Ok(*value),
        Some(_) => Err(format!("`{key}` is a boolean")),
    }
}

fn amount(arguments: &Value, key: &str, default: u64, max: u64) -> Result<u64, String> {
    match arguments.get(key) {
        None => Ok(default),
        Some(value) => value
            .as_u64()
            .filter(|value| *value > 0 && *value <= max)
            .ok_or_else(|| format!("`{key}` is an integer between 1 and {max}")),
    }
}

pub(crate) async fn call(
    adroit: &impl TerminalTools,
    name: &str,
    arguments: &Value,
) -> Result<String, String> {
    use crate::tools::{optional, text};
    let reply = match name {
        "terminals" => json!(adroit.terminals().await?),
        "start_terminal" => {
            let name = text(arguments, "name")?.trim();
            if name.is_empty() {
                return Err("`name` says what the terminal is for".into());
            }
            let command = strings(arguments, "command")?;
            if command.first().is_some_and(|program| program.is_empty()) {
                return Err("the terminal command needs a program".into());
            }
            json!(
                adroit
                    .start_terminal(
                        name,
                        optional(arguments, "cwd")?,
                        command,
                        amount(arguments, "cols", 80, u16::MAX.into())? as u16,
                        amount(arguments, "rows", 24, u16::MAX.into())? as u16
                    )
                    .await?
            )
        }
        "terminal_input" => {
            let id = text(arguments, "id")?;
            let body = optional(arguments, "text")?.unwrap_or("");
            let keys = strings(arguments, "keys")?;
            let wait = arguments
                .get("wait_ms")
                .map(|_| amount(arguments, "wait_ms", 1000, 5000))
                .transpose()?;
            if body.is_empty() && keys.is_empty() && wait.is_none() {
                return Err("terminal input needs text, keys or wait_ms".into());
            }
            adroit.terminal_input(id, body, &keys, wait).await?
        }
        "terminal_screen" => {
            let history = flag(arguments, "history")?;
            adroit
                .terminal_screen(
                    text(arguments, "id")?,
                    amount(arguments, "last", 100, 2000)? as u32,
                    history,
                )
                .await?
        }
        "watch_terminal" => {
            let id = text(arguments, "id")?;
            let pattern = optional(arguments, "pattern")?;
            if flag(arguments, "cancel")? {
                if pattern.is_some() {
                    return Err("a watch that is cancelled takes no `pattern`".into());
                }
                adroit.unwatch_terminal(id).await?;
                json!({"id":id,"watching":false})
            } else {
                if pattern.is_some_and(|it| it.is_empty() || it.chars().count() > PATTERN) {
                    return Err(format!("`pattern` holds 1 to {PATTERN} characters"));
                }
                adroit.watch_terminal(id, pattern).await?;
                json!({"id":id,"watching":true,"pattern":pattern})
            }
        }
        "stop_terminal" => {
            let id = text(arguments, "id")?;
            adroit.stop_terminal(id).await?;
            json!({"id":id,"stopped":true})
        }
        _ => return Err("there is no such terminal tool".into()),
    };
    Ok(reply.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tools::tests::Fake;

    impl TerminalTools for Fake {
        async fn terminals(&self) -> Result<Vec<Terminal>, String> {
            self.asked.borrow_mut().push("terminals".into());
            Ok(vec![])
        }
        async fn start_terminal(
            &self,
            name: &str,
            cwd: Option<&str>,
            command: Vec<String>,
            cols: u16,
            rows: u16,
        ) -> Result<Terminal, String> {
            self.asked.borrow_mut().push(format!(
                "start_terminal {name:?} {cwd:?} {command:?} {cols} {rows}"
            ));
            Ok(Terminal {
                scratch: None,
                id: "terminal-one".into(),
                cwd: Some(cwd.unwrap_or("/src/me").into()),
                workspace: None,
                worktree: None,
                session: None,
                name: Some(name.into()),
                editing: None,
                title: None,
                program: None,
                running: true,
                cols,
                rows,
            })
        }
        async fn terminal_input(
            &self,
            id: &str,
            text: &str,
            keys: &[String],
            wait_ms: Option<u64>,
        ) -> Result<Value, String> {
            self.asked
                .borrow_mut()
                .push(format!("terminal_input {id} {text} {keys:?} {wait_ms:?}"));
            Ok(json!({"status":"sent"}))
        }
        async fn terminal_screen(
            &self,
            id: &str,
            last: u32,
            history: bool,
        ) -> Result<Value, String> {
            self.asked
                .borrow_mut()
                .push(format!("terminal_screen {id} {last} {history}"));
            Ok(json!({"rows":[]}))
        }
        async fn stop_terminal(&self, id: &str) -> Result<(), String> {
            self.asked.borrow_mut().push(format!("stop_terminal {id}"));
            Ok(())
        }
        async fn watch_terminal(&self, id: &str, pattern: Option<&str>) -> Result<(), String> {
            self.asked
                .borrow_mut()
                .push(format!("watch_terminal {id} {pattern:?}"));
            Ok(())
        }
        async fn unwatch_terminal(&self, id: &str) -> Result<(), String> {
            self.asked
                .borrow_mut()
                .push(format!("unwatch_terminal {id}"));
            Ok(())
        }
    }

    #[tokio::test]
    async fn a_terminal_is_started_under_the_name_of_what_it_is_for() {
        let fake = Fake::default();
        call(
            &fake,
            "start_terminal",
            &json!({"name":" Watch the tests ", "command":["cargo","watch"]}),
        )
        .await
        .unwrap();
        assert_eq!(
            *fake.asked.borrow(),
            [r#"start_terminal "Watch the tests" None ["cargo", "watch"] 80 24"#]
        );
    }

    #[tokio::test]
    async fn a_terminal_is_watched_for_its_end_or_for_a_line_too_until_the_watch_is_cancelled() {
        for (args, asked, reply) in [
            (
                json!({"id":"one"}),
                "watch_terminal one None",
                json!({"id":"one","watching":true,"pattern":null}),
            ),
            (
                json!({"id":"one","pattern":"^READY","cancel":false}),
                r#"watch_terminal one Some("^READY")"#,
                json!({"id":"one","watching":true,"pattern":"^READY"}),
            ),
            (
                json!({"id":"one","cancel":true}),
                "unwatch_terminal one",
                json!({"id":"one","watching":false}),
            ),
        ] {
            let fake = Fake::default();
            let answer = call(&fake, "watch_terminal", &args).await.unwrap();
            assert_eq!(serde_json::from_str::<Value>(&answer).unwrap(), reply);
            assert_eq!(*fake.asked.borrow(), [asked]);
        }
    }

    #[tokio::test]
    async fn a_pattern_may_hold_256_characters_of_any_script() {
        let fake = Fake::default();
        let longest = "あ".repeat(256);
        call(
            &fake,
            "watch_terminal",
            &json!({"id":"one","pattern":longest}),
        )
        .await
        .unwrap();
    }

    #[tokio::test]
    async fn malformed_bounds_or_arguments_reach_no_terminal_operation() {
        for (name, args) in [
            ("start_terminal", json!({"command":["sh"]})),
            ("start_terminal", json!({"name":" \t "})),
            ("start_terminal", json!({"name":"Watch", "cols":0})),
            (
                "start_terminal",
                json!({"name":"Watch", "command":["sh",7]}),
            ),
            ("terminal_input", json!({"id":"one","wait_ms":5001})),
            ("terminal_input", json!({"id":"one","keys":"enter"})),
            ("terminal_input", json!({"id":"one"})),
            ("terminal_screen", json!({"id":"one","last":0})),
            ("terminal_screen", json!({"id":"one","history":"yes"})),
            ("watch_terminal", json!({"pattern":"READY"})),
            ("watch_terminal", json!({"id":"one","pattern":""})),
            ("watch_terminal", json!({"id":"one","pattern":7})),
            (
                "watch_terminal",
                json!({"id":"one","pattern":"x".repeat(257)}),
            ),
            ("watch_terminal", json!({"id":"one","cancel":"yes"})),
            (
                "watch_terminal",
                json!({"id":"one","pattern":"READY","cancel":true}),
            ),
        ] {
            let fake = Fake::default();
            assert!(call(&fake, name, &args).await.is_err(), "{name}: {args}");
            assert!(fake.asked.borrow().is_empty());
        }
    }
}
