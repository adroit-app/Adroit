//! The adroit iOS app: the browser page in the app's one window. The
//! page holds its own key and links to the machine it paired with, as a
//! browser does; the app's core only opens links for it, as the webview
//! opens no tab.

use tauri::{WebviewUrl, WebviewWindowBuilder};

/// What the page reads to tell this app from the desktop app, whose shell
/// holds the links for it.
const MOBILE: &str = "globalThis.__ADROIT_MOBILE__ = true;";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // The page hands over the links it is pressed on itself.
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .setup(|app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .initialization_script(MOBILE)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the app runs");
}
