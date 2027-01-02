//! What a machine serves to itself, asked for over a link.

use std::path::Path;
use std::time::Duration;

use adroit_link::{Connection, Error, Identity, Stream, byte_stream, connect, local};
use adroit_protocol::site::{STREAM, SiteReply, SiteRequest, SocketMessage};
use adroit_server::environments::Opening;
use adroit_server::serve::{Config, listen, serve_on};
use futures_util::{SinkExt, StreamExt};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UnixStream};

async fn linked(state: &Path) -> Connection {
    let listening = listen(state).unwrap();
    let config = Config {
        default: Opening {
            default_profile: None,
            variables: None,
            profile_source: None,
            profile_settings: None,
            host: vec![],
            agents: Default::default(),
            max_entry: adroit_session_host::run::MAX_ENTRY,
            sessions_kept: Duration::ZERO,
            extensions: Vec::new(),
            keep_settings: None,
            keep_extensions: None,
            places: None,
            requests: None,
            scratch: None,
        },
        environments: None,
        state: state.to_path_buf(),
        terminal_host: vec![],
        link: Default::default(),
        tcp: None,
        announce: None,
        web: None,
        sites: None,
        tailscale: Vec::new(),
        page: None,
        service: false,
        installed: None,
    };
    tokio::spawn(serve_on(listening, config));
    let stream = UnixStream::connect(state.join(local::SOCKET_FILE))
        .await
        .unwrap();
    let (read, write) = byte_stream(stream);
    connect(
        read,
        write,
        &Identity::generate(),
        local::server_in(state).unwrap(),
    )
    .await
    .unwrap()
}

async fn soon<T>(future: impl Future<Output = T>) -> T {
    tokio::time::timeout(Duration::from_secs(10), future)
        .await
        .expect("in time")
}

struct Site {
    connection: Connection,
    listener: TcpListener,
    _state: tempfile::TempDir,
}

impl Site {
    async fn at(address: &str) -> Self {
        let dir = tempfile::tempdir().unwrap();
        Self {
            connection: linked(&dir.path().join("state")).await,
            listener: TcpListener::bind(address).await.unwrap(),
            _state: dir,
        }
    }

    fn port(&self) -> u16 {
        self.listener.local_addr().unwrap().port()
    }

    async fn ask(&self, request: SiteRequest) -> Stream {
        let stream = self.connection.open(STREAM).unwrap();
        stream
            .send(serde_json::to_vec(&request).unwrap())
            .await
            .unwrap();
        stream
    }

    fn get(&self, target: &str) -> SiteRequest {
        SiteRequest {
            port: self.port(),
            method: "GET".into(),
            target: target.into(),
            headers: vec![("host".into(), format!("localhost:{}", self.port()))],
            body: false,
            socket: false,
        }
    }

    async fn accept(&self) -> TcpStream {
        soon(self.listener.accept()).await.unwrap().0
    }
}

/// What arrives on `socket` up to and with `end`.
async fn read_to(socket: &mut TcpStream, end: &str) -> String {
    let mut read = Vec::new();
    while !read.ends_with(end.as_bytes()) {
        read.push(soon(socket.read_u8()).await.unwrap());
    }
    String::from_utf8(read).unwrap()
}

async fn reply(stream: &mut Stream) -> SiteReply {
    serde_json::from_slice(&soon(stream.recv()).await.unwrap().unwrap()).unwrap()
}

async fn answers_at(address: &str) {
    let site = Site::at(address).await;
    let mut stream = site.ask(site.get("/a?b=1")).await;
    let mut socket = site.accept().await;
    let head = read_to(&mut socket, "\r\n\r\n").await;
    assert!(head.starts_with("GET /a?b=1 HTTP/1.1\r\n"), "{head}");
    assert!(
        head.contains(&format!("host: localhost:{}", site.port())),
        "{head}"
    );
    socket
        .write_all(b"HTTP/1.1 201 Created\r\nSet-Cookie: a=1\r\nSet-Cookie: b=2\r\nTransfer-Encoding: chunked\r\n\r\n4\r\npage\r\n")
        .await
        .unwrap();
    let head = reply(&mut stream).await;
    assert_eq!(head.status, 201);
    let cookies: Vec<_> = head
        .headers
        .iter()
        .filter(|(name, _)| name == "set-cookie")
        .map(|(_, value)| value.as_str())
        .collect();
    assert_eq!(cookies, ["a=1", "b=2"]);
    // Told as it comes, before the answer has ended.
    assert_eq!(soon(stream.recv()).await.unwrap().unwrap(), b"page");
    socket.write_all(b"0\r\n\r\n").await.unwrap();
    assert!(soon(stream.recv()).await.unwrap().is_none());
}

#[tokio::test]
async fn what_is_served_to_the_machine_alone_answers_over_a_link() {
    answers_at("127.0.0.1:0").await;
}

#[tokio::test]
async fn what_listens_at_the_ipv6_loopback_alone_answers_too() {
    answers_at("[::1]:0").await;
}

#[tokio::test]
async fn a_request_s_body_arrives_whole() {
    let site = Site::at("127.0.0.1:0").await;
    let mut request = site.get("/form");
    request.method = "POST".into();
    request.headers.push(("content-length".into(), "6".into()));
    request.body = true;
    let mut stream = site.ask(request).await;
    for piece in ["pos", "ted", ""] {
        stream.send(piece).await.unwrap();
    }
    let mut socket = site.accept().await;
    let asked = read_to(&mut socket, "posted").await;
    assert!(asked.starts_with("POST /form HTTP/1.1\r\n"), "{asked}");
    socket
        .write_all(b"HTTP/1.1 204 No Content\r\n\r\n")
        .await
        .unwrap();
    assert_eq!(reply(&mut stream).await.status, 204);
    assert!(soon(stream.recv()).await.unwrap().is_none());
}

#[tokio::test]
async fn an_answer_cut_short_is_told_from_one_that_ended() {
    let site = Site::at("127.0.0.1:0").await;
    let mut stream = site.ask(site.get("/")).await;
    let mut socket = site.accept().await;
    read_to(&mut socket, "\r\n\r\n").await;
    socket
        .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nhalf")
        .await
        .unwrap();
    drop(socket);
    assert_eq!(reply(&mut stream).await.status, 200);
    assert_eq!(soon(stream.recv()).await.unwrap().unwrap(), b"half");
    assert!(matches!(soon(stream.recv()).await, Err(Error::Reset(_))));
}

#[tokio::test]
async fn a_request_given_up_ends_what_it_asked_for() {
    let site = Site::at("127.0.0.1:0").await;
    let mut stream = site.ask(site.get("/events")).await;
    let mut socket = site.accept().await;
    read_to(&mut socket, "\r\n\r\n").await;
    socket
        .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n")
        .await
        .unwrap();
    assert_eq!(reply(&mut stream).await.status, 200);
    stream.reset("closed");
    assert_eq!(soon(socket.read(&mut [0; 1])).await.unwrap_or(0), 0);
}

#[tokio::test]
async fn a_port_nothing_listens_at_is_told_so() {
    let mut site = Site::at("127.0.0.1:0").await;
    let request = site.get("/");
    site.listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut stream = site.ask(request.clone()).await;
    let Err(Error::Reset(reason)) = soon(stream.recv()).await else {
        panic!("reset")
    };
    let wanted = format!("nothing answers at port {}", request.port);
    assert!(reason.contains(&wanted), "{reason}");
}

#[tokio::test]
async fn a_web_socket_is_carried_each_way_until_either_end_closes_it() {
    let site = Site::at("127.0.0.1:0").await;
    let mut request = site.get("/ws");
    request.socket = true;
    let origin = format!("http://localhost:{}", site.port());
    request.headers.push(("origin".into(), origin.clone()));
    request
        .headers
        .push(("sec-websocket-protocol".into(), "vite-hmr".into()));
    let mut stream = site.ask(request).await;

    use tokio_tungstenite::tungstenite::{Message, handshake::server, http::HeaderValue};
    #[allow(clippy::result_large_err)]
    let accepted = |asked: &server::Request, mut answer: server::Response| {
        assert_eq!(asked.uri(), "/ws");
        assert_eq!(asked.headers()["origin"], origin);
        assert_eq!(asked.headers()["sec-websocket-protocol"], "vite-hmr");
        let protocol = HeaderValue::from_static("vite-hmr");
        answer
            .headers_mut()
            .insert("sec-websocket-protocol", protocol);
        Ok(answer)
    };
    let mut socket = tokio_tungstenite::accept_hdr_async(site.accept().await, accepted)
        .await
        .unwrap();
    let head = reply(&mut stream).await;
    assert_eq!(head.status, 101);
    assert!(
        head.headers
            .contains(&("sec-websocket-protocol".into(), "vite-hmr".into()))
    );

    for (message, arrives) in [
        (SocketMessage::Text("hi".into()), Message::text("hi")),
        (
            SocketMessage::Binary(vec![1, 2]),
            Message::binary(vec![1, 2]),
        ),
    ] {
        stream.send(message.encode()).await.unwrap();
        assert_eq!(soon(socket.next()).await.unwrap().unwrap(), arrives);
        socket.send(arrives).await.unwrap();
        let back = soon(stream.recv()).await.unwrap().unwrap();
        assert_eq!(SocketMessage::decode(&back), Some(message));
    }
    let close = SocketMessage::Close {
        code: 3001,
        reason: "done".into(),
    };
    stream.send(close.encode()).await.unwrap();
    let Message::Close(Some(closed)) = soon(socket.next()).await.unwrap().unwrap() else {
        panic!("closed")
    };
    assert_eq!((u16::from(closed.code), &*closed.reason), (3001, "done"));
}
