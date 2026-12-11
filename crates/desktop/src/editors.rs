//! The editors the app writes prompts in: adroit.nvim, run beside the app
//! as a window extension.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use adroit_extension::{Entry, Manifest};
use adroit_extension_host::{Extension, Host};
use serde_json::Value;

/// The extension that provides the app's editor.
pub const NVIM: &str = "adroit.nvim";

/// Runs adroit.nvim from `program`, the `adroit-next` program, with its
/// default settings.
pub fn start(program: &Path) -> Result<Host, String> {
    let mut manifest = Manifest::parse(adroit_nvim::MANIFEST, true).map_err(|e| e.to_string())?;
    manifest.entry = Entry {
        command: vec![
            program.display().to_string(),
            "extension".into(),
            "nvim".into(),
        ],
        on: BTreeMap::new(),
    };
    let settings = manifest
        .settings(&Default::default())
        .map_err(|e| e.to_string())?;
    Ok(Host::start([Extension { manifest, settings }]))
}

/// The `adroit-next` program beside the app's own, as a bundle puts it, or
/// else the one on the search path.
pub fn program() -> PathBuf {
    std::env::current_exe()
        .ok()
        .map(|app| app.with_file_name("adroit-next"))
        .filter(|beside| beside.is_file())
        .unwrap_or_else(|| PathBuf::from("adroit-next"))
}

/// The editors each window opened and has not closed, so those a window
/// leaves open as it closes are closed for it.
#[derive(Default)]
pub struct OpenEditors(Mutex<Windows>);

#[derive(Default)]
struct Windows {
    open: BTreeMap<String, BTreeSet<String>>,
    gone: BTreeSet<String>,
}

impl OpenEditors {
    /// Notes what `request`, asked by the window `window`, opens or closes;
    /// a window that has closed opens nothing more.
    pub fn asked(&self, window: &str, request: &Value) -> Result<(), String> {
        let mut windows = self.0.lock().unwrap();
        if windows.gone.contains(window) {
            return Err("the window closed".into());
        }
        let Some(editor) = request["editor"].as_str() else {
            return Ok(());
        };
        match request["op"].as_str() {
            Some("open") => {
                let open = windows.open.entry(window.into()).or_default();
                open.insert(editor.into());
            }
            Some("close") => {
                if let Some(editors) = windows.open.get_mut(window) {
                    editors.remove(editor);
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// The editors `window` left open as it closed, forgotten from now on.
    pub fn left_by(&self, window: &str) -> Vec<String> {
        let mut windows = self.0.lock().unwrap();
        windows.gone.insert(window.into());
        let left = windows.open.remove(window).unwrap_or_default();
        left.into_iter().collect()
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn the_editors_a_window_left_open_are_those_it_opened_and_did_not_close() {
        let open = OpenEditors::default();
        for (window, request) in [
            ("main", json!({"op": "open", "editor": "a:1", "text": ""})),
            (
                "window-2",
                json!({"op": "open", "editor": "b:1", "text": ""}),
            ),
            (
                "window-2",
                json!({"op": "open", "editor": "b:2", "text": ""}),
            ),
            (
                "window-2",
                json!({"op": "keys", "editor": "b:2", "keys": "x"}),
            ),
            ("window-2", json!({"op": "close", "editor": "b:1"})),
        ] {
            open.asked(window, &request).unwrap();
        }

        assert_eq!(open.left_by("window-2"), vec!["b:2".to_string()]);
        assert!(open.left_by("window-2").is_empty());
        assert_eq!(open.left_by("main"), vec!["a:1".to_string()]);
    }

    #[test]
    fn a_window_that_has_closed_opens_no_editor() {
        let open = OpenEditors::default();
        open.left_by("window-2");
        let opening = json!({"op": "open", "editor": "b:1", "text": ""});
        assert!(open.asked("window-2", &opening).is_err());
        assert!(open.asked("main", &opening).is_ok());
    }
}
