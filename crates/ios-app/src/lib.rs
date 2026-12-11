//! The adroit-next iOS app: the browser page in the app's one window. The
//! page holds its own key and links to the machine it paired with, as a
//! browser does; the app's core answers it nothing.

use tauri::{WebviewUrl, WebviewWindowBuilder};

/// What the page reads to tell this app from the desktop app, whose shell
/// holds the links for it.
const MOBILE: &str = "globalThis.__ADROIT_MOBILE__ = true;";

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
                .initialization_script(MOBILE)
                .build()?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("the app runs");
}
