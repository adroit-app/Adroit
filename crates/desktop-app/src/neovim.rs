//! Prompts written in Neovim beside the app, through adroit-chat: each
//! window's page asks the editors it names with [`neovim`], and hears what
//! they tell as the event [`EVENT`]. A window's editors close with it.

use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use adroit_chat::bridge::UiError;
use adroit_chat::neovim::{Editors, Notice, Options, Request};
use serde_json::{Value, json};
use tauri::{AppHandle, Emitter, Manager, State, Window};
use tokio::sync::mpsc::UnboundedReceiver;

/// The event a page hears its editors' notices by.
const EVENT: &str = "neovim";

/// Between a window's label and the name its page gave an editor; no label
/// the app gives a window holds it.
const BETWEEN: char = '\u{1f}';

/// The editors the pages opened, each named for its window, and those each
/// window has open, as its page names them.
pub struct Neovim {
    editors: Editors,
    opened: Mutex<HashMap<String, HashSet<String>>>,
}

/// Runs the editors for the app's pages, Neovim from the search path with
/// the user's configuration under the app's own name.
pub fn start(app: &AppHandle) {
    let defaults = Options::default();
    let options = Options {
        app_name: "adroit-next-prompt".into(),
        program: nvim().map_or(defaults.program.clone(), Into::into),
        ..defaults
    };
    let (editors, notices) = Editors::new(options);
    tauri::async_runtime::spawn(relay(app.clone(), notices));
    app.manage(Neovim {
        editors,
        opened: Mutex::default(),
    });
}

/// Neovim on the app's own PATH, or else on the one the user's login shell
/// sets up: an app started from the Finder or the Dock has only the system's.
fn nvim() -> Option<std::path::PathBuf> {
    let here = std::env::var("PATH").unwrap_or_default();
    adroit_desktop::program_on("nvim", &here).or_else(|| {
        let shell = std::env::var_os("SHELL").unwrap_or_else(|| "/bin/zsh".into());
        let path = tauri::async_runtime::block_on(adroit_desktop::login_path(shell))?;
        adroit_desktop::program_on("nvim", &path)
    })
}

/// `request`, its editor named for the window `label`, so that no page
/// reaches another window's editors.
fn addressed(label: &str, mut request: Value) -> Result<Value, UiError> {
    let editor = request
        .get("editor")
        .and_then(Value::as_str)
        .ok_or_else(|| UiError::invalid("a request names its editor"))?;
    request["editor"] = Value::String(format!("{label}{BETWEEN}{editor}"));
    Ok(request)
}

/// The window `notice` is for, the editor as its page named it, and the
/// notice as that page reads it.
fn for_page(notice: &Notice) -> Option<(String, String, Value)> {
    let (label, editor) = notice.editor().split_once(BETWEEN)?;
    let mut value = serde_json::to_value(notice).ok()?;
    value["editor"] = Value::String(editor.to_string());
    Some((label.to_string(), editor.to_string(), value))
}

fn forget(opened: &mut HashMap<String, HashSet<String>>, label: &str, editor: &str) {
    if let Some(editors) = opened.get_mut(label) {
        editors.remove(editor);
        if editors.is_empty() {
            opened.remove(label);
        }
    }
}

/// Asks the editor the page of `window` names in `request`, as adroit-chat's
/// Neovim input makes its requests.
#[tauri::command]
pub async fn neovim(
    window: Window,
    neovim: State<'_, Neovim>,
    request: Value,
) -> Result<Value, UiError> {
    let label = window.label().to_string();
    let request = Request::parse(addressed(&label, request)?)?;
    let editor = request
        .editor()
        .split_once(BETWEEN)
        .map(|(_, editor)| editor.to_string())
        .unwrap_or_default();
    let opening = matches!(request, Request::Open { .. });
    let closing = matches!(request, Request::Close { .. });
    let answer = neovim.editors.ask(request).await;
    if let Ok(mut opened) = neovim.opened.lock() {
        if opening && answer.is_ok() {
            opened.entry(label).or_default().insert(editor);
        } else if closing {
            forget(&mut opened, &label, &editor);
        }
    }
    answer
}

/// Tells each page what its editors tell, and forgets an editor that ended.
async fn relay(app: AppHandle, mut notices: UnboundedReceiver<Notice>) {
    while let Some(notice) = notices.recv().await {
        let Some((label, editor, value)) = for_page(&notice) else {
            continue;
        };
        if matches!(notice, Notice::Closed { .. })
            && let Ok(mut opened) = app.state::<Neovim>().opened.lock()
        {
            forget(&mut opened, &label, &editor);
        }
        if let Err(error) = app.emit_to(label.as_str(), EVENT, value) {
            eprintln!("adroit-next-desktop: a window was gone before its editor's notice: {error}");
        }
    }
}

/// Closes the editors the window `label` left open, without waiting.
pub fn close_editors(app: &AppHandle, label: &str) {
    let app = app.clone();
    let label = label.to_string();
    tauri::async_runtime::spawn(async move {
        let neovim = app.state::<Neovim>();
        let editors = match neovim.opened.lock() {
            Ok(mut opened) => opened.remove(&label).unwrap_or_default(),
            Err(_) => return,
        };
        for editor in editors {
            let close = json!({ "op": "close", "editor": format!("{label}{BETWEEN}{editor}") });
            if let Ok(request) = Request::parse(close) {
                // The editor may have ended on its own as the window closed.
                let _ = neovim.editors.ask(request).await;
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_page_s_editor_is_named_for_its_window() {
        let request = addressed("main", json!({ "op": "keys", "editor": "e1", "keys": "a" }));

        assert_eq!(
            request.unwrap(),
            json!({ "op": "keys", "editor": "main\u{1f}e1", "keys": "a" })
        );
    }

    #[test]
    fn a_page_cannot_name_another_window_s_editor() {
        let request = addressed("a", json!({ "op": "close", "editor": "b\u{1f}e1" })).unwrap();
        let notice = Notice::Closed {
            editor: request["editor"].as_str().unwrap().to_string(),
        };

        let (label, editor, _) = for_page(&notice).unwrap();

        assert_eq!((label.as_str(), editor.as_str()), ("a", "b\u{1f}e1"));
    }

    #[test]
    fn a_request_without_an_editor_is_refused() {
        assert!(addressed("main", json!({ "op": "keys", "keys": "a" })).is_err());
    }

    #[test]
    fn a_notice_goes_to_its_window_under_the_name_its_page_gave() {
        let notice = Notice::Closed {
            editor: "main\u{1f}e1".into(),
        };

        assert_eq!(
            for_page(&notice),
            Some((
                "main".into(),
                "e1".into(),
                json!({ "notice": "closed", "editor": "e1" })
            ))
        );
    }

    #[test]
    fn a_notice_of_no_window_s_editor_goes_nowhere() {
        let notice = Notice::Closed {
            editor: "e1".into(),
        };

        assert_eq!(for_page(&notice), None);
    }

    #[test]
    fn a_closed_editor_is_forgotten_and_its_window_with_its_last() {
        let mut opened = HashMap::from([(
            "main".to_string(),
            HashSet::from(["e1".to_string(), "e2".to_string()]),
        )]);

        forget(&mut opened, "main", "e1");
        assert_eq!(opened["main"], HashSet::from(["e2".to_string()]));
        forget(&mut opened, "main", "e2");
        assert!(opened.is_empty());
    }
}
