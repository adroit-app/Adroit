//! Read-only replay of a conversation whose host has ended.

use std::io;
use std::path::Path;

use adroit_link::{MAX_MESSAGE, Stream};
use adroit_protocol::session::{Entry, Lines, SessionReply, SessionRequest, line};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct Metadata {
    hello: SessionReply,
    initialized: Value,
}

pub(crate) async fn replay(mut stream: Stream, socket: &Path) -> io::Result<()> {
    let snapshot = async {
        let metadata = tokio::fs::read(socket.with_extension("host.json")).await?;
        let metadata: Metadata = serde_json::from_slice(&metadata)?;
        let log = tokio::fs::read(socket.with_extension("jsonl")).await?;
        Ok::<_, io::Error>((metadata, log))
    }
    .await;
    let (metadata, log) = match snapshot {
        Ok(snapshot) => snapshot,
        Err(error) => {
            stream.reset("the session is not running and its conversation cannot be read");
            return Err(error);
        }
    };
    let SessionReply::Hello { acp, session, .. } = metadata.hello else {
        stream.reset("the session's saved handshake does not read");
        return Ok(());
    };
    let mut entries = Vec::new();
    for line in log.split_inclusive(|byte| *byte == b'\n') {
        let Some(line) = line.strip_suffix(b"\n") else {
            break;
        };
        let Ok(entry) = serde_json::from_slice::<Entry>(line) else {
            break;
        };
        entries.push(entry);
    }
    let last = entries.last().map_or(0, |entry| entry.seq);
    let mut lines = Lines::default();
    let mut pending = 0usize;
    while let Ok(Some(message)) = stream.recv().await {
        for byte in &message {
            pending += 1;
            if pending > 1 << 20 {
                stream.reset("an archived session request is too large");
                return Ok(());
            }
            if *byte == b'\n' {
                pending = 0;
            }
        }
        for bytes in lines.push(&message) {
            let Ok(request) = serde_json::from_slice::<SessionRequest>(&bytes) else {
                stream.reset("the session request does not read");
                return Ok(());
            };
            match request {
                SessionRequest::Subscribe { from } => {
                    send(
                        &stream,
                        &SessionReply::Hello {
                            acp: acp.clone(),
                            session: session.clone(),
                            read_only: true,
                        },
                    )
                    .await?;
                    if let Some(first) = entries
                        .first()
                        .map(|entry| entry.seq)
                        .filter(|first| *first > 1 && from < *first)
                    {
                        send(&stream, &SessionReply::Truncated { first }).await?;
                    }
                    for entry in entries.iter().filter(|entry| entry.seq >= from) {
                        send(&stream, &SessionReply::Entry(entry.clone())).await?;
                    }
                    send(&stream, &SessionReply::CaughtUp { last }).await?;
                }
                SessionRequest::Status => {
                    send(
                        &stream,
                        &SessionReply::Status {
                            waiting: false,
                            last,
                            activity: None,
                        },
                    )
                    .await?
                }
                SessionRequest::Acp { acp } => {
                    if let Some(id) = acp.get("id") {
                        let answer = if acp["method"] == "initialize" {
                            json!({"jsonrpc":"2.0", "id":id, "result":metadata.initialized})
                        } else {
                            json!({"jsonrpc":"2.0", "id":id, "error":{"code":-32000,"message":"the session is stopped; continue it to send a prompt"}})
                        };
                        send(&stream, &SessionReply::Acp { acp: answer }).await?;
                    }
                }
                SessionRequest::Stop => {
                    stream.finish();
                    return Ok(());
                }
            }
        }
    }
    stream.finish();
    Ok(())
}

async fn send(stream: &Stream, reply: &SessionReply) -> io::Result<()> {
    for piece in line(reply)?.chunks(MAX_MESSAGE) {
        stream
            .send(piece.to_vec())
            .await
            .map_err(io::Error::other)?;
    }
    Ok(())
}
