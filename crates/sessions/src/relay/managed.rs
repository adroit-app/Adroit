//! Delivery acknowledgments belong to the relay, outside the client's stream.

use std::collections::VecDeque;
use std::io;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use adroit_link::Stream;
use adroit_protocol::session::{SessionRequest, host, line};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;
use tokio::net::unix::OwnedWriteHalf;
use tokio::sync::{Mutex as AsyncMutex, Notify, OwnedSemaphorePermit, Semaphore, mpsc, watch};

use super::PIECE;

/// Negotiates before any client input is sent. An older host closes or refuses
/// the probe; the caller reconnects and keeps its original byte relay.
pub(super) async fn attach(host: &mut UnixStream) -> io::Result<usize> {
    attach_from(host, false, None).await
}

pub(crate) async fn attach_from(
    host: &mut UnixStream,
    handoff: bool,
    from: Option<u64>,
) -> io::Result<usize> {
    tokio::time::timeout(Duration::from_secs(1), async {
        host.write_all(&line(&host::Request::Attach {
            version: host::VERSION,
            fence: true,
            handoff,
            from,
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
            host::Reply::Attached {
                version,
                max_entry,
                handoff: supported,
                ..
            } if version == host::VERSION && (!handoff || supported) => {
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
    messages: VecDeque<(u64, Arc<Vec<u8>>, OwnedSemaphorePermit, bool)>,
}

enum Boundary {
    Fence(u64),
    Resume(u64),
    Parked(u64),
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Gate {
    Active,
    Paused(u64),
    Sleeping,
}

pub(crate) struct Wake<'a> {
    pub sessions: &'a crate::sessions::Sessions,
    pub id: String,
    pub socket: std::path::PathBuf,
    pub subscribed: bool,
}

pub(crate) async fn wake_attach(
    waking: &Wake<'_>,
    from: Option<u64>,
) -> io::Result<(UnixStream, usize)> {
    loop {
        waking
            .sessions
            .wake(&waking.id)
            .await
            .map_err(io::Error::other)?;
        let attached = async {
            let mut socket = UnixStream::connect(&waking.socket).await?;
            let max = attach_from(&mut socket, true, from).await?;
            Ok::<_, io::Error>((socket, max))
        }
        .await;
        match attached {
            Ok(attached) => return Ok(attached),
            Err(_) if waking.sessions.is_sleeping(&waking.id) => continue,
            Err(error) => return Err(error),
        }
    }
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
    to_host: &AsyncMutex<Option<OwnedWriteHalf>>,
    paused: &watch::Sender<Gate>,
    pending: &Mutex<Pending>,
    capacity: &Arc<Semaphore>,
    budget: usize,
    wake: &Notify,
) -> io::Result<()> {
    let request: SessionRequest = serde_json::from_slice(bytes)?;
    let subscribes = matches!(request, SessionRequest::Subscribe { .. });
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
        .push_back((delivery, bytes.clone(), permit, subscribes));
    writable(to_host, paused, wake)
        .await?
        .as_mut()
        .ok_or_else(|| io::Error::other("the host writer is unavailable"))?
        .write_all(&bytes)
        .await
}

async fn writable<'a>(
    writer: &'a AsyncMutex<Option<OwnedWriteHalf>>,
    paused: &watch::Sender<Gate>,
    wake: &Notify,
) -> io::Result<tokio::sync::MutexGuard<'a, Option<OwnedWriteHalf>>> {
    let mut state = paused.subscribe();
    loop {
        let phase = *state.borrow_and_update();
        if phase == Gate::Sleeping {
            wake.notify_one();
        }
        if phase == Gate::Active {
            let writer = writer.lock().await;
            if *paused.borrow() == Gate::Active && writer.is_some() {
                return Ok(writer);
            }
        }
        state.changed().await.map_err(io::Error::other)?;
    }
}

pub(super) async fn relay(stream: Stream, socket: UnixStream, max: usize) -> io::Result<()> {
    relay_waking(stream, socket, max, None, Vec::new()).await
}

pub(crate) async fn relay_waking(
    stream: Stream,
    socket: UnixStream,
    max: usize,
    waking: Option<Wake<'_>>,
    initial: Vec<u8>,
) -> io::Result<()> {
    let (from_host, to_host) = socket.into_split();
    let to_host = AsyncMutex::new(Some(to_host));
    let wake = Notify::new();
    let sleep_through = AtomicU64::new(0);
    let subscribed = AtomicBool::new(waking.as_ref().is_some_and(|wake| wake.subscribed));
    let input_ended = AtomicBool::new(false);
    let (paused, _) = watch::channel(Gate::Active);
    let (fence, mut boundaries) = mpsc::channel::<Boundary>(4);
    let (to_client, mut from_client) = stream.split();
    let closing = to_client.closing();
    let pending = Mutex::new(Pending::default());
    let client_output = AsyncMutex::new(());
    let limit = max.saturating_add(host::OVERHEAD).saturating_add(1);
    let budget = limit
        .saturating_mul(2)
        .min(u32::MAX as usize)
        .min(Semaphore::MAX_PERMITS);
    let capacity = Arc::new(Semaphore::new(budget));
    let input = async |bytes: &[u8]| -> io::Result<bool> {
        let request: SessionRequest = serde_json::from_slice(bytes)?;
        let cached = matches!(
            &request,
            SessionRequest::Status
                | SessionRequest::Earlier { .. }
                | SessionRequest::Standing { .. }
                | SessionRequest::Subscribe { .. }
                | SessionRequest::Stop
        ) || matches!(&request, SessionRequest::Acp { acp } if acp["method"] == "initialize" || acp["method"] == "initialized");
        if cached && let Some(waking) = waking.as_ref() {
            let mut phase = paused.subscribe();
            phase
                .wait_for(|gate| !matches!(gate, Gate::Paused(_)))
                .await
                .map_err(io::Error::other)?;
            if *phase.borrow() == Gate::Sleeping {
                if matches!(request, SessionRequest::Stop) {
                    match waking
                        .sessions
                        .answer(adroit_protocol::sessions::SessionsRequest::Stop {
                            id: waking.id.clone(),
                        })
                        .await
                    {
                        adroit_protocol::sessions::SessionsReply::Refused { reason } => {
                            return Err(io::Error::other(reason));
                        }
                        _ => {
                            input_ended.store(true, Ordering::Release);
                            wake.notify_one();
                            return Ok(true);
                        }
                    }
                }
                let _output = client_output.lock().await;
                if *paused.borrow() == Gate::Sleeping {
                    let replies = crate::archive::sleeping_replies(
                        &waking.socket,
                        &request,
                        sleep_through.load(Ordering::Acquire),
                    )
                    .await?;
                    for reply in replies {
                        for piece in line(&reply)?.chunks(PIECE) {
                            to_client.send(piece).await.map_err(io::Error::other)?;
                        }
                    }
                    if matches!(request, SessionRequest::Subscribe { .. }) {
                        subscribed.store(true, Ordering::Release);
                    }
                    return Ok(false);
                }
            }
        }
        forward(bytes, &to_host, &paused, &pending, &capacity, budget, &wake).await?;
        Ok(false)
    };
    let up = async {
        let mut lines = Lines {
            partial: Vec::new(),
            max,
        };
        let mut initial = (!initial.is_empty()).then_some(initial);
        loop {
            let message = match initial.take() {
                Some(message) => message,
                None => match from_client.recv().await.map_err(io::Error::other)? {
                    Some(message) => message,
                    None => break,
                },
            };
            for part in message.split_inclusive(|byte| *byte == b'\n') {
                if let Some(bytes) = lines.push_part(part)?
                    && input(&bytes).await?
                {
                    return Ok(());
                }
            }
        }
        if !lines.partial.is_empty() && input(&lines.partial).await? {
            return Ok(());
        }
        let mut writer = to_host.lock().await;
        input_ended.store(true, Ordering::Release);
        wake.notify_one();
        if let Some(writer) = writer.as_mut() {
            writer.shutdown().await?;
        }
        Ok::<_, io::Error>(())
    };
    let down = async {
        let mut active = None;
        let mut last_boundary = None;
        let mut parked: Option<(u64, u64)> = None;
        let mut from_host = BufReader::with_capacity(PIECE, from_host);
        loop {
            let available = from_host.fill_buf().await?;
            let Some(first) = available.first() else {
                let Some((_, last)) = parked.take() else {
                    break;
                };
                let Some(waking) = waking.as_ref() else {
                    return Err(io::Error::other("the relay cannot wake its host"));
                };
                {
                    let mut writer = to_host.lock().await;
                    *writer = None;
                    paused.send_replace(Gate::Sleeping);
                }
                if input_ended.load(Ordering::Acquire) {
                    break;
                }
                loop {
                    if input_ended.load(Ordering::Acquire)
                        || !pending
                            .lock()
                            .map_err(|_| {
                                io::Error::other("the session delivery state is poisoned")
                            })?
                            .messages
                            .is_empty()
                    {
                        break;
                    }
                    tokio::select! {
                        _ = wake.notified() => {},
                        result = waking.sessions.wait_woken(&waking.id) => { result?; break; },
                    }
                }
                if input_ended.load(Ordering::Acquire) {
                    break;
                }
                let _output = client_output.lock().await;
                let from = if subscribed.load(Ordering::Acquire) {
                    Some(
                        last.checked_add(1)
                            .ok_or_else(|| io::Error::other("the session log is exhausted"))?,
                    )
                } else {
                    None
                };
                let (socket, restored_max) = wake_attach(waking, from).await?;
                if restored_max != max {
                    return Err(io::Error::other(
                        "the restored host changed the request limit",
                    ));
                }
                let (reader, writer) = socket.into_split();
                *to_host.lock().await = Some(writer);
                from_host = BufReader::with_capacity(PIECE, reader);
                active = None;
                last_boundary = None;
                paused.send_replace(Gate::Active);
                continue;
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
                    host::Reply::Pause { epoch } => {
                        if active.is_some() || last_boundary.is_some_and(|last| epoch <= last) {
                            return Err(io::Error::other(
                                "the host paused an already fenced relay",
                            ));
                        }
                        active = Some(epoch);
                        last_boundary = Some(epoch);
                        paused.send_replace(Gate::Paused(epoch));
                        fence
                            .try_send(Boundary::Fence(epoch))
                            .map_err(io::Error::other)?;
                    }
                    host::Reply::Resume { epoch } => {
                        if active != Some(epoch) {
                            return Err(io::Error::other(
                                "the host resumed a different input boundary",
                            ));
                        }
                        active = None;
                        parked = None;
                        fence
                            .try_send(Boundary::Resume(epoch))
                            .map_err(io::Error::other)?;
                    }
                    host::Reply::Park {
                        epoch,
                        last,
                        accepted,
                    } => {
                        if waking.is_none() || active != Some(epoch) || parked.is_some() {
                            return Err(io::Error::other(
                                "the host parked a different input boundary",
                            ));
                        }
                        if pending
                            .lock()
                            .map_err(|_| {
                                io::Error::other("the session delivery state is poisoned")
                            })?
                            .messages
                            .front()
                            .is_some_and(|message| {
                                accepted.is_some_and(|accepted| message.0 <= accepted)
                            })
                        {
                            return Err(io::Error::other(
                                "the host parked before acknowledging its deliveries",
                            ));
                        }
                        sleep_through.store(last, Ordering::Release);
                        parked = Some((epoch, last));
                        fence
                            .try_send(Boundary::Parked(epoch))
                            .map_err(io::Error::other)?;
                    }
                    host::Reply::Accepted { delivery } => {
                        let accepted = pending
                            .lock()
                            .map_err(|_| {
                                io::Error::other("the session delivery state is poisoned")
                            })?
                            .messages
                            .pop_front();
                        if accepted.as_ref().is_some_and(|message| message.3) {
                            subscribed.store(true, Ordering::Release);
                        }
                        if accepted.as_ref().map(|message| message.0) != Some(delivery) {
                            return Err(io::Error::other(
                                "the host acknowledged an unexpected delivery",
                            ));
                        }
                    }
                    _ => return Err(io::Error::other("unexpected session host control")),
                }
            } else {
                let _output = client_output.lock().await;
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
    let fences = async {
        while let Some(boundary) = boundaries.recv().await {
            let mut writer = to_host.lock().await;
            // EOF is the final input boundary; replies may still be draining.
            if input_ended.load(Ordering::Acquire) {
                continue;
            }
            match boundary {
                Boundary::Fence(epoch) => {
                    writer
                        .as_mut()
                        .ok_or_else(|| io::Error::other("the host writer is unavailable"))?
                        .write_all(&line(&host::Request::Fence { epoch })?)
                        .await?
                }
                Boundary::Parked(epoch) => {
                    writer
                        .as_mut()
                        .ok_or_else(|| io::Error::other("the host writer is unavailable"))?
                        .write_all(&line(&host::Request::Parked { epoch })?)
                        .await?;
                }
                Boundary::Resume(epoch) => {
                    if *paused.borrow() == Gate::Paused(epoch) {
                        paused.send_replace(Gate::Active);
                    }
                }
            }
        }
        Ok::<_, io::Error>(())
    };
    tokio::pin!(up, down, fences, closing);
    let transfer = async {
        tokio::select! {
            result = &mut up => match result {Ok(()) => down.await, Err(error) => Err(error)},
            result = &mut down => result,
        }
    };
    let result = tokio::select! {
        result = transfer => result,
        result = fences => result,
        _ = closing => Err(io::Error::other("the client reset the session stream")),
    };
    if let Err(error) = &result {
        to_client.reset(error.to_string());
    }
    result
}
