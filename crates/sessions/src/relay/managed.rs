//! Delivery acknowledgments belong to the relay, outside the client's stream.

use std::collections::VecDeque;
use std::io;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use adroit_link::Stream;
use adroit_protocol::session::{SessionRequest, host, line};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::net::unix::OwnedWriteHalf;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

use super::PIECE;

/// Negotiates before any client input is sent. An older host closes or refuses
/// the probe; the caller reconnects and keeps its original byte relay.
pub(super) async fn attach(host: &mut UnixStream) -> io::Result<usize> {
    tokio::time::timeout(Duration::from_secs(1), async {
        host.write_all(&line(&host::Request::Attach {
            version: host::VERSION,
        })?)
        .await?;
        if host.read_u8().await? != host::CONTROL {
            return Err(io::Error::other("the host cannot acknowledge deliveries"));
        }
        let mut reply = Vec::new();
        loop {
            let byte = host.read_u8().await?;
            if byte == b'\n' {
                break;
            }
            reply.push(byte);
            if reply.len() > 1024 {
                return Err(io::Error::other("the host attachment is too large"));
            }
        }
        match serde_json::from_slice(&reply)? {
            host::Reply::Attached { version, max_entry } if version == host::VERSION => {
                usize::try_from(max_entry).map_err(io::Error::other)
            }
            _ => Err(io::Error::other("the host cannot acknowledge deliveries")),
        }
    })
    .await
    .map_err(io::Error::other)?
}

#[derive(Default)]
struct Pending {
    next: u64,
    // Retain the bytes until the host acknowledges them, ready for a handoff.
    messages: VecDeque<(u64, Arc<Vec<u8>>, OwnedSemaphorePermit)>,
}

struct Lines {
    partial: Vec<u8>,
    max: usize,
}
impl Lines {
    fn push_part(&mut self, part: &[u8]) -> io::Result<Option<Vec<u8>>> {
        let newline = part.last() == Some(&b'\n');
        let part = if newline {
            &part[..part.len() - 1]
        } else {
            part
        };
        if self.partial.len().saturating_add(part.len()) > self.max {
            return Err(io::Error::other("the session request is too large"));
        }
        self.partial.extend_from_slice(part);
        Ok(newline.then(|| std::mem::take(&mut self.partial)))
    }
}

async fn forward(
    bytes: &[u8],
    to_host: &mut OwnedWriteHalf,
    pending: &Mutex<Pending>,
    capacity: &Arc<Semaphore>,
    budget: usize,
) -> io::Result<()> {
    let request: SessionRequest = serde_json::from_slice(bytes)?;
    let delivery = {
        let mut pending = pending
            .lock()
            .map_err(|_| io::Error::other("the session delivery state is poisoned"))?;
        pending.next = pending
            .next
            .checked_add(1)
            .ok_or_else(|| io::Error::other("too many session deliveries"))?;
        pending.next
    };
    let bytes = Arc::new(line(&host::Request::Forward { delivery, request })?);
    if bytes.len() > budget {
        return Err(io::Error::other(
            "the session request exceeds the delivery budget",
        ));
    }
    let count = u32::try_from(bytes.len()).map_err(io::Error::other)?;
    let permit = capacity
        .clone()
        .acquire_many_owned(count)
        .await
        .map_err(io::Error::other)?;
    pending
        .lock()
        .map_err(|_| io::Error::other("the session delivery state is poisoned"))?
        .messages
        .push_back((delivery, bytes.clone(), permit));
    to_host.write_all(&bytes).await
}

pub(super) async fn relay(stream: Stream, socket: UnixStream, max: usize) -> io::Result<()> {
    let (from_host, mut to_host) = socket.into_split();
    let (to_client, mut from_client) = stream.split();
    let pending = Mutex::new(Pending::default());
    let limit = max.saturating_add(host::OVERHEAD).saturating_add(1);
    let budget = limit
        .saturating_mul(2)
        .min(u32::MAX as usize)
        .min(Semaphore::MAX_PERMITS);
    let capacity = Arc::new(Semaphore::new(budget));
    let up = async {
        let mut lines = Lines {
            partial: Vec::new(),
            max,
        };
        while let Some(message) = from_client.recv().await.map_err(io::Error::other)? {
            for part in message.split_inclusive(|byte| *byte == b'\n') {
                if let Some(bytes) = lines.push_part(part)? {
                    forward(&bytes, &mut to_host, &pending, &capacity, budget).await?;
                }
            }
        }
        if !lines.partial.is_empty() {
            forward(&lines.partial, &mut to_host, &pending, &capacity, budget).await?;
        }
        to_host.shutdown().await
    };
    let down = async {
        let mut from_host = BufReader::with_capacity(PIECE, from_host);
        loop {
            let available = from_host.fill_buf().await?;
            let Some(first) = available.first() else {
                break;
            };
            if *first == host::CONTROL {
                from_host.consume(1);
                let mut bytes = Vec::new();
                (&mut from_host)
                    .take(1025)
                    .read_until(b'\n', &mut bytes)
                    .await?;
                if bytes.len() > 1024 || bytes.last() != Some(&b'\n') {
                    return Err(io::Error::other(
                        "the session host control is too large or incomplete",
                    ));
                }
                match serde_json::from_slice::<host::Reply>(&bytes)? {
                    host::Reply::Accepted { delivery } => {
                        let accepted = pending
                            .lock()
                            .map_err(|_| {
                                io::Error::other("the session delivery state is poisoned")
                            })?
                            .messages
                            .pop_front();
                        if accepted.as_ref().map(|message| message.0) != Some(delivery) {
                            return Err(io::Error::other(
                                "the host acknowledged an unexpected delivery",
                            ));
                        }
                    }
                    _ => return Err(io::Error::other("unexpected session host control")),
                }
            } else {
                // Stream ordinary replies unchanged. Restoring a client ID or a
                // cached handshake can make one larger than any agent input.
                loop {
                    let bytes = from_host.fill_buf().await?;
                    if bytes.is_empty() {
                        break;
                    }
                    let end = bytes.iter().position(|byte| *byte == b'\n');
                    let count = end.map_or(bytes.len(), |at| at + 1);
                    to_client
                        .send(&bytes[..count])
                        .await
                        .map_err(io::Error::other)?;
                    from_host.consume(count);
                    if end.is_some() {
                        break;
                    }
                }
            }
        }
        to_client.finish();
        Ok::<_, io::Error>(())
    };
    tokio::pin!(up, down);
    let result = tokio::select! {
        result = &mut up => match result {Ok(()) => down.await, Err(error) => Err(error)},
        result = &mut down => result,
    };
    if let Err(error) = &result {
        to_client.reset(error.to_string());
    }
    result
}
