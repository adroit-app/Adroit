//! What the machine serves to itself, asked for a window elsewhere.

use std::io;
use std::net::{Ipv4Addr, Ipv6Addr};

use adroit_link::{CHUNK, Stream, StreamReceiver, StreamSender};
use adroit_protocol::site::{SiteReply, SiteRequest, SocketMessage};
use futures_util::{SinkExt, StreamExt, stream};
use http_body_util::{BodyExt, Empty, StreamBody, combinators::UnsyncBoxBody};
use hyper::body::{Bytes, Frame};
use hyper::client::conn::http1;
use hyper::header::{HeaderMap, HeaderName, HeaderValue};
use hyper_util::rt::TokioIo;
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::{CloseFrame, Message};

/// Answers one request to a site, until the answer ends or the client gives it up.
pub(crate) async fn answer(mut stream: Stream) {
    let Ok(Some(message)) = stream.recv().await else {
        return;
    };
    let Ok(request) = serde_json::from_slice::<SiteRequest>(&message) else {
        stream.reset("the request does not read");
        return;
    };
    let (sender, mut receiver) = stream.split();
    let answered = async {
        // Given up while it connects, it is asked for no more.
        let socket = connect(request.port)
            .await
            .map_err(|error| format!("nothing answers at port {}: {error}", request.port))?;
        let _ = socket.set_nodelay(true);
        if request.socket {
            carry(request, socket, &sender, &mut receiver).await
        } else {
            ask(request, socket, &sender, receiver).await
        }
    };
    if let Err(reason) = answered.await {
        sender.reset(reason);
    }
}

/// What listens for `localhost` may do so at either of its addresses.
async fn connect(port: u16) -> io::Result<TcpStream> {
    match TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await {
        Ok(socket) => Ok(socket),
        Err(error) => TcpStream::connect((Ipv6Addr::LOCALHOST, port))
            .await
            .map_err(|_| error),
    }
}

async fn ask(
    request: SiteRequest,
    socket: TcpStream,
    sender: &StreamSender,
    receiver: StreamReceiver,
) -> Result<(), String> {
    let (gone, given_up) = tokio::sync::oneshot::channel::<()>();
    let body: UnsyncBoxBody<Bytes, io::Error> = if request.body {
        StreamBody::new(stream::unfold(
            (receiver, Some(gone)),
            |(mut receiver, mut gone)| async move {
                gone.as_ref()?;
                match receiver.recv().await {
                    Ok(Some(piece)) if piece.is_empty() => {
                        tokio::spawn(until_given_up(receiver, gone.take()?));
                        None
                    }
                    Ok(Some(piece)) => {
                        Some((Ok(Frame::data(Bytes::from(piece))), (receiver, gone)))
                    }
                    _ => {
                        if let Some(gone) = gone.take() {
                            let _ = gone.send(());
                        }
                        let cut = io::Error::other("the request was given up");
                        Some((Err(cut), (receiver, gone)))
                    }
                }
            },
        ))
        .boxed_unsync()
    } else {
        tokio::spawn(until_given_up(receiver, gone));
        Empty::new().map_err(|never| match never {}).boxed_unsync()
    };
    let mut asked = hyper::Request::builder()
        .method(request.method.as_str())
        .uri(&request.target)
        .body(body)
        .map_err(|error| format!("the request cannot be made: {error}"))?;
    *asked.headers_mut() = headers(&request.headers)?;
    let (mut client, connection) = http1::handshake(TokioIo::new(socket)).await.map_err(told)?;
    let exchanged = async {
        let answer = client.send_request(asked).await.map_err(told)?;
        send_head(sender, answer.status().as_u16(), answer.headers()).await?;
        let mut body = answer.into_body();
        while let Some(frame) = body.frame().await {
            let Ok(data) = frame.map_err(told)?.into_data() else {
                continue;
            };
            for piece in data.chunks(CHUNK) {
                sender
                    .send(piece)
                    .await
                    .map_err(|error| error.to_string())?;
            }
        }
        Ok::<_, String>(())
    };
    tokio::pin!(exchanged);
    let mut connection = std::pin::pin!(connection);
    let mut connected = true;
    let mut heard = true;
    tokio::pin!(given_up);
    loop {
        tokio::select! {
            result = &mut exchanged => {
                result?;
                sender.finish();
                return Ok(());
            }
            // Its end is told by the answer it cuts, if any.
            _ = &mut connection, if connected => connected = false,
            // Left unsaid when the site answers without reading the whole body.
            said = &mut given_up, if heard => match said {
                Ok(()) => return Err("the request was given up".into()),
                Err(_) => heard = false,
            },
        }
    }
}

/// Tells `gone` once the client gives its request up, while that is waited for.
async fn until_given_up(mut receiver: StreamReceiver, mut gone: tokio::sync::oneshot::Sender<()>) {
    tokio::select! {
        () = gone.closed() => {}
        _ = receiver.recv() => {
            let _ = gone.send(());
        }
    }
}

/// Carries a WebSocket to the site until either end closes it.
async fn carry(
    request: SiteRequest,
    socket: TcpStream,
    sender: &StreamSender,
    receiver: &mut StreamReceiver,
) -> Result<(), String> {
    let mut asked = format!("ws://localhost:{}{}", request.port, request.target)
        .into_client_request()
        .map_err(told)?;
    for (name, value) in headers(&request.headers)?.iter() {
        asked.headers_mut().insert(name, value.clone());
    }
    let (mut socket, answer) = tokio::select! {
        made = tokio_tungstenite::client_async(asked, socket) => made.map_err(told)?,
        _ = receiver.recv() => return Err("the socket was given up".into()),
    };
    send_head(sender, answer.status().as_u16(), answer.headers()).await?;
    loop {
        tokio::select! {
            said = socket.next() => {
                let message = match said {
                    Some(Ok(Message::Text(text))) => SocketMessage::Text(text.to_string()),
                    Some(Ok(Message::Binary(bytes))) => SocketMessage::Binary(bytes.to_vec()),
                    Some(Ok(Message::Close(frame))) => {
                        let (code, reason) = frame
                            .map_or((1005, String::new()), |one| (one.code.into(), one.reason.to_string()));
                        let close = SocketMessage::Close { code, reason };
                        sender.send(close.encode()).await.map_err(told)?;
                        let _ = socket.flush().await;
                        break;
                    }
                    Some(Ok(_)) => continue,
                    Some(Err(error)) => return Err(told(error)),
                    None => return Err("the connection broke".into()),
                };
                sender.send(message.encode()).await.map_err(told)?;
            }
            asked = receiver.recv() => {
                let message = match asked {
                    Ok(Some(message)) => SocketMessage::decode(&message)
                        .ok_or("a message of the socket does not read")?,
                    _ => SocketMessage::Close { code: 1001, reason: String::new() },
                };
                match message {
                    SocketMessage::Text(text) => socket.send(Message::text(text)).await,
                    SocketMessage::Binary(bytes) => socket.send(Message::binary(bytes)).await,
                    SocketMessage::Close { code, reason } => {
                        let frame = (code != 1005).then(|| CloseFrame {
                            code: code.into(),
                            reason: reason.clone().into(),
                        });
                        let _ = socket.close(frame).await;
                        let close = SocketMessage::Close { code, reason };
                        let _ = sender.send(close.encode()).await;
                        break;
                    }
                }
                .map_err(told)?;
            }
        }
    }
    sender.finish();
    Ok(())
}

fn headers(given: &[(String, String)]) -> Result<HeaderMap, String> {
    let mut headers = HeaderMap::new();
    for (name, value) in given {
        let refused = || format!("the header {name} cannot be sent");
        headers.append(
            HeaderName::from_bytes(name.as_bytes()).map_err(|_| refused())?,
            HeaderValue::from_bytes(value.as_bytes()).map_err(|_| refused())?,
        );
    }
    Ok(headers)
}

async fn send_head(sender: &StreamSender, status: u16, headers: &HeaderMap) -> Result<(), String> {
    let reply = SiteReply {
        status,
        headers: headers
            .iter()
            .map(|(name, value)| {
                let value = String::from_utf8_lossy(value.as_bytes()).into_owned();
                (name.to_string(), value)
            })
            .collect(),
    };
    let reply = serde_json::to_vec(&reply).map_err(told)?;
    sender.send(reply).await.map_err(told)
}

/// `error` with what caused it, which the libraries' own words leave out.
fn told(error: impl std::error::Error) -> String {
    let mut said = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        said = format!("{said}: {cause}");
        source = cause.source();
    }
    said
}
