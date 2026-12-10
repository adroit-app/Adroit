//! The browser page, served on the port browsers link on.

use std::net::SocketAddr;
use std::path::Path;
use std::time::Duration;

use adroit_link::{Error, Identity, local, web_socket};
use adroit_server::serve::{Config, serve};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpStream;

async fn start(state: &Path, page: Option<&Path>) -> SocketAddr {
    let web = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let address = web.local_addr().unwrap();
    tokio::spawn(serve(Config {
        default_profile: None,
        profile_source: None,
        profile_settings: None,
        state: state.to_path_buf(),
        host: vec![],
        terminal_host: vec![],
        agents: Default::default(),
        max_entry: adroit_session_host::run::MAX_ENTRY,
        sessions_kept: std::time::Duration::from_secs(30 * 24 * 60 * 60),
        link: Default::default(),
        tcp: None,
        web: Some(web),
        page: page.map(Path::to_path_buf),
        extensions: Vec::new(),
        keep_settings: None,
        places: None,
        service: false,
        requests: None,
        scratch: Some(state.join("scratch")),
    }));
    for _ in 0..250 {
        if state.join(local::SOCKET_FILE).exists() {
            return address;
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

    let (head, _) = get(address, "/").await;

    assert!(head.starts_with("HTTP/1.1 404"), "{head}");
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
