//! The browser page, served on the port browsers link on.
//!
//! The page is served only to this machine: to a browser here, and to what
//! proxies on it, such as `tailscale serve`, which gives a browser elsewhere
//! the HTTPS that keeps the page from being altered on its way. A browser
//! that reaches the port over plain HTTP from elsewhere is told where to go
//! instead, since a page altered on its way could take the browser's key.
//! The link itself needs no such care: Noise keeps it.

use std::borrow::Cow;
use std::collections::BTreeSet;
use std::io;
use std::net::IpAddr;
use std::path::{Component, Path, PathBuf};
use std::pin::Pin;
use std::task::{Context, Poll};

use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, ReadBuf};
use tokio::net::TcpStream;

/// A browser page the server has to serve.
#[derive(Clone, Debug)]
pub enum Page {
    /// The files in a folder, served whatever the settings say.
    Folder(PathBuf),
    /// The files built into the program, each under its path in the page,
    /// opened while the machine's settings say so.
    Built(&'static [(&'static str, &'static [u8])]),
}

impl Page {
    /// The file a request for `target` asks for, and its name.
    async fn read(&self, target: &str) -> Option<(PathBuf, Cow<'static, [u8]>)> {
        match self {
            Self::Folder(folder) => {
                let (file, body) = read_file(folder, target).await?;
                Some((file, body.into()))
            }
            Self::Built(files) => {
                let file = file_for(Path::new(""), target)?;
                let (_, body) = files.iter().find(|(name, _)| Path::new(name) == file)?;
                Some((file, (*body).into()))
            }
        }
    }
}

/// The longest request head read.
const MAX_HEAD: usize = 16 * 1024;

/// Whether `peer` is shown the page: this machine only.
pub fn serves_page(peer: IpAddr) -> bool {
    peer.to_canonical().is_loopback()
}

/// The file under `page` a request for `target` asks for; `None` for one
/// that could name anything outside it.
pub fn file_for(page: &Path, target: &str) -> Option<PathBuf> {
    let path = target.split(['?', '#']).next()?;
    let path = path.strip_prefix('/')?;
    // Escapes are refused rather than decoded: the page's own files need none,
    // and a decoded `..` is how a path climbs out.
    if path.contains(['%', '\\', '\0']) {
        return None;
    }
    let mut file = page.to_path_buf();
    for component in Path::new(path).components() {
        match component {
            Component::Normal(part) => file.push(part),
            Component::CurDir => {}
            _ => return None,
        }
    }
    if file == page {
        file.push("index.html");
    }
    Some(file)
}

pub fn content_type(file: &Path) -> &'static str {
    match file.extension().and_then(|ext| ext.to_str()) {
        Some("html") => "text/html; charset=utf-8",
        Some("js" | "mjs") => "text/javascript; charset=utf-8",
        Some("css") => "text/css; charset=utf-8",
        Some("json" | "webmanifest") => "application/json",
        Some("wasm") => "application/wasm",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("ico") => "image/x-icon",
        Some("woff2") => "font/woff2",
        _ => "application/octet-stream",
    }
}

/// Reads a request's head, up to and with its blank line; `None` when the
/// connection ends first or the head is too long.
pub async fn read_head(stream: &mut TcpStream) -> io::Result<Option<Vec<u8>>> {
    let mut head = Vec::new();
    let mut chunk = [0; 1024];
    loop {
        let n = stream.read(&mut chunk).await?;
        if n == 0 {
            return Ok(None);
        }
        head.extend_from_slice(&chunk[..n]);
        if head.windows(4).any(|w| w == b"\r\n\r\n") {
            return Ok(Some(head));
        }
        if head.len() > MAX_HEAD {
            return Ok(None);
        }
    }
}

/// Whether the request asks to become a WebSocket.
pub fn is_upgrade(head: &[u8]) -> bool {
    String::from_utf8_lossy(head).lines().any(|line| {
        line.split_once(':').is_some_and(|(name, value)| {
            name.trim().eq_ignore_ascii_case("upgrade")
                && value.trim().eq_ignore_ascii_case("websocket")
        })
    })
}

/// Whether `target` asks for the page itself, rather than a part it loads.
fn opens_page(target: &str) -> bool {
    file_for(Path::new(""), target).is_some_and(|file| file == Path::new("index.html"))
}

/// Answers the request whose head is `head` with a file of `page`, and closes
/// the connection. Unless `open`, the page opens nowhere anew, while the
/// windows already showing it still get the parts they load as they go.
pub async fn answer(
    mut stream: TcpStream,
    head: &[u8],
    page: Option<&Page>,
    open: bool,
    peer: IpAddr,
) {
    let response = respond(head, page, open, peer).await;
    let _ = stream.write_all(&response).await;
    let _ = stream.shutdown().await;
}

async fn respond(head: &[u8], page: Option<&Page>, open: bool, peer: IpAddr) -> Vec<u8> {
    let (method, target) = request_line(head);
    let (method, target) = (method.as_str(), target.as_str());
    if method != "GET" && method != "HEAD" {
        return response(
            "405 Method Not Allowed",
            "text/plain; charset=utf-8",
            b"",
            method,
        );
    }
    if !serves_page(peer) {
        return response(
            "403 Forbidden",
            "text/plain; charset=utf-8",
            b"Adroit serves its page over HTTPS only: open the machine's address that \
              tailscale serve gives, or open the page on the machine itself.\n",
            method,
        );
    }
    let Some(page) = page else {
        return response(
            "404 Not Found",
            "text/plain; charset=utf-8",
            b"This server was built without a page to serve.\n",
            method,
        );
    };
    if !open && opens_page(target) {
        return response(
            "404 Not Found",
            "text/plain; charset=utf-8",
            b"This machine serves no page: turn on \"Serve the web page\" in its General \
              settings, from the desktop app.\n",
            method,
        );
    }
    match page.read(target).await {
        Some((file, body)) => response("200 OK", content_type(&file), &body, method),
        None => response(
            "404 Not Found",
            "text/plain; charset=utf-8",
            b"not found\n",
            method,
        ),
    }
}

/// Where the files of a web page tab's frame are, in the page and at the
/// frame's own origin: under a name no site is likely to use itself.
const FRAME_FILES: &str = "/site/";
const FRAME_PATH: &str = "/.adroit/";

/// `origin` as a browser writes the origin of a page, if it is one.
pub fn window_origin(origin: &str) -> Option<String> {
    let (scheme, host) = origin.split_once("://")?;
    let plain = |c: char| c.is_ascii_alphanumeric() || ".-:[]".contains(c);
    (matches!(scheme, "http" | "https") && !host.is_empty() && host.chars().all(plain))
        .then(|| origin.to_ascii_lowercase())
}

/// Answers a request for one of the fixed files that run a web page tab's
/// frame, which only the pages at `windows` may show, and for nothing else.
pub async fn answer_frame(
    mut stream: TcpStream,
    head: &[u8],
    page: Option<&Page>,
    windows: &BTreeSet<String>,
    peer: IpAddr,
) {
    let (method, target) = request_line(head);
    let file = target
        .strip_prefix(FRAME_PATH)
        .filter(|_| serves_page(peer) && matches!(method.as_str(), "GET" | "HEAD"));
    let read = match (page, file) {
        (Some(page), Some(file)) => page.read(&format!("{FRAME_FILES}{file}")).await,
        _ => None,
    };
    let response = match read {
        Some((file, body)) => {
            let shown = windows.iter().map(String::as_str).collect::<Vec<_>>();
            let shown = if shown.is_empty() {
                "'none'".into()
            } else {
                shown.join(" ")
            };
            let more = format!(
                "Content-Security-Policy: frame-ancestors {shown}\r\n\
                 Service-Worker-Allowed: /\r\nAccess-Control-Allow-Origin: *\r\n"
            );
            response_with("200 OK", content_type(&file), &more, &body, &method)
        }
        None => response(
            "404 Not Found",
            "text/plain; charset=utf-8",
            b"not found\n",
            &method,
        ),
    };
    let _ = stream.write_all(&response).await;
    let _ = stream.shutdown().await;
}

fn request_line(head: &[u8]) -> (String, String) {
    let head = String::from_utf8_lossy(head);
    let mut request = head.lines().next().unwrap_or_default().split(' ');
    let mut next = || request.next().unwrap_or_default().to_string();
    (next(), next())
}

async fn read_file(page: &Path, target: &str) -> Option<(PathBuf, Vec<u8>)> {
    let file = file_for(page, target)?;
    // Through links too, the file must be the page's.
    let page = tokio::fs::canonicalize(page).await.ok()?;
    let file = tokio::fs::canonicalize(&file).await.ok()?;
    if !file.starts_with(&page) || !tokio::fs::metadata(&file).await.ok()?.is_file() {
        return None;
    }
    let body = tokio::fs::read(&file).await.ok()?;
    Some((file, body))
}

fn response(status: &str, kind: &str, body: &[u8], method: &str) -> Vec<u8> {
    response_with(status, kind, "", body, method)
}

/// A response with `more` header lines, each with its end.
fn response_with(status: &str, kind: &str, more: &str, body: &[u8], method: &str) -> Vec<u8> {
    let mut response = format!(
        "HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\n\
         Cache-Control: no-cache\r\nX-Content-Type-Options: nosniff\r\n{more}\
         Connection: close\r\n\r\n",
        body.len()
    )
    .into_bytes();
    if method != "HEAD" {
        response.extend_from_slice(body);
    }
    response
}

/// A connection whose first bytes, already read, are read again first: the
/// head the WebSocket handshake needs to see.
pub struct Replayed {
    head: Vec<u8>,
    at: usize,
    stream: TcpStream,
}

impl Replayed {
    pub fn new(head: Vec<u8>, stream: TcpStream) -> Self {
        Self {
            head,
            at: 0,
            stream,
        }
    }
}

impl AsyncRead for Replayed {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        if self.at < self.head.len() {
            let n = buf.remaining().min(self.head.len() - self.at);
            let at = self.at;
            buf.put_slice(&self.head[at..at + n]);
            self.at += n;
            return Poll::Ready(Ok(()));
        }
        Pin::new(&mut self.stream).poll_read(cx, buf)
    }
}

impl AsyncWrite for Replayed {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        Pin::new(&mut self.stream).poll_write(cx, buf)
    }

    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_flush(cx)
    }

    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        Pin::new(&mut self.stream).poll_shutdown(cx)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_is_served_to_this_machine_and_to_what_proxies_on_it_only() {
        assert!(serves_page("127.0.0.1".parse().unwrap()));
        assert!(serves_page("::1".parse().unwrap()));
        assert!(!serves_page("192.168.1.20".parse().unwrap()));
        assert!(!serves_page("100.64.0.7".parse().unwrap()));
    }

    #[test]
    fn a_window_s_origin_holds_nothing_that_would_add_to_a_header() {
        for origin in [
            "https://studio.tail.ts.net",
            "http://127.0.0.1:7414",
            "http://[::1]:7414",
        ] {
            assert_eq!(window_origin(origin).as_deref(), Some(origin));
        }
        for other in [
            "null",
            "*",
            "https://",
            "https://a b",
            "https://a; x",
            "https://a\r\nX: y",
            "https://a/b",
            "data://a",
        ] {
            assert_eq!(window_origin(other), None, "{other}");
        }
    }

    #[test]
    fn a_path_names_a_file_under_the_page_only() {
        let page = Path::new("/page");
        assert_eq!(file_for(page, "/"), Some(page.join("index.html")));
        assert_eq!(file_for(page, "/app.js?v=1"), Some(page.join("app.js")));
        assert_eq!(
            file_for(page, "/assets/a.css"),
            Some(page.join("assets/a.css"))
        );
        for path in [
            "/../key",
            "/a/../../key",
            "/%2e%2e/key",
            "relative",
            "/a\\b",
            "/a\0b",
        ] {
            assert_eq!(file_for(page, path), None, "{path}");
        }
    }

    #[test]
    fn each_kind_of_file_is_served_as_what_it_is() {
        for (name, kind) in [
            ("index.html", "text/html; charset=utf-8"),
            ("app.js", "text/javascript; charset=utf-8"),
            ("a.css", "text/css; charset=utf-8"),
            ("link.wasm", "application/wasm"),
            ("icon.svg", "image/svg+xml"),
            ("font.woff2", "font/woff2"),
            ("data.bin", "application/octet-stream"),
        ] {
            assert_eq!(content_type(Path::new(name)), kind, "{name}");
        }
    }
}
