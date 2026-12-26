//! The adroit desktop app: the browser page in a window of its own,
//! reaching Adroit Link through the commands below, which the shell answers
//! with the links it holds.

use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use adroit_chat::bridge::UiError;
use adroit_chat::host::{Request as HostRequest, Services};
use adroit_desktop::carry::Carrier;
use adroit_link::nearby::{Found, Nearby};
use serde_json::{Value, json};
use tauri::State;
use tauri::ipc::{Channel, InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, WebviewWindowBuilder, Window, WindowEvent};

mod clipboard;
mod menu_bar;
mod neovim;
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
    let life = carrier.life(window.label());
    let link = adroit_desktop::link_home(&home.0).await?;
    carrier.hold(life, link)
}

/// The machines heard on the local network, listened for from the first time
/// any are wanted: the system may ask the user to allow it.
#[derive(Default)]
struct Heard(std::sync::Mutex<Option<Arc<Nearby>>>);

impl Heard {
    fn listen(&self) -> Result<Arc<Nearby>, String> {
        let mut heard = self.0.lock().unwrap();
        match &*heard {
            Some(nearby) => Ok(nearby.clone()),
            None => Ok(heard.insert(Arc::new(Nearby::listen()?)).clone()),
        }
    }

    /// Those heard so far, none when none can be.
    fn found(&self) -> Vec<Found> {
        match self.listen() {
            Ok(nearby) => nearby.found(),
            Err(e) => {
                eprintln!("adroit-desktop: no machine is heard on the network: {e}");
                Vec::new()
            }
        }
    }
}

/// The machines announcing themselves on the local network, heard so far.
#[tauri::command]
fn nearby_machines(heard: State<'_, Heard>) -> Result<Vec<Value>, String> {
    Ok(heard
        .listen()?
        .found()
        .into_iter()
        .map(|one| {
            json!({
                "server": one.server.to_string(),
                "name": one.name,
                "address": one.addresses[0],
            })
        })
        .collect())
}

#[tauri::command]
async fn link_machine(
    window: Window,
    carrier: State<'_, Carrier>,
    home: State<'_, Home>,
    heard: State<'_, Heard>,
    address: String,
    server: String,
) -> Result<u64, String> {
    let life = carrier.life(window.label());
    let link = adroit_desktop::link_machine(&home.0, &address, &server, || heard.found()).await?;
    carrier.hold(life, link)
}

#[tauri::command]
async fn pair_machine(
    home: State<'_, Home>,
    heard: State<'_, Heard>,
    address: String,
    code: String,
    queued: Channel<()>,
) -> Result<String, String> {
    adroit_desktop::pair_machine(
        &home.0,
        &address,
        &code,
        || heard.found(),
        || {
            // Only a window that has closed cannot be told.
            let _ = queued.send(());
        },
    )
    .await
}

#[tauri::command]
async fn home_server(home: State<'_, Home>) -> Result<String, String> {
    adroit_desktop::home_server(&home.0).await
}

#[tauri::command]
fn home_name() -> String {
    adroit_link::machine_name()
}

/// Starts this machine's server as the user's service, at the user's asking.
#[tauri::command]
async fn server_start() -> Result<(), String> {
    adroit_desktop::start_server(service_program().await).await
}

/// Runs the `adroit` program with the PATH the user's login shell sets up,
/// which a service it writes keeps.
async fn service_program() -> impl Fn() -> tokio::process::Command {
    let shell = std::env::var_os("SHELL").unwrap_or_else(|| "/bin/zsh".into());
    let path = adroit_desktop::login_path(shell).await;
    move || {
        let mut program = tokio::process::Command::new(adroit_desktop::program());
        if let Some(path) = &path {
            program.env("PATH", path);
        }
        program
    }
}

#[tauri::command]
async fn server_starts_at_login() -> Result<bool, String> {
    adroit_desktop::starts_at_login(|| tokio::process::Command::new(adroit_desktop::program()))
        .await
}

#[tauri::command]
async fn server_set_starts_at_login(home: State<'_, Home>, on: bool) -> Result<(), String> {
    adroit_desktop::set_starts_at_login(service_program().await, &home.0, on).await
}

/// Shows what the folder at `path` holds in the system's file manager, or a
/// file where it lies.
#[tauri::command]
fn reveal(path: PathBuf) -> Result<(), String> {
    let path = adroit_desktop::revealable(&path)?;
    // Opening an application's folder would start it.
    let application = path.extension().is_some_and(|kind| kind == "app");
    if path.is_dir() && !application {
        tauri_plugin_opener::open_path(path, None::<&str>)
    } else {
        tauri_plugin_opener::reveal_item_in_dir(path)
    }
    .map_err(|e| e.to_string())
}

/// The folder the user chooses in the system's folder dialog, opened in
/// `from`; none when they cancel. The dialog shows this computer's folders,
/// so the page asks for it only for the machine the app runs on.
#[tauri::command]
async fn pick_folder(
    window: Window,
    from: Option<PathBuf>,
    title: Option<String>,
) -> Result<Option<PathBuf>, String> {
    let title = title.as_deref().unwrap_or("Where the session starts");
    let from = from.filter(|path| !path.as_os_str().is_empty());
    adroit_chat::dialog::pick_folder(Some(&window), title, from.as_deref())
        .await
        .map_err(|unopened| unopened.to_string())
}

/// Answers what the Chat asks of the window it is in, as adroit-chat serves it
/// beside a window: the file dialog, the clipboard, the share sheet, and
/// opening what the user clicks with this machine's programs.
#[tauri::command]
async fn chat_host(window: Window, command: String, args: Value) -> Result<Value, UiError> {
    let request = HostRequest::parse(command, args)?;
    let cache = window
        .path()
        .app_cache_dir()
        .map_err(|error| UiError::invalid(error.to_string()))?;
    Services::new(cache.join("images"))
        .serve(request, Some(&window))
        .await
}

/// Tells what failed in the page, which shows it nowhere else.
#[tauri::command]
fn page_error(message: String) {
    eprintln!("adroit-desktop: the page: {message}");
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

/// Lets go of what the window `label` held as it is destroyed: its links,
/// and the editors it left open.
fn window_gone(app: &AppHandle, label: &str) {
    app.state::<Carrier>().let_go(label);
    neovim::close_editors(app, label);
}

/// Opens one more window on the page.
pub(crate) fn new_window(app: &AppHandle) -> tauri::Result<()> {
    static MADE: AtomicU64 = AtomicU64::new(1);
    let label = format!("window-{}", MADE.fetch_add(1, Ordering::Relaxed) + 1);
    let config = conversation_window(app.config(), label);
    WebviewWindowBuilder::from_config(app, &config)?.build()?;
    Ok(())
}

fn conversation_window(
    config: &tauri::Config,
    label: String,
) -> tauri::utils::config::WindowConfig {
    // Additional windows must leave native file drops with the Chat, too.
    let mut window = config.app.windows[0].clone();
    window.label = label;
    window
}

fn main() {
    // Before the webview opens what the page stored, and any window the state.
    if let Some(places) = adroit_takeover::Places::find()
        && let Err(e) = adroit_takeover::take_over(&places)
    {
        eprintln!("adroit-desktop: {e}");
        std::process::exit(1);
    }
    let Some(home) = Home::find() else {
        eprintln!("adroit-desktop: no state folder: set HOME");
        std::process::exit(1);
    };
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(Carrier::default())
        .manage(home)
        .manage(Heard::default())
        .manage(clipboard::Clipboard::default())
        .manage(settings_window::Place::default())
        .manage(menu_bar::PageKeys::default())
        .manage(menu_bar::LastFront::default())
        .setup(|app| {
            neovim::start(app.handle());
            app.set_menu(menu_bar::build(app.handle(), &Default::default(), false)?)?;
            Ok(())
        })
        .on_menu_event(|app, event| {
            let id = event.id().as_ref();
            if let Err(e) = menu_bar::chosen(app, id) {
                eprintln!("adroit-desktop: menu item {id} failed: {e}");
            }
        })
        .on_window_event(|window, event| {
            if let WindowEvent::Focused(true) = event {
                window.state::<menu_bar::LastFront>().came(window.label());
            }
            if let WindowEvent::Destroyed = event {
                window_gone(window.app_handle(), window.label());
                if window.label() != settings_window::LABEL {
                    settings_window::close_when_alone(window.app_handle(), window.label());
                } else if let Err(e) = menu_bar::set_recording(window.app_handle(), false) {
                    // Closed while recording, the settings window cannot give the keys back itself.
                    eprintln!("adroit-desktop: the menu kept no keys: {e}");
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            page_error,
            chat_host,
            reveal,
            clipboard::clipboard_write_files,
            clipboard::clipboard_read_files,
            pick_folder,
            server_start,
            server_starts_at_login,
            server_set_starts_at_login,
            neovim::neovim,
            home_server,
            home_name,
            link_home,
            link_machine,
            pair_machine,
            nearby_machines,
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
            settings_window::settings_show,
            menu_bar::menu_keys,
            menu_bar::menu_recording,
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|e| {
            eprintln!("adroit-desktop: {e}");
            std::process::exit(1);
        });
}

#[cfg(test)]
mod tests {
    #[test]
    fn conversation_windows_leave_dropped_files_to_the_chats_html_input() {
        let config: tauri::Config =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        assert!(!config.app.windows[0].drag_drop_enabled);
        let window = super::conversation_window(&config, "window-2".into());
        assert_eq!(window.label, "window-2");
        assert!(!window.drag_drop_enabled);
    }
}
