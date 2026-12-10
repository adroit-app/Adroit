//! What a program of this machine's user does with a terminal from the
//! command line: type and press keys into it, read its screen, and wait for
//! a line of its output. It reaches the machine's terminal host itself.

use std::collections::HashMap;
use std::path::Path;
use std::time::Duration;

use adroit_term::Host;
use serde_json::json;

/// One thing `terminal input` sends, in the order it was given.
#[derive(Debug, PartialEq, Eq)]
pub enum Part {
    /// Typed as it is: a newline is Enter.
    Text(String),
    /// Pasted, bracketed when the program asks for it.
    Paste(String),
    /// A key, as the keys file writes it.
    Key(String),
}

/// The parts `args`, the arguments after `terminal input`, give, in order.
pub fn parts(args: &[String]) -> Vec<Part> {
    let mut parts = Vec::new();
    let mut at = 0;
    while at < args.len() {
        let arg = &args[at];
        let (flag, inline) = match arg.split_once('=') {
            Some((flag, value)) if flag.starts_with("--") => (flag, Some(value.to_string())),
            _ => (arg.as_str(), None),
        };
        at += 1;
        match flag {
            "--text" | "--paste" => {
                let value = inline.or_else(|| {
                    let value = args.get(at).cloned();
                    at += 1;
                    value
                });
                if let Some(value) = value {
                    parts.push(if flag == "--text" {
                        Part::Text(value)
                    } else {
                        Part::Paste(value)
                    });
                }
            }
            "--keys" => {
                parts.extend(inline.map(Part::Key));
                while let Some(key) = args.get(at).filter(|key| !key.starts_with("--")) {
                    parts.push(Part::Key(key.clone()));
                    at += 1;
                }
            }
            _ => {}
        }
    }
    parts
}

/// A key as the keys file writes it, as the terminal host names it: one
/// held with Command never reaches a program.
fn chord(key: &str) -> Result<String, String> {
    // `+` alone, or held, is the key itself rather than a separator.
    let (held, pressed) = match key.strip_suffix("++") {
        Some(held) => (held, "+"),
        None if key == "+" => ("", "+"),
        None => key.rsplit_once('+').unwrap_or(("", key)),
    };
    let mut parts = Vec::new();
    for modifier in held.split('+').filter(|one| !one.is_empty()) {
        let modifier = match modifier.to_ascii_lowercase().as_str() {
            // Off macOS the keys file's Mod is Ctrl with Shift.
            "mod" if !cfg!(target_os = "macos") => "ctrl+shift",
            "ctrl" => "ctrl",
            "shift" => "shift",
            "alt" => "alt",
            "mod" | "cmd" | "command" | "super" | "meta" => {
                return Err(format!("{key} never reaches a program in a terminal"));
            }
            _ => return Err(format!("{key} is held with a key that is not a modifier")),
        };
        parts.push(modifier.to_string());
    }
    let pressed = match pressed {
        "ArrowUp" => "up",
        "ArrowDown" => "down",
        "ArrowLeft" => "left",
        "ArrowRight" => "right",
        "PageUp" => "page_up",
        "PageDown" => "page_down",
        other => other,
    };
    parts.push(pressed.to_string());
    Ok(parts.join("+"))
}

/// One send to the terminal host: a text, typed or pasted, then keys.
#[derive(Debug, PartialEq, Eq)]
struct Send {
    text: String,
    typed: bool,
    keys: Vec<String>,
}

impl Send {
    fn typed(text: &str, keys: Vec<String>) -> Self {
        Self {
            text: text.to_string(),
            typed: true,
            keys,
        }
    }
}

/// What the terminal host is sent for `parts`.
fn sends(parts: &[Part]) -> Result<Vec<Send>, String> {
    let mut sends: Vec<Send> = Vec::new();
    for part in parts {
        match part {
            Part::Paste(text) => sends.push(Send {
                text: text.clone(),
                typed: false,
                keys: Vec::new(),
            }),
            Part::Text(text) => {
                let mut lines = text.split('\n').peekable();
                while let Some(line) = lines.next() {
                    let enter = if lines.peek().is_some() {
                        vec!["enter".to_string()]
                    } else {
                        Vec::new()
                    };
                    if !line.is_empty() || !enter.is_empty() {
                        sends.push(Send::typed(line, enter));
                    }
                }
            }
            Part::Key(key) => {
                let key = chord(key)?;
                match sends.last_mut() {
                    Some(send) => send.keys.push(key),
                    None => sends.push(Send::typed("", vec![key])),
                }
            }
        }
    }
    Ok(sends)
}

/// The lines of a screen, without the empty ones that end it.
fn trimmed(mut lines: Vec<String>) -> Vec<String> {
    while lines.last().is_some_and(|line| line.trim().is_empty()) {
        lines.pop();
    }
    lines
}

/// What `terminal wait` looks for.
pub enum Wanted {
    Text(String),
    Regex(regex::Regex),
}

impl Wanted {
    fn matches(&self, line: &str) -> bool {
        match self {
            Self::Text(text) => line.contains(text.as_str()),
            Self::Regex(regex) => regex.is_match(line),
        }
    }
}

/// The first line of `lines` that is wanted and, when `before` is given, was
/// not there before: a line counts as new while there are more of it than
/// there were.
fn found<'a>(
    lines: &'a [String],
    wanted: &Wanted,
    before: Option<&HashMap<&str, usize>>,
) -> Option<&'a str> {
    let mut seen: HashMap<&str, usize> = HashMap::new();
    lines.iter().find_map(|line| {
        let count = seen.entry(line.as_str()).or_default();
        *count += 1;
        let old = before.and_then(|before| before.get(line.as_str())).copied();
        let new = before.is_none() || *count > old.unwrap_or(0);
        (new && wanted.matches(line)).then_some(line.as_str())
    })
}

fn host(state: &Path) -> Host {
    Host::new(adroit_server::serve::terminals_in(state).join("host.sock"))
}

fn id(terminal: &str) -> Result<u128, String> {
    adroit_term::id_of(terminal).ok_or_else(|| format!("{terminal} is not a terminal's id"))
}

async fn rows(host: &Host, terminal: u128, history: bool) -> Result<Vec<(String, bool)>, String> {
    let capture = host
        .capture(terminal, u32::MAX, history)
        .await
        .map_err(|e| e.to_string())?;
    Ok(capture
        .rows
        .into_iter()
        .map(|row| (row.text, row.soft_wrap_continued))
        .collect())
}

/// The lines of output `rows` of a terminal `cols` wide hold: a row
/// continued from a soft wrap is part of the line before it, which filled
/// its row, blanks the rows leave out included.
fn joined(rows: Vec<(String, bool)>, cols: u16) -> Vec<String> {
    let mut lines: Vec<String> = Vec::new();
    let mut last_row = 0;
    for (text, continued) in rows {
        match lines.last_mut() {
            Some(line) if continued => {
                let blanks = usize::from(cols).saturating_sub(last_row);
                line.extend(std::iter::repeat_n(' ', blanks));
                line.push_str(&text);
            }
            _ => lines.push(text.clone()),
        }
        last_row = unicode_width::UnicodeWidthStr::width(text.as_str());
    }
    lines
}

/// The terminal's output, every line it keeps, each whole across wraps.
async fn output(host: &Host, terminal: u128) -> Result<Vec<String>, String> {
    let cols = host
        .terminals()
        .await
        .map_err(|e| e.to_string())?
        .iter()
        .find(|one| one.id == terminal)
        .map_or(0, |one| one.cols);
    Ok(joined(rows(host, terminal, true).await?, cols))
}

/// The rows its screen shows.
async fn screen_rows(host: &Host, terminal: u128) -> Result<Vec<String>, String> {
    let rows = rows(host, terminal, false).await?;
    Ok(rows.into_iter().map(|(text, _)| text).collect())
}

/// Whether the terminal's program still runs.
async fn running(host: &Host, terminal: u128) -> Result<bool, String> {
    let listed = host.terminals().await.map_err(|e| e.to_string())?;
    Ok(listed.iter().any(|one| one.id == terminal && !one.exited))
}

pub async fn input(
    state: &Path,
    terminal: &str,
    parts: &[Part],
    as_json: bool,
) -> Result<(), String> {
    let sends = sends(parts)?;
    if sends.is_empty() {
        return Err("there is nothing to send: give --text, --paste or --keys".into());
    }
    let host = host(state);
    let id = id(terminal)?;
    if !running(&host, id).await? {
        return Err(format!("no terminal {terminal} runs"));
    }
    for send in &sends {
        if send.typed {
            host.typed(id, &send.text, &send.keys).await
        } else {
            host.input(id, &send.text, &send.keys, None)
                .await
                .map(|_| ())
        }
        .map_err(|e| e.to_string())?;
    }
    if as_json {
        println!("{}", json!({"resource_id": terminal, "sent": true}));
    } else {
        println!("{terminal}");
    }
    Ok(())
}

pub async fn screen(state: &Path, terminal: &str, as_json: bool) -> Result<(), String> {
    let host = host(state);
    let lines = trimmed(screen_rows(&host, id(terminal)?).await?);
    if as_json {
        println!("{}", json!({"resource_id": terminal, "lines": lines}));
    } else {
        for line in &lines {
            println!("{line}");
        }
    }
    Ok(())
}

fn print_found(terminal: &str, line: &str, as_json: bool) {
    if as_json {
        println!("{}", json!({"resource_id": terminal, "line": line}));
    } else {
        println!("{line}");
    }
}

pub async fn wait(
    state: &Path,
    terminal: &str,
    wanted: &Wanted,
    new: bool,
    timeout: Duration,
    as_json: bool,
) -> Result<(), String> {
    let host = host(state);
    let id = id(terminal)?;
    let at_first = output(&host, id).await?;
    let mut before: HashMap<&str, usize> = HashMap::new();
    for line in &at_first {
        *before.entry(line.as_str()).or_default() += 1;
    }
    let before = new.then_some(&before);
    let deadline = tokio::time::Instant::now() + timeout;
    let mut shown = at_first.clone();
    loop {
        if let Some(line) = found(&shown, wanted, before) {
            print_found(terminal, line, as_json);
            return Ok(());
        }
        if !running(&host, id).await? {
            // What it wrote as it ended came after the lines last read.
            let last = output(&host, id).await.unwrap_or_default();
            if let Some(line) = found(&last, wanted, before) {
                print_found(terminal, line, as_json);
                return Ok(());
            }
            return Err(format!("terminal {terminal} ended with no such line"));
        }
        if tokio::time::Instant::now() >= deadline {
            let screen = trimmed(screen_rows(&host, id).await?);
            let ends = screen.last().map(String::as_str).unwrap_or("");
            return Err(format!(
                "no such line came in time; the screen ends with: {ends}"
            ));
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
        shown = output(&host, id).await?;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(args: &[&str]) -> Vec<String> {
        args.iter().map(|one| one.to_string()).collect()
    }

    #[test]
    fn what_is_sent_keeps_the_order_it_was_given_in() {
        assert_eq!(
            parts(&args(&[
                "abc",
                "--keys",
                "Escape",
                "--text",
                "ls\n",
                "--paste=a b",
                "--keys",
                "Ctrl+g",
                "Tab",
                "--json",
            ])),
            vec![
                Part::Key("Escape".into()),
                Part::Text("ls\n".into()),
                Part::Paste("a b".into()),
                Part::Key("Ctrl+g".into()),
                Part::Key("Tab".into()),
            ]
        );
    }

    #[test]
    fn a_newline_typed_is_enter_and_keys_follow_what_came_before() {
        assert_eq!(
            sends(&[
                Part::Text("ls\npwd".into()),
                Part::Key("Shift+Tab".into()),
                Part::Paste("x".into()),
            ])
            .unwrap(),
            vec![
                Send::typed("ls", vec!["enter".to_string()]),
                Send::typed("pwd", vec!["shift+Tab".to_string()]),
                Send {
                    text: "x".into(),
                    typed: false,
                    keys: vec![]
                },
            ]
        );
        assert_eq!(
            sends(&[Part::Key("Enter".into())]).unwrap(),
            vec![Send::typed("", vec!["Enter".to_string()])]
        );
    }

    #[test]
    fn a_key_is_named_as_the_keys_file_names_it_and_keeps_its_case() {
        assert_eq!(chord("G").unwrap(), "G");
        assert_eq!(chord("Ctrl+g").unwrap(), "ctrl+g");
        assert_eq!(chord("Shift+Tab").unwrap(), "shift+Tab");
        assert_eq!(chord("ArrowUp").unwrap(), "up");
        assert_eq!(chord("Alt+PageDown").unwrap(), "alt+page_down");
        assert_eq!(chord("Ctrl++").unwrap(), "ctrl++");
        assert_eq!(chord("+").unwrap(), "+");
        if !cfg!(target_os = "macos") {
            assert_eq!(chord("Mod+j").unwrap(), "ctrl+shift+j");
        }
        assert!(chord("Hyper+x").is_err());
    }

    #[test]
    fn a_key_held_with_command_is_refused() {
        assert!(sends(&[Part::Key("Cmd+c".into())]).is_err());
        assert!(sends(&[Part::Text("a".into()), Part::Key("Super+x".into())]).is_err());
    }

    #[test]
    fn a_line_wrapped_across_rows_is_one_line() {
        assert_eq!(
            joined(
                vec![
                    ("00000R".into(), false),
                    ("EADY".into(), true),
                    ("built".into(), false),
                    ("ready".into(), true),
                    ("日本語".into(), false),
                    ("です".into(), true),
                ],
                6
            ),
            args(&["00000READY", "built ready", "日本語です"])
        );
    }

    #[test]
    fn the_screen_leaves_out_the_empty_lines_it_ends_with() {
        assert_eq!(
            trimmed(args(&["$ ls", "", "a", "", "  "])),
            args(&["$ ls", "", "a"])
        );
    }

    #[test]
    fn a_wanted_line_is_found_by_text_or_by_regex() {
        let lines = args(&["$ make", "built in 3s", "$"]);
        assert_eq!(
            found(&lines, &Wanted::Text("built".into()), None),
            Some("built in 3s")
        );
        let regex = Wanted::Regex(regex::Regex::new(r"in \d+s$").unwrap());
        assert_eq!(found(&lines, &regex, None), Some("built in 3s"));
        assert_eq!(found(&lines, &Wanted::Text("failed".into()), None), None);
    }

    #[test]
    fn a_new_line_is_one_more_than_were_there_before() {
        let before: HashMap<&str, usize> = HashMap::from([("ok", 1)]);
        let wanted = Wanted::Text("ok".into());
        assert_eq!(found(&args(&["ok", "$"]), &wanted, Some(&before)), None);
        assert_eq!(
            found(&args(&["ok", "$ again", "ok"]), &wanted, Some(&before)),
            Some("ok")
        );
    }
}
