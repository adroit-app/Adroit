//! Read-only replay of a conversation whose host has ended.

use std::io;
use std::path::{Path, PathBuf};

use adroit_link::{MAX_MESSAGE, Stream};
use adroit_protocol::session::{Entry, Lines, SessionReply, SessionRequest, line};
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize)]
struct Metadata {
    hello: SessionReply,
    initialized: Value,
}

async fn opening(
    read: &mut impl AsyncFnMut(PathBuf) -> io::Result<Vec<u8>>,
    socket: &Path,
) -> io::Result<Option<Vec<u8>>> {
    match read(socket.with_extension("opening.json")).await {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

async fn snapshot_with(
    socket: &Path,
    mut read: impl AsyncFnMut(PathBuf) -> io::Result<Vec<u8>>,
) -> io::Result<(Metadata, Vec<u8>)> {
    for _ in 0..8 {
        let before = opening(&mut read, socket).await?;
        let metadata = read(socket.with_extension("host.json")).await?;
        let mut log = read(socket.with_extension("jsonl")).await?;
        let after = opening(&mut read, socket).await?;
        if before != after {
            continue;
        }
        if let Some(bytes) = after {
            let opening: adroit_protocol::session::host::Opening = serde_json::from_slice(&bytes)?;
            log.truncate(opening.visible_bytes(log.len()).map_err(io::Error::other)?);
        }
        return Ok((serde_json::from_slice(&metadata)?, log));
    }
    Err(io::Error::other(
        "the conversation changed while its archive was being read",
    ))
}

pub(crate) async fn replay(mut stream: Stream, socket: &Path) -> io::Result<()> {
    let snapshot = snapshot_with(socket, async |path| tokio::fs::read(path).await).await;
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::VecDeque;

    #[tokio::test]
    async fn an_archive_retries_if_the_opening_commits_while_its_log_is_being_read() {
        let opening = |committed| {
            serde_json::to_vec(&adroit_protocol::session::host::Opening {
                version: 1,
                anchor: 1,
                bytes: 10,
                last: 1,
                completed: 1,
                committed,
            })
            .unwrap()
        };
        let metadata = json!({"hello":{"op":"hello","acp":{"protocol":2,"sdk":"test"},"session":"native"},"initialized":{}}).to_string().into_bytes();
        let partial = b"partial startup snapshot".to_vec();
        let complete = b"complete startup snapshot".to_vec();
        let mut reads = VecDeque::from([
            ("s.opening.json", opening(None)),
            ("s.host.json", metadata.clone()),
            ("s.jsonl", partial),
            ("s.opening.json", opening(Some(3))),
            ("s.opening.json", opening(Some(3))),
            ("s.host.json", metadata),
            ("s.jsonl", complete.clone()),
            ("s.opening.json", opening(Some(3))),
        ]);
        let (_, log) = snapshot_with(Path::new("s.sock"), async |path| {
            let (expected, bytes) = reads.pop_front().expect("no extra reads");
            assert_eq!(path, std::path::PathBuf::from(expected));
            Ok(bytes)
        })
        .await
        .unwrap();
        assert_eq!(log, complete);
        assert!(reads.is_empty());
    }
}
