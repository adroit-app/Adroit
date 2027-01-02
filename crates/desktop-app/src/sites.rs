//! The frames web page tabs run in, each port of each machine at an origin of
//! its own under one scheme. The shell takes what a frame asks for and the
//! window's page answers it, over the link it holds to the machine.
//!
//! A document of this scheme must never be a window's own: Tauri takes any
//! registered scheme for the app's, and gives a window's document the key its
//! commands are called with. The page's frames may not navigate the window,
//! and every answer says so again, for a frame the page did not make.

use std::collections::HashMap;
use std::sync::Mutex;
use std::sync::atomic::{AtomicU64, Ordering};

use serde::{Deserialize, Serialize};
use tauri::http::{self, HeaderName, HeaderValue, StatusCode};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, EventTarget, Manager, State, UriSchemeResponder, Window};

/// The scheme, as the page's `origins.ts` names it.
pub const SCHEME: &str = "adroit-site";
/// What the page is told when a frame asks for something.
const ASKED: &str = "site-request";
/// Where the fixed files of a frame are, and where the page's build has them.
const FRAME_PATH: &str = "/.adroit/";
const FRAME_FILES: &str = "site/";
const KEPT_IN: &str =
    "sandbox allow-scripts allow-same-origin allow-forms allow-modals allow-downloads";

/// What frames asked for and the page has not answered yet.
#[derive(Default)]
pub struct Asked {
    last: AtomicU64,
    waiting: Mutex<HashMap<u64, Waiting>>,
}

struct Waiting {
    window: String,
    body: Vec<u8>,
    responder: UriSchemeResponder,
}

impl Asked {
    /// Forgets what the frames of `window` asked for, as it is gone.
    pub fn let_go(&self, window: &str) {
        self.waiting
            .lock()
            .unwrap()
            .retain(|_, one| one.window != window);
    }
}

#[derive(Clone, Serialize)]
struct Told {
    id: u64,
    method: String,
    url: String,
    headers: Vec<(String, String)>,
    body: bool,
}

#[derive(Deserialize)]
struct Head {
    id: u64,
    status: u16,
    headers: Vec<(String, String)>,
}

/// Takes what a frame of the window `label` asks for.
pub fn ask(
    app: &AppHandle,
    label: &str,
    request: http::Request<Vec<u8>>,
    responder: UriSchemeResponder,
) {
    if let Some(file) = request.uri().path().strip_prefix(FRAME_PATH) {
        let found = app.asset_resolver().get(format!("{FRAME_FILES}{file}"));
        return responder.respond(match found {
            Some(asset) => answer(
                200,
                &[("content-type".into(), asset.mime_type)],
                asset.bytes,
            ),
            None => answer(404, &[], Vec::new()),
        });
    }
    let asked = app.state::<Asked>();
    let id = asked.last.fetch_add(1, Ordering::Relaxed);
    let told = Told {
        id,
        method: request.method().to_string(),
        url: request.uri().to_string(),
        headers: request
            .headers()
            .iter()
            .map(|(name, value)| {
                let value = String::from_utf8_lossy(value.as_bytes()).into_owned();
                (name.to_string(), value)
            })
            .collect(),
        body: !request.body().is_empty(),
    };
    let waiting = Waiting {
        window: label.to_string(),
        body: request.into_body(),
        responder,
    };
    asked.waiting.lock().unwrap().insert(id, waiting);
    if let Err(error) = app.emit_to(EventTarget::webview_window(label), ASKED, told) {
        eprintln!("adroit-desktop: a page's request was not told: {error}");
        asked.waiting.lock().unwrap().remove(&id);
    }
}

/// The body of what the frame asked under `id`.
#[tauri::command]
pub fn site_body(asked: State<'_, Asked>, window: Window, id: u64) -> Result<Response, String> {
    let mut waiting = asked.waiting.lock().unwrap();
    let one = waiting
        .get_mut(&id)
        .filter(|one| one.window == window.label())
        .ok_or("no frame waits for that")?;
    Ok(Response::new(std::mem::take(&mut one.body)))
}

/// Gives a frame its answer: the request's body, under the head its `site`
/// header holds.
#[tauri::command]
pub fn site_answer(
    asked: State<'_, Asked>,
    window: Window,
    request: Request<'_>,
) -> Result<(), String> {
    let head = request
        .headers()
        .get("site")
        .ok_or("the answer has no head")?
        .as_bytes();
    let head: Head = serde_json::from_slice(&unescaped(head)).map_err(|e| e.to_string())?;
    let InvokeBody::Raw(body) = request.body() else {
        return Err("the answer is not raw bytes".into());
    };
    let mut waiting = asked.waiting.lock().unwrap();
    if waiting
        .get(&head.id)
        .is_none_or(|one| one.window != window.label())
    {
        return Err("no frame waits for that".into());
    }
    if let Some(one) = waiting.remove(&head.id) {
        one.responder
            .respond(answer(head.status, &head.headers, body.clone()));
    }
    Ok(())
}

fn answer(status: u16, headers: &[(String, String)], body: Vec<u8>) -> http::Response<Vec<u8>> {
    let mut answer = http::Response::new(body);
    *answer.status_mut() = StatusCode::from_u16(status).unwrap_or(StatusCode::BAD_GATEWAY);
    for (name, value) in headers {
        if let (Ok(name), Ok(value)) = (
            HeaderName::from_bytes(name.as_bytes()),
            HeaderValue::from_bytes(value.as_bytes()),
        ) {
            answer.headers_mut().append(name, value);
        }
    }
    answer.headers_mut().insert(
        http::header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static(KEPT_IN),
    );
    answer
}

/// What `encodeURIComponent` made `escaped` of.
fn unescaped(escaped: &[u8]) -> Vec<u8> {
    let digit = |at: usize| {
        escaped
            .get(at)
            .and_then(|byte| char::from(*byte).to_digit(16))
    };
    let mut plain = Vec::with_capacity(escaped.len());
    let mut at = 0;
    while at < escaped.len() {
        match (escaped[at], digit(at + 1), digit(at + 2)) {
            (b'%', Some(high), Some(low)) => {
                plain.push((high * 16 + low) as u8);
                at += 3;
            }
            (byte, ..) => {
                plain.push(byte);
                at += 1;
            }
        }
    }
    plain
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_answer_lets_a_frame_lead_its_window_whatever_the_site_sent() {
        let sent = [(
            "content-security-policy".into(),
            "sandbox allow-top-navigation".into(),
        )];
        let given = answer(200, &sent, Vec::new());
        let policies: Vec<_> = given
            .headers()
            .get_all("content-security-policy")
            .iter()
            .collect();
        assert_eq!(policies, [KEPT_IN]);
        assert!(KEPT_IN.starts_with("sandbox ") && !KEPT_IN.contains("top-navigation"));
    }

    #[test]
    fn a_head_is_read_back_as_the_page_wrote_it() {
        assert_eq!(
            unescaped(b"%7B%22a%22%3A%22%C3%A9%20%25%22%7D"),
            "{\"a\":\"é %\"}".as_bytes()
        );
        assert_eq!(unescaped(b"100%"), b"100%");
    }
}
