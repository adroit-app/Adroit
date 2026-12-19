//! The settings in a window of their own: one, opened from any window on the
//! page's place of the settings, and brought forward when it is open.

use std::sync::Mutex;

use adroit_desktop::carry::Carrier;
use tauri::{AppHandle, Emitter, EventTarget, Manager, State, WebviewUrl, WebviewWindowBuilder};

/// The label of the settings window, which the page knows itself by.
pub const LABEL: &str = "settings";

/// The place of the page the settings window shows, or was last asked to.
#[derive(Default)]
pub struct Place(Mutex<String>);

/// Opens the settings window at `place`, titled `title`, or moves the one
/// open there and brings it forward.
#[tauri::command]
pub fn settings_open(
    app: AppHandle,
    kept: State<'_, Place>,
    place: String,
    title: String,
) -> Result<(), String> {
    *kept.0.lock().map_err(|e| e.to_string())? = place.clone();
    if let Some(window) = app.get_webview_window(LABEL) {
        window.set_title(&title).map_err(|e| e.to_string())?;
        app.emit_to(EventTarget::webview_window(LABEL), "settings-place", place)
            .map_err(|e| e.to_string())?;
        let _ = window.unminimize();
        window.show().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    // The label is the one a settings window closed before had, whose links were let go.
    app.state::<Carrier>().came(LABEL);
    WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("index.html".into()))
        .title(title)
        .inner_size(1080.0, 760.0)
        .min_inner_size(640.0, 420.0)
        .maximizable(false)
        .build()
        .map(drop)
        .map_err(|e| e.to_string())
}

/// Shows `place` in the window on the machine's work last in front, and
/// brings it forward: what Settings starts there, a terminal to sign in
/// with, is worked in there rather than in the settings.
#[tauri::command]
pub fn settings_show(app: AppHandle, place: String) -> Result<(), String> {
    let window = crate::menu_bar::work_window(&app).ok_or("no window shows the work")?;
    app.emit_to(
        EventTarget::webview_window(window.label()),
        "show-place",
        place,
    )
    .map_err(|e| e.to_string())?;
    let _ = window.unminimize();
    window.set_focus().map_err(|e| e.to_string())
}

/// The place the settings window was opened at, which it shows first.
#[tauri::command]
pub fn settings_place(kept: State<'_, Place>) -> Result<String, String> {
    kept.0
        .lock()
        .map(|place| place.clone())
        .map_err(|e| e.to_string())
}

/// Closes the settings window once no window on the machine's work is left,
/// as it is a part of those windows rather than one of its own.
pub fn close_when_alone(app: &AppHandle, gone: &str) {
    let others = app
        .webview_windows()
        .into_keys()
        .any(|label| label != gone && label != LABEL);
    if others {
        return;
    }
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.close();
    }
}
