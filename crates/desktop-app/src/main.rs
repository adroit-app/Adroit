//! The adroit-next desktop app: the browser page in a window of its own,
//! reaching Adroit Link through the commands below, which the shell answers
//! with the links it holds.

use std::path::PathBuf;

use adroit_desktop::carry::Carrier;
use adroit_desktop::editors::{self, NVIM};
use adroit_extension_host::{EditorNotice, Host};
use serde_json::{Value, json};
use tauri::State;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::broadcast::error::RecvError;

/// The state folder of this machine's server.
struct Home(PathBuf);

impl Home {
    fn find() -> Option<Self> {
        adroit_desktop::state_folder(std::env::var_os("XDG_STATE_HOME"), std::env::var_os("HOME"))
            .map(Self)
    }
}

#[tauri::command]
async fn link_home(carrier: State<'_, Carrier>, home: State<'_, Home>) -> Result<u64, String> {
    let link = adroit_desktop::link_home(&home.0).await?;
    Ok(carrier.hold(link))
}

#[tauri::command]
fn home_server(home: State<'_, Home>) -> Result<String, String> {
    adroit_desktop::home_server(&home.0)
}

#[tauri::command]
fn home_name() -> String {
    adroit_desktop::host_name()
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

/// The editors prompts are written in, beside the app.
struct Editors(Host);

/// Asks the app's editor `request`, in the terms of an editor provider.
#[tauri::command]
async fn editor_ask(editors: State<'_, Editors>, request: Value) -> Result<Value, String> {
    editors
        .0
        .provide(NVIM, "editor", request)
        .await
        .map_err(|e| e.to_string())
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
        .setup(|app| {
            let host =
                tauri::async_runtime::block_on(async { editors::start(&editors::program()) })?;
            tell_editors(app.handle(), &host);
            app.manage(Editors(host));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            page_error,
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
        ])
        .run(tauri::generate_context!())
        .unwrap_or_else(|e| {
            eprintln!("adroit-next-desktop: {e}");
            std::process::exit(1);
        });
}
