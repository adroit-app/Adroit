//! Read-only replay of a conversation whose host has ended.

use std::io;
use std::path::{Path, PathBuf};

use adroit_link::{MAX_MESSAGE, Stream};
use adroit_protocol::session::{Entry, SessionReply, SessionRequest, line};
use serde::Deserialize;
use serde_json::{Value, json};

/// Reads the tail of a parked conversation without starting its agent.
pub async fn logged(socket: &Path, count: u64) -> io::Result<Vec<Value>> {
    let (_, log) = snapshot_with(socket, async |path| tokio::fs::read(path).await).await?;
    let entries: Vec<Entry> = log
        .split_inclusive(|byte| *byte == b'\n')
        .take_while(|line| line.last() == Some(&b'\n'))
        .map(serde_json::from_slice)
        .collect::<Result<_, _>>()?;
    let last = entries.last().map_or(0, |entry| entry.seq);
    let from = last.saturating_sub(count).saturating_add(1);
    Ok(entries
        .into_iter()
        .filter(|entry| entry.seq >= from)
        .map(|entry| entry.acp)
        .collect())
}

#[derive(Deserialize)]
struct Metadata {
    hello: SessionReply,
    initialized: Value,
}

pub(crate) async fn sleeping_replies(
    socket: &Path,
    request: &SessionRequest,
    through: u64,
) -> io::Result<Vec<SessionReply>> {
    let (metadata, log) = snapshot_with(socket, async |path| tokio::fs::read(path).await).await?;
    let mut entries: Vec<Entry> = log
        .split_inclusive(|byte| *byte == b'\n')
        .take_while(|line| line.last() == Some(&b'\n'))
        .map(serde_json::from_slice)
        .collect::<Result<_, _>>()?;
    entries.retain(|entry| entry.seq <= through);
    let last = entries.last().map_or(0, |entry| entry.seq);
    Ok(match request {
        SessionRequest::Status => vec![SessionReply::Status {
            waiting: false,
            last,
            activity: None,
            standing: true,
        }],
        SessionRequest::Subscribe { from } => {
            let SessionReply::Hello { acp, session, .. } = metadata.hello else {
                return Err(io::Error::other("the saved handshake does not read"));
            };
            let mut replies = vec![SessionReply::Hello {
                acp,
                session,
                read_only: false,
                correspondence: false,
                requests: false,
                relays: false,
                notices: false,
                progress: false,
                asks: false,
            }];
            if let Some(first) = entries
                .first()
                .map(|entry| entry.seq)
                .filter(|first| *first > 1 && from < first)
            {
                replies.push(SessionReply::Truncated { first });
            }
            replies.extend(
                entries
                    .into_iter()
                    .filter(|entry| entry.seq >= *from)
                    .map(SessionReply::Entry),
            );
            replies.push(SessionReply::CaughtUp { last });
            replies
        }
        SessionRequest::Earlier { before, most } => {
            vec![adroit_protocol::session::earlier(&entries, *before, *most)]
        }
        SessionRequest::Standing { before } => {
            let SessionReply::Hello { session, .. } = &metadata.hello else {
                return Err(io::Error::other("the saved handshake does not read"));
            };
            vec![adroit_protocol::session::standing(
                &entries, session, *before,
            )]
        }
        SessionRequest::Acp { acp } if acp["method"] == "initialize" => acp
            .get("id")
            .map(|id| {
                vec![SessionReply::Acp {
                    acp: json!({"jsonrpc":"2.0", "id":id, "result":metadata.initialized}),
                }]
            })
            .unwrap_or_default(),
        _ => Vec::new(),
    })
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

pub(crate) async fn replay(stream: Stream, socket: &Path) -> io::Result<()> {
    replay_with(stream, socket, None).await
}

pub(crate) async fn replay_sleeping(
    stream: Stream,
    socket: &Path,
    sessions: &crate::sessions::Sessions,
) -> io::Result<()> {
    replay_with(stream, socket, Some(sessions)).await
}

async fn replay_with(
    mut stream: Stream,
    socket: &Path,
    sleeping: Option<&crate::sessions::Sessions>,
) -> io::Result<()> {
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
    let limit = match sleeping {
        Some(sessions) => sessions.entry_limit(
            socket
                .file_stem()
                .and_then(|id| id.to_str())
                .ok_or_else(|| io::Error::other("invalid session socket"))?,
        )?,
        None => 1 << 20,
    };
    let mut partial = Vec::new();
    let mut subscribed = false;
    loop {
        let message = if let Some(sessions) = sleeping {
            let id = socket
                .file_stem()
                .and_then(|id| id.to_str())
                .ok_or_else(|| io::Error::other("invalid session socket"))?;
            tokio::select! {
                message = stream.recv() => match message { Ok(Some(message)) => message, _ => break },
                result = sessions.wait_woken(id) => {
                    result?;
                    let from = if subscribed { Some(last.checked_add(1).ok_or_else(|| io::Error::other("the session log is exhausted"))?) } else { None };
                    let waking = crate::relay::managed::Wake { sessions, id: id.to_string(), socket: socket.to_path_buf(), subscribed };
                    let (host, max) = crate::relay::managed::wake_attach(&waking, from).await?;
                    return crate::relay::managed::relay_waking(stream, host, max, Some(crate::relay::managed::Wake { sessions, id: id.to_string(), socket: socket.to_path_buf(), subscribed }), partial).await;
                }
            }
        } else {
            match stream.recv().await {
                Ok(Some(message)) => message,
                _ => break,
            }
        };

        let mut pieces = message.split_inclusive(|byte| *byte == b'\n');
        while let Some(piece) = pieces.next() {
            if partial.len().saturating_add(piece.len()) > limit.saturating_add(1) {
                stream.reset("an archived session request is too large");
                return Ok(());
            }
            partial.extend_from_slice(piece);
            if piece.last() != Some(&b'\n') {
                continue;
            }
            let Ok(request) = serde_json::from_slice::<SessionRequest>(&partial) else {
                stream.reset("the session request does not read");
                return Ok(());
            };
            let bytes = std::mem::take(&mut partial);
            if let Some(sessions) = sleeping {
                let id = socket
                    .file_stem()
                    .and_then(|id| id.to_str())
                    .ok_or_else(|| io::Error::other("invalid session socket"))?;
                if matches!(request, SessionRequest::Stop) {
                    if let adroit_protocol::sessions::SessionsReply::Refused { reason } = sessions
                        .answer(adroit_protocol::sessions::SessionsRequest::Stop {
                            id: id.to_string(),
                        })
                        .await
                    {
                        return Err(io::Error::other(reason));
                    }
                    stream.finish();
                    return Ok(());
                }
                let mutating = matches!(
                    &request,
                    SessionRequest::Enqueue { .. } | SessionRequest::Deliver { .. }
                ) || matches!(&request, SessionRequest::Acp { acp } if acp["method"] != "initialize" && acp["method"] != "initialized");
                if mutating {
                    let from = if subscribed {
                        Some(
                            last.checked_add(1)
                                .ok_or_else(|| io::Error::other("the session log is exhausted"))?,
                        )
                    } else {
                        None
                    };
                    let waking = crate::relay::managed::Wake {
                        sessions,
                        id: id.to_string(),
                        socket: socket.to_path_buf(),
                        subscribed,
                    };
                    let (host, max) = crate::relay::managed::wake_attach(&waking, from).await?;
                    let mut initial = bytes;
                    for piece in pieces {
                        initial.extend_from_slice(piece);
                    }
                    return crate::relay::managed::relay_waking(
                        stream,
                        host,
                        max,
                        Some(crate::relay::managed::Wake {
                            sessions,
                            id: id.to_string(),
                            socket: socket.to_path_buf(),
                            subscribed,
                        }),
                        initial,
                    )
                    .await;
                }
            }
            match request {
                SessionRequest::Subscribe { from } => {
                    subscribed = true;
                    send(
                        &stream,
                        &SessionReply::Hello {
                            acp: acp.clone(),
                            session: session.clone(),
                            read_only: sleeping.is_none(),
                            correspondence: false,
                            requests: false,
                            relays: false,
                            notices: false,
                            progress: false,
                            asks: false,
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
                SessionRequest::Earlier { before, most } => {
                    send(
                        &stream,
                        &adroit_protocol::session::earlier(&entries, before, most),
                    )
                    .await?
                }
                SessionRequest::Standing { before } => {
                    send(
                        &stream,
                        &adroit_protocol::session::standing(&entries, &session, before),
                    )
                    .await?
                }
                SessionRequest::Status => {
                    send(
                        &stream,
                        &SessionReply::Status {
                            waiting: false,
                            last,
                            activity: None,
                            standing: true,
                        },
                    )
                    .await?
                }
                SessionRequest::Acp { acp } | SessionRequest::Enqueue { acp } => {
                    if let Some(id) = acp.get("id") {
                        let answer = if acp["method"] == "initialize" {
                            json!({"jsonrpc":"2.0", "id":id, "result":metadata.initialized})
                        } else {
                            json!({"jsonrpc":"2.0", "id":id, "error":{"code":-32000,"message":"the session is stopped; continue it to send a prompt"}})
                        };
                        send(&stream, &SessionReply::Acp { acp: answer }).await?;
                    }
                }
                SessionRequest::Deliver { id } => {
                    send(&stream, &SessionReply::Acp { acp: json!({"id":id,"error":{"code":-32000,"message":"the session is stopped; continue it to deliver correspondence"}}) }).await?;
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
