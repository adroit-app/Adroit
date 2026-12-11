//! The adroit-next desktop app: the browser page in a window of its own,
//! reaching Adroit Link through the commands below, which the shell answers
//! with the links it holds.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};

use adroit_desktop::carry::Carrier;
use adroit_desktop::editors::{self, NVIM, OpenEditors};
use adroit_extension_host::{EditorNotice, Host};
use serde_json::{Value, json};
use tauri::State;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::menu::{Menu, MenuItem, MenuItemKind, Submenu};
use tauri::{
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent, Wry,
};
use tokio::sync::broadcast::error::RecvError;

mod settings_window;

/// The state folder of this machine's server.
struct Home(PathBuf);

impl Home {
    fn find() -> Option<Self> {
        adroit_desktop::state_folder(std::env::var_os("XDG_STATE_HOME"), std::env::var_os("HOME"))
            .map(Self)
    }
}

#[tauri::command]
async fn link_home(
    window: Window,
    carrier: State<'_, Carrier>,
    home: State<'_, Home>,
) -> Result<u64, String> {
    let link = adroit_desktop::link_home(&home.0).await?;
    carrier.hold(window.label(), link)
}

#[tauri::command]
async fn home_server(home: State<'_, Home>) -> Result<String, String> {
    adroit_desktop::home_server(&home.0).await
}

#[tauri::command]
fn home_name() -> String {
    adroit_desktop::host_name()
}

/// Starts this machine's server as the user's service, at the user's asking.
#[tauri::command]
async fn server_start() -> Result<(), String> {
    adroit_desktop::start_server(tokio::process::Command::new(editors::program())).await
}

/// Shows the folder or file at `path` in the system's file manager.
#[tauri::command]
fn reveal(path: PathBuf) -> Result<(), String> {
    let path = adroit_desktop::revealable(&path)?;
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(|e| e.to_string())
}

/// Tells what failed in the page, which shows it nowhere else.
#[tauri::command]
fn page_error(message: String) {
    eprintln!("adroit-next-desktop: the page: {message}");
}

#[tauri::command]
async fn link_closed(carrier: State<'_, Carrier>, link: u64) -> Result<String, String> {
    carrier.closed(link).await
}

#[tauri::command]
fn link_free(carrier: State<'_, Carrier>, link: u64) {
    carrier.free_link(link);
}

#[tauri::command]
fn stream_open(carrier: State<'_, Carrier>, link: u64, name: String) -> Result<u64, String> {
    carrier.open(link, &name)
}

/// Sends the request's body, raw, on the stream its `stream` header names.
#[tauri::command]
async fn stream_send(carrier: State<'_, Carrier>, request: Request<'_>) -> Result<(), String> {
    let stream = request
        .headers()
        .get("stream")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.parse().ok())
        .ok_or("the message names no stream")?;
    let InvokeBody::Raw(message) = request.body() else {
        return Err("the message is not raw bytes".into());
    };
    carrier.send(stream, message).await
}

/// The next message after a byte 1, or the byte 0 alone once the stream
/// ended, so an ended stream is told apart from an empty message.
#[tauri::command]
async fn stream_recv(carrier: State<'_, Carrier>, stream: u64) -> Result<Response, String> {
    Ok(Response::new(match carrier.recv(stream).await? {
        Some(message) => [&[1][..], &message].concat(),
        None => vec![0],
    }))
}

#[tauri::command]
fn stream_finish(carrier: State<'_, Carrier>, stream: u64) -> Result<(), String> {
    carrier.finish(stream)
}

#[tauri::command]
fn stream_reset(carrier: State<'_, Carrier>, stream: u64, reason: String) -> Result<(), String> {
    carrier.reset(stream, &reason)
}

#[tauri::command]
fn stream_free(carrier: State<'_, Carrier>, stream: u64) {
    carrier.free_stream(stream);
}

/// The editors prompts are written in, beside the app, and those each
/// window has open.
struct Editors {
    host: Host,
    open: OpenEditors,
}

/// Asks the app's editor `request`, in the terms of an editor provider.
#[tauri::command]
async fn editor_ask(
    window: Window,
    editors: State<'_, Editors>,
    request: Value,
) -> Result<Value, String> {
    editors.open.asked(window.label(), &request)?;
    editors
        .host
        .provide(NVIM, "editor", request)
        .await
        .map_err(|e| e.to_string())
}

/// Lets go of what the window `label` held as it is destroyed: its links,
/// and the editors it left open.
fn window_gone(app: &AppHandle, label: &str) {
    app.state::<Carrier>().let_go(label);
    for editor in app.state::<Editors>().open.left_by(label) {
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            let close = json!({"op": "close", "editor": editor});
            let host = &app.state::<Editors>().host;
            let _ = host.provide(NVIM, "editor", close).await;
        });
    }
}

/// Opens one more window on the page.
fn new_window(app: &AppHandle) -> tauri::Result<()> {
    static MADE: AtomicU64 = AtomicU64::new(1);
    let label = format!("window-{}", MADE.fetch_add(1, Ordering::Relaxed) + 1);
    WebviewWindowBuilder::new(app, label, WebviewUrl::App("index.html".into()))
        .title("adroit-next")
        .inner_size(1280.0, 800.0)
        .build()?;
    Ok(())
}

/// The platform's menu, with New Window first in its File menu.
fn menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::default(app)?;
    let item = MenuItem::with_id(
        app,
        NEW_WINDOW,
        "New Window",
        true,
        Some("CmdOrCtrl+Shift+N"),
    )?;
    let file = menu.items()?.into_iter().find_map(|item| match item {
        MenuItemKind::Submenu(submenu) if submenu.text().is_ok_and(|text| text == "File") => {
            Some(submenu)
        }
        _ => None,
    });
    match file {
        Some(file) => file.prepend(&item)?,
        None => menu.insert(&Submenu::with_items(app, "File", true, &[&item])?, 0)?,
    }
    // Beside macOS the menu's Undo and Redo take Ctrl+Z and Ctrl+Y from the
    // page, where Neovim and the text fields undo for themselves.
    #[cfg(not(target_os = "macos"))]
    for item in menu.items()? {
        let MenuItemKind::Submenu(submenu) = item else {
            continue;
        };
        for one in submenu.items()? {
            if let MenuItemKind::Predefined(predefined) = &one
                && predefined
                    .text()
                    .is_ok_and(|text| text == "Undo" || text == "Redo")
            {
                submenu.remove(predefined)?;
            }
        }
    }
    // GTK cannot run the platform's own Minimize, Maximize and Close Window,
    // and draws them disabled; the app runs its own in their places.
    #[cfg(target_os = "linux")]
    for item in menu.items()? {
        let MenuItemKind::Submenu(submenu) = item else {
            continue;
        };
        for (at, one) in submenu.items()?.into_iter().enumerate() {
            let MenuItemKind::Predefined(predefined) = &one else {
                continue;
            };
            let Some(id) = predefined.text().ok().and_then(|text| window_action(&text)) else {
                continue;
            };
            let own = MenuItem::with_id(app, id, predefined.text()?, true, None::<&str>)?;
            submenu.remove(predefined)?;
            submenu.insert(&own, at)?;
        }
    }
    Ok(menu)
}

const NEW_WINDOW: &str = "window.new";
const MINIMIZE: &str = "window.minimize";
const MAXIMIZE: &str = "window.maximize";
const CLOSE_WINDOW: &str = "window.close";

/// The app's own item for the platform's window item labelled `text`, its
/// mnemonic marks aside.
#[cfg(target_os = "linux")]
fn window_action(text: &str) -> Option<&'static str> {
    match text.replace('&', "").as_str() {
        "Minimize" => Some(MINIMIZE),
        "Maximize" => Some(MAXIMIZE),
        "Close Window" => Some(CLOSE_WINDOW),
        _ => None,
    }
}

/// Runs a window item of the app's own on the focused window.
fn window_item(app: &AppHandle, id: &str) -> tauri::Result<()> {
    let Some(window) = app
        .webview_windows()
        .into_values()
        .find(|window| window.is_focused().unwrap_or(false))
    else {
        return Ok(());
    };
    match id {
        MINIMIZE => window.minimize(),
        MAXIMIZE if window.is_maximized()? => window.unmaximize(),
        MAXIMIZE => window.maximize(),
        CLOSE_WINDOW => window.close(),
        _ => Ok(()),
    }
}

/// Tells the page, as the event `editor`, what each editor draws and asks
/// for.
fn tell_editors(app: &AppHandle, host: &Host) {
    let mut notices = host.editors();
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let told = match notices.recv().await {
                Ok(EditorNotice::Draw { editor, frame, .. }) => {
                    json!({"editor": editor, "draw": frame})
                }
                Ok(EditorNotice::Act { editor, action, .. }) => {
                    json!({"editor": editor, "act": action})
                }
                Ok(EditorNotice::Complete {
                    editor,
                    word,
                    column,
                    ..
                }) => {
                    json!({"editor": editor, "complete": {"word": word, "column": column}})
                }
                // A draw missed is made good by the next one.
                Err(RecvError::Lagged(_)) => continue,
                Err(RecvError::Closed) => return,
            };
            let _ = app.emit("editor", told);
        }
    });
}

fn main() {
    let Some(home) = Home::find() else {
        eprintln!("adroit-next-desktop: no state folder: set HOME");
        std::process::exit(1);
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(Carrier::default())
        .manage(home)
        .manage(settings_window::Place::default())
        .setup(|app| {
            let host =
                tauri::async_runtime::block_on(async { editors::start(&editors::program()) })?;
            tell_editors(app.handle(), &host);
            app.manage(Editors {
                host,
                open: OpenEditors::default(),
            });
            app.set_menu(menu(app.handle())?)?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            let done = if id == NEW_WINDOW {
                new_window(app)
            } else {
                window_item(app, id)
            };
            if let Err(e) = done {
                eprintln!("adroit-next-desktop: menu item {id} failed: {e}");
            }
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Destroyed = event {
                window_gone(window.app_handle(), window.label());
                if window.label() != settings_window::LABEL {
                    settings_window::close_when_alone(window.app_handle(), window.label());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            page_error,
            reveal,
            server_start,
            editor_ask,
            home_server,
            home_name,
            link_home,
            link_closed,
            link_free,
            stream_open,
            stream_send,
            stream_recv,
            stream_finish,
            stream_reset,
            stream_free,
            settings_window::settings_open,
            settings_window::settings_place,
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|e| {
            eprintln!("adroit-next-desktop: {e}");
            std::process::exit(1);
        });
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    use super::*;

    #[test]
    fn the_platform_window_items_are_known_by_their_labels_with_mnemonics() {
        assert_eq!(window_action("&Minimize"), Some(MINIMIZE));
        assert_eq!(window_action("Ma&ximize"), Some(MAXIMIZE));
        assert_eq!(window_action("C&lose Window"), Some(CLOSE_WINDOW));
        assert_eq!(window_action("&Quit"), None);
    }
}
