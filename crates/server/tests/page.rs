//! The browser page, served on the port browsers link on.

use std::net::SocketAddr;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use adroit_link::{Error, Identity, local, web_socket};
use adroit_protocol::extension::{MachineChange, MachineSettings, PickerSettings, ThemeFile};
use adroit_server::environments::Opening;
use adroit_server::page::Page;
use adroit_server::serve::{Config, serve};
use adroit_server::settings::KeepSettings;
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

/// The machine's settings, of which only whether the page is served matters.
#[derive(Default)]
struct Serving(AtomicBool);

impl KeepSettings for Serving {
    fn keep(&self, _: &str, _: &str, _: &Value) -> Result<(), String> {
        unreachable!()
    }

    fn machine(&self) -> Result<MachineSettings, String> {
        Ok(MachineSettings {
            keep_awake: false,
            scratch_dir: String::new(),
            picker: PickerSettings {
                ghq: false,
                roots: Vec::new(),
            },
            shell: Default::default(),
            neovim: Default::default(),
            serve_page: self.0.load(Ordering::SeqCst),
            sites_address: String::new(),
            announce: false,
            delegation: Default::default(),
        })
    }

    fn keep_machine(&self, _: &MachineChange) -> Result<(), String> {
        unreachable!()
    }

    fn themes(&self) -> Result<(String, Vec<ThemeFile>), String> {
        unreachable!()
    }
}

async fn start(state: &Path, page: Option<&Path>) -> SocketAddr {
    let page = page.map(|page| Page::Folder(page.to_path_buf()));
    start_with(state, page, None).await
}

async fn start_with(
    state: &Path,
    page: Option<Page>,
    keep_settings: Option<Arc<dyn KeepSettings>>,
) -> SocketAddr {
    start_both(state, page, keep_settings).await.0
}

/// Starts a server, and tells where it serves the page and the frames of web page tabs.
async fn start_both(
    state: &Path,
    page: Option<Page>,
    keep_settings: Option<Arc<dyn KeepSettings>>,
) -> (SocketAddr, SocketAddr) {
    let sites = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let frames = sites.local_addr().unwrap();
    let web = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = web.local_addr().unwrap();
    tokio::spawn(serve(Config {
        default: Opening {
            default_profile: None,
            variables: None,
            profile_source: None,
            profile_settings: None,
            host: vec![],
            agents: Default::default(),
            max_entry: adroit_session_host::run::MAX_ENTRY,
            sessions_kept: std::time::Duration::from_secs(30 * 24 * 60 * 60),
            extensions: Vec::new(),
            keep_settings,
            keep_extensions: None,
            places: None,
            requests: None,
            scratch: Some(state.join("scratch")),
        },
        environments: None,
        state: state.to_path_buf(),
        terminal_host: vec![],
        link: Default::default(),
        tcp: None,
        announce: None,
        web: Some(web),
        sites: Some(sites),
        tailscale: Vec::new(),
        page,
        service: false,
        installed: None,
    }));
    for _ in 0..250 {
        if state.join(local::SOCKET_FILE).exists() {
            return (address, frames);
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the server never listened");
}

/// The response to a request for `path`: its head and its body.
async fn get(address: SocketAddr, path: &str) -> (String, Vec<u8>) {
    let mut stream = TcpStream::connect(address).await.unwrap();
    stream
        .write_all(
            format!("GET {path} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n")
                .as_bytes(),
        )
        .await
        .unwrap();
    let mut response = Vec::new();
    tokio::time::timeout(Duration::from_secs(5), stream.read_to_end(&mut response))
        .await
        .unwrap()
        .unwrap();
    let split = response.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    (
        String::from_utf8(response[..split].to_vec()).unwrap(),
        response[split + 4..].to_vec(),
    )
}

fn page(dir: &Path) -> std::path::PathBuf {
    let page = dir.join("page");
    std::fs::create_dir_all(page.join("assets")).unwrap();
    std::fs::write(
        page.join("index.html"),
        "<!doctype html><title>Adroit</title>",
    )
    .unwrap();
    std::fs::write(page.join("assets").join("app.js"), "console.log(1)").unwrap();
    std::fs::write(dir.join("secret"), "key").unwrap();
    page
}

#[tokio::test]
async fn the_page_is_served_from_its_folder() {
    let dir = tempfile::tempdir().unwrap();
    let page = page(dir.path());
    let address = start(&dir.path().join("state"), Some(&page)).await;

    let (head, body) = get(address, "/").await;
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    assert!(head.contains("text/html"), "{head}");
    assert_eq!(body, b"<!doctype html><title>Adroit</title>");

    let (head, body) = get(address, "/assets/app.js").await;
    assert!(head.contains("text/javascript"), "{head}");
    assert_eq!(body, b"console.log(1)");
}

#[tokio::test]
async fn nothing_outside_the_page_or_missing_from_it_is_served() {
    let dir = tempfile::tempdir().unwrap();
    let page = page(dir.path());
    let address = start(&dir.path().join("state"), Some(&page)).await;

    for path in ["/../secret", "/missing.js", "/assets"] {
        let (head, body) = get(address, path).await;
        assert!(head.starts_with("HTTP/1.1 404"), "{path}: {head}");
        assert!(!body.windows(3).any(|w| w == b"key"), "{path}");
    }
}

#[tokio::test]
async fn with_no_page_a_request_is_told_so() {
    let dir = tempfile::tempdir().unwrap();
    let address = start(&dir.path().join("state"), None).await;

    let (head, body) = get(address, "/").await;

    assert!(head.starts_with("HTTP/1.1 404"), "{head}");
    // No switch would help, so none is named.
    assert!(!String::from_utf8(body).unwrap().contains("settings"));
}

#[tokio::test]
async fn a_browser_still_links_on_the_port_the_page_is_served_on() {
    let dir = tempfile::tempdir().unwrap();
    let page = page(dir.path());
    let state = dir.path().join("state");
    let address = start(&state, Some(&page)).await;

    let (socket, _) = tokio_tungstenite::connect_async(format!("ws://{address}"))
        .await
        .unwrap();
    let (read, write) = web_socket(socket);
    let linked = adroit_link::connect(
        read,
        write,
        &Identity::generate(),
        local::server_in(&state).unwrap(),
    )
    .await;

    // Not paired, so refused: but by the link, after its handshake.
    assert!(matches!(linked, Err(Error::Refused(_))));
}

#[tokio::test]
async fn the_built_page_is_served_while_the_settings_say_so_without_a_restart() {
    const BUILT: Page = Page::Built(&[
        ("assets/app.js", b"built script"),
        ("index.html", b"built page"),
    ]);
    let dir = tempfile::tempdir().unwrap();
    let settings = Arc::new(Serving::default());
    let state = dir.path().join("state");
    let address = start_with(&state, Some(BUILT), Some(settings.clone())).await;

    let (off, _) = get(address, "/").await;
    settings.0.store(true, Ordering::SeqCst);
    let (on, page) = get(address, "/").await;
    let (_, script) = get(address, "/assets/app.js?v=1").await;
    let (missing, _) = get(address, "/assets/none.js").await;
    settings.0.store(false, Ordering::SeqCst);
    let (off_again, _) = get(address, "/index.html").await;
    let (late, _) = get(address, "/assets/app.js").await;

    assert!(off.starts_with("HTTP/1.1 404"), "{off}");
    assert!(on.starts_with("HTTP/1.1 200"), "{on}");
    assert!(on.contains("text/html"), "{on}");
    assert_eq!(page, b"built page");
    assert_eq!(script, b"built script");
    assert!(missing.starts_with("HTTP/1.1 404"), "{missing}");
    assert!(off_again.starts_with("HTTP/1.1 404"), "{off_again}");
    // A window already open loads parts of the page only as it needs them.
    assert!(late.starts_with("HTTP/1.1 200"), "{late}");
}

#[tokio::test]
async fn a_folder_named_to_the_server_is_served_whatever_the_settings_say() {
    let dir = tempfile::tempdir().unwrap();
    let page = page(dir.path());
    let state = dir.path().join("state");
    let off: Arc<Serving> = Arc::default();
    let address = start_with(&state, Some(Page::Folder(page)), Some(off)).await;

    let (head, _) = get(address, "/").await;

    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
}

#[tokio::test]
async fn the_frames_of_web_page_tabs_are_served_apart_to_the_windows_that_asked_alone() {
    let dir = tempfile::tempdir().unwrap();
    let page = page(dir.path());
    std::fs::create_dir(page.join("site")).unwrap();
    std::fs::write(page.join("site").join("worker.js"), "work()").unwrap();
    let state = dir.path().join("state");
    let (_, frames) = start_both(&state, Some(Page::Folder(page)), None).await;

    let (head, body) = get(frames, "/.adroit/worker.js").await;
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    assert!(head.contains("Service-Worker-Allowed: /"), "{head}");
    assert!(head.contains("frame-ancestors 'none'"), "{head}");
    assert_eq!(body, b"work()");
    for other in [
        "/",
        "/index.html",
        "/site/worker.js",
        "/.adroit/../index.html",
        "/.adroit/none.js",
    ] {
        let (head, _) = get(frames, other).await;
        assert!(head.starts_with("HTTP/1.1 404"), "{other}: {head}");
    }

    let stream = tokio::net::UnixStream::connect(state.join(local::SOCKET_FILE))
        .await
        .unwrap();
    let (read, write) = adroit_link::byte_stream(stream);
    let server = local::server_in(&state).unwrap();
    let link = adroit_link::connect(read, write, &Identity::generate(), server)
        .await
        .unwrap();
    let mut asked = link.open("server").unwrap();
    asked
        .send(br#"{"op":"sites","origin":"https://studio.example"}"#)
        .await
        .unwrap();
    let reply: Value = serde_json::from_slice(&asked.recv().await.unwrap().unwrap()).unwrap();
    assert_eq!(
        reply,
        serde_json::json!({"op": "sites", "port": frames.port()})
    );
    let (head, _) = get(frames, "/.adroit/worker.js").await;
    assert!(
        head.contains("frame-ancestors https://studio.example\r\n"),
        "{head}"
    );
}
