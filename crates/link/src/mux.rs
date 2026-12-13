//! Many named streams over one encrypted channel.
//!
//! Either side opens a stream under a name the other side knows it by
//! (`control`, `session/<id>`, …) and sends whole messages on it. A message
//! longer than one encrypted message is sent in fragments, and each stream
//! has its own window of bytes the sender may have in flight, so a stream
//! whose reader falls behind holds up no other.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, Weak};

use tokio::sync::{Notify, mpsc};

use crate::{Error, Fingerprint, MAX_PLAIN, Secure, WireRead, WireWrite};

/// The longest message a stream carries.
pub const MAX_MESSAGE: usize = 16 << 20;

/// What a sender may have in flight on a stream before its reader takes it,
/// counted as each data frame's fragment and one more. A whole message fits,
/// with its frames, so a message is never stuck halfway.
pub const WINDOW: u32 = (MAX_MESSAGE + (1 << 20)) as u32;

/// The streams the other side may have open at once.
pub const MAX_STREAMS: usize = 64;

/// How long a closed link waits for the peer to take what was queued.
pub const CLOSING: std::time::Duration = std::time::Duration::from_secs(5);

/// The longest name a stream is opened under, in bytes.
pub const MAX_NAME: usize = 1024;

/// What a connection holds for a peer that is slow to read.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    /// The most bytes queued for the peer before a send waits for the peer
    /// to read. Frames the connection sends of its own, in answer to the
    /// peer's, never wait; once twice this is queued the peer is reading
    /// nothing, and the link is closed.
    pub queued: usize,
}

impl Default for Limits {
    /// Room for half a second of a fast link, and for a message's worth of
    /// fragments to go out back to back.
    fn default() -> Self {
        Self { queued: 8 << 20 }
    }
}

/// The bytes queued for the peer, as the senders and the writer count them.
struct Queue {
    bytes: AtomicUsize,
    limits: Limits,
    /// Told once twice the limit is queued.
    overflowed: Notify,
}

impl Queue {
    /// Whether `more` bytes of data may be queued: within the limit, or
    /// alone, so a limit under one fragment still lets data through.
    fn takes(&self, more: usize) -> bool {
        let queued = self.bytes.load(Ordering::Acquire);
        queued == 0 || queued + more <= self.limits.queued
    }

    /// Past this the peer is reading nothing: twice the limit, and never
    /// under what data alone may queue.
    fn overflow(&self) -> usize {
        self.limits.queued.max(MAX_PLAIN).saturating_mul(2)
    }
}

const OPEN: u8 = 1;
const DATA: u8 = 2;
const END: u8 = 3;
const RESET: u8 = 4;
const CREDIT: u8 = 5;

/// A data frame's flag: the message ends with this fragment.
const LAST: u8 = 1;

const HEADER: usize = 5;
const FRAGMENT: usize = MAX_PLAIN - HEADER - 1;

/// One encrypted message of the multiplexed channel.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Frame {
    /// The sender opens stream `id` under `name`.
    Open { id: u32, name: String },
    /// A fragment of a message; `last` ends the message.
    Data { id: u32, last: bool, bytes: Vec<u8> },
    /// The sender sends nothing more on the stream.
    End { id: u32 },
    /// The sender gives the stream up in both directions.
    Reset { id: u32, reason: String },
    /// The receiver took `credit` more bytes, which the sender may send again.
    Credit { id: u32, credit: u32 },
}

impl Frame {
    pub fn encode(&self) -> Vec<u8> {
        let (kind, id) = match self {
            Self::Open { id, .. } => (OPEN, id),
            Self::Data { id, .. } => (DATA, id),
            Self::End { id } => (END, id),
            Self::Reset { id, .. } => (RESET, id),
            Self::Credit { id, .. } => (CREDIT, id),
        };
        let mut out = vec![kind];
        out.extend_from_slice(&id.to_be_bytes());
        match self {
            Self::Open { name, .. } => out.extend_from_slice(name.as_bytes()),
            Self::Data { last, bytes, .. } => {
                out.push(if *last { LAST } else { 0 });
                out.extend_from_slice(bytes);
            }
            Self::End { .. } => {}
            Self::Reset { reason, .. } => out.extend_from_slice(reason.as_bytes()),
            Self::Credit { credit, .. } => out.extend_from_slice(&credit.to_be_bytes()),
        }
        out
    }

    pub fn decode(bytes: &[u8]) -> Result<Self, Error> {
        if bytes.len() < HEADER {
            return Err(Error::Protocol("a frame is shorter than its header"));
        }
        let id = u32::from_be_bytes(bytes[1..HEADER].try_into().unwrap());
        if id == 0 {
            return Err(Error::Protocol("stream 0 is never opened"));
        }
        let rest = &bytes[HEADER..];
        let text = |rest: &[u8]| {
            String::from_utf8(rest.to_vec()).map_err(|_| Error::Protocol("a name is not UTF-8"))
        };
        match bytes[0] {
            OPEN => {
                if rest.is_empty() || rest.len() > MAX_NAME {
                    return Err(Error::Protocol("a stream's name is empty or too long"));
                }
                Ok(Self::Open {
                    id,
                    name: text(rest)?,
                })
            }
            DATA => match rest.split_first() {
                Some((&flags, bytes)) if flags & !LAST == 0 => Ok(Self::Data {
                    id,
                    last: flags & LAST != 0,
                    bytes: bytes.to_vec(),
                }),
                _ => Err(Error::Protocol("a data frame's flags do not read")),
            },
            END if rest.is_empty() => Ok(Self::End { id }),
            RESET => Ok(Self::Reset {
                id,
                reason: text(rest)?,
            }),
            CREDIT if rest.len() == 4 => Ok(Self::Credit {
                id,
                credit: u32::from_be_bytes(rest.try_into().unwrap()),
            }),
            _ => Err(Error::Protocol("a frame of no known kind")),
        }
    }
}

/// Which side of the link this is: the client opens odd-numbered streams and
/// the server even-numbered ones, so both can open at once.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Role {
    Client,
    Server,
}

impl Role {
    fn first_id(self) -> u32 {
        match self {
            Self::Client => 1,
            Self::Server => 2,
        }
    }

    fn opened_by_peer(self, id: u32) -> bool {
        (id % 2 == 1) == (self == Self::Server)
    }
}

/// What a data frame takes from a stream's window: its fragment, and one more
/// so that frames with empty fragments are bounded too.
fn cost(fragment: usize) -> u64 {
    fragment as u64 + 1
}

enum Inbound {
    /// A whole message, and what its frames took from the window.
    Message(Vec<u8>, u64),
    End,
    Reset(String),
}

struct Entry {
    /// What this side may still send.
    credit: u64,
    /// What the peer sent that this side has not given back.
    owed: u64,
    partial: Vec<u8>,
    partial_cost: u64,
    /// `None` once the receiver is gone: what arrives is given back unread.
    inbound: Option<mpsc::UnboundedSender<Inbound>>,
    sent_end: bool,
    got_end: bool,
}

impl Entry {
    fn new(inbound: mpsc::UnboundedSender<Inbound>) -> Self {
        Self {
            credit: u64::from(WINDOW),
            owed: 0,
            partial: Vec::new(),
            partial_cost: 0,
            inbound: Some(inbound),
            sent_end: false,
            got_end: false,
        }
    }

    fn done(&self) -> bool {
        self.sent_end && self.got_end
    }
}

struct State {
    streams: HashMap<u32, Entry>,
    next_id: u32,
    /// Streams the peer opened that wait for [`Connection::accept`].
    unaccepted: usize,
    /// The last id the peer opened; it opens only higher ones.
    peer_last: u32,
    closed: Option<String>,
}

struct Shared {
    role: Role,
    remote: Fingerprint,
    state: Mutex<State>,
    /// Woken when credit arrives, a stream ends or is reset, or the link
    /// closes.
    wake: Notify,
    out: mpsc::UnboundedSender<Outbound>,
    queue: Arc<Queue>,
    /// Set once the link closes, so the reader stops and lets the transport
    /// go even while the connection is held.
    stop: tokio::sync::watch::Sender<bool>,
    incoming: mpsc::UnboundedSender<Stream>,
}

enum Outbound {
    /// A frame, encoded.
    Frame(Vec<u8>),
    Close,
}

impl Shared {
    /// Queues `frame`. Called with the state locked wherever the order of a
    /// stream's frames matters, so data never follows the stream's end.
    fn send(&self, frame: Frame) {
        let frame = frame.encode();
        let queued = self.queue.bytes.fetch_add(frame.len(), Ordering::AcqRel) + frame.len();
        if queued > self.queue.overflow() {
            self.queue.overflowed.notify_one();
        }
        let _ = self.out.send(Outbound::Frame(frame));
    }

    fn close(&self, reason: impl Into<String>) {
        let mut state = self.state.lock().unwrap();
        if state.closed.is_none() {
            state.closed = Some(reason.into());
        }
        for entry in state.streams.values_mut() {
            entry.inbound = None;
        }
        drop(state);
        self.wake.notify_waiters();
        let _ = self.out.send(Outbound::Close);
        self.stop.send_replace(true);
    }

    async fn closed(&self) -> String {
        loop {
            let notified = self.wake.notified();
            if let Some(reason) = &self.state.lock().unwrap().closed {
                return reason.clone();
            }
            notified.await;
        }
    }

    fn stream(self: &Arc<Self>, state: &mut State, id: u32, name: String) -> Stream {
        let (inbound, rx) = mpsc::unbounded_channel();
        state.streams.insert(id, Entry::new(inbound));
        Stream {
            name,
            sender: StreamSender {
                inner: Arc::new(SenderInner {
                    id,
                    shared: self.clone(),
                    order: tokio::sync::Mutex::new(()),
                }),
            },
            receiver: StreamReceiver {
                id,
                shared: self.clone(),
                inbound: rx,
            },
        }
    }

    fn give_back(&self, id: u32, cost: u64) {
        if cost == 0 {
            return;
        }
        if let Some(entry) = self.state.lock().unwrap().streams.get_mut(&id) {
            entry.owed = entry.owed.saturating_sub(cost);
        }
        self.send(Frame::Credit {
            id,
            credit: cost as u32,
        });
    }

    fn handle(self: &Arc<Self>, frame: Frame) -> Result<(), Error> {
        match frame {
            Frame::Open { id, name } => {
                let mut state = self.state.lock().unwrap();
                if !self.role.opened_by_peer(id) || id <= state.peer_last {
                    return Err(Error::Protocol(
                        "the peer opened an id that is not its next",
                    ));
                }
                state.peer_last = id;
                let open = state
                    .streams
                    .keys()
                    .filter(|id| self.role.opened_by_peer(**id))
                    .count();
                // Streams waiting to be accepted count too, even once reset,
                // since each still holds what arrived on it.
                if open >= MAX_STREAMS || state.unaccepted >= MAX_STREAMS {
                    self.send(Frame::Reset {
                        id,
                        reason: "too many streams".into(),
                    });
                    return Ok(());
                }
                let stream = self.stream(&mut state, id, name);
                state.unaccepted += 1;
                drop(state);
                // With nobody taking streams, dropping the stream ends it.
                let _ = self.incoming.send(stream);
            }
            Frame::Data { id, last, bytes } => {
                let mut state = self.state.lock().unwrap();
                let Some(entry) = state.streams.get_mut(&id) else {
                    return Ok(());
                };
                if entry.got_end {
                    return Err(Error::Protocol("data after a stream's end"));
                }
                let cost = cost(bytes.len());
                entry.owed += cost;
                if entry.owed > u64::from(WINDOW) {
                    return Err(Error::Protocol("the peer sent beyond its window"));
                }
                let Some(inbound) = &entry.inbound else {
                    drop(state);
                    self.give_back(id, cost);
                    return Ok(());
                };
                if entry.partial.len() + bytes.len() > MAX_MESSAGE {
                    return Err(Error::Protocol("a message longer than a stream carries"));
                }
                entry.partial.extend_from_slice(&bytes);
                entry.partial_cost += cost;
                if last {
                    let message = std::mem::take(&mut entry.partial);
                    let cost = std::mem::take(&mut entry.partial_cost);
                    let _ = inbound.send(Inbound::Message(message, cost));
                }
            }
            Frame::End { id } => {
                let mut state = self.state.lock().unwrap();
                let Some(entry) = state.streams.get_mut(&id) else {
                    return Ok(());
                };
                entry.got_end = true;
                // A message the peer left halfway is given back unread.
                entry.partial.clear();
                let unread = std::mem::take(&mut entry.partial_cost);
                if let Some(inbound) = entry.inbound.take() {
                    let _ = inbound.send(Inbound::End);
                }
                if entry.done() {
                    state.streams.remove(&id);
                }
                drop(state);
                self.give_back(id, unread);
            }
            Frame::Reset { id, reason } => {
                let removed = self.state.lock().unwrap().streams.remove(&id);
                if let Some(inbound) = removed.and_then(|entry| entry.inbound) {
                    let _ = inbound.send(Inbound::Reset(reason));
                }
                self.wake.notify_waiters();
            }
            Frame::Credit { id, credit } => {
                let mut state = self.state.lock().unwrap();
                if let Some(entry) = state.streams.get_mut(&id) {
                    entry.credit += u64::from(credit);
                    if entry.credit > u64::from(WINDOW) {
                        return Err(Error::Protocol("the peer gave back more than was sent"));
                    }
                }
                drop(state);
                self.wake.notify_waiters();
            }
        }
        Ok(())
    }
}

/// One link's multiplexed channel. The link lasts as long as this does.
pub struct Connection {
    shared: Arc<Shared>,
    incoming: mpsc::UnboundedReceiver<Stream>,
    reader: crate::rt::Task,
    writer: crate::rt::Task,
    /// Told nothing ever: it ends when the writer stops.
    written: tokio::sync::watch::Receiver<()>,
    runtime: crate::rt::Runtime,
}

impl Connection {
    pub fn new<R: WireRead, W: WireWrite>(secure: Secure<R, W>, role: Role) -> Self {
        Self::with_limits(secure, role, Limits::default())
    }

    pub fn with_limits<R: WireRead, W: WireWrite>(
        secure: Secure<R, W>,
        role: Role,
        limits: Limits,
    ) -> Self {
        let Secure {
            mut read,
            mut write,
            remote,
            ..
        } = secure;
        let (out, mut out_rx) = mpsc::unbounded_channel();
        let (incoming, incoming_rx) = mpsc::unbounded_channel();
        let queue = Arc::new(Queue {
            bytes: AtomicUsize::new(0),
            limits,
            overflowed: Notify::new(),
        });
        let (stop, mut stopped) = tokio::sync::watch::channel(false);
        let shared = Arc::new(Shared {
            role,
            remote,
            state: Mutex::new(State {
                streams: HashMap::new(),
                next_id: role.first_id(),
                unaccepted: 0,
                peer_last: 0,
                closed: None,
            }),
            wake: Notify::new(),
            out,
            queue: queue.clone(),
            stop,
            incoming,
        });
        let (writing, written) = tokio::sync::watch::channel(());
        let writer = {
            let shared = Arc::downgrade(&shared);
            crate::rt::spawn(async move {
                let _writing = writing;
                let overflowed = async {
                    loop {
                        let frame = tokio::select! {
                            biased;
                            () = queue.overflowed.notified() => return true,
                            frame = out_rx.recv() => frame,
                        };
                        let Some(Outbound::Frame(frame)) = frame else {
                            return false;
                        };
                        let sent = tokio::select! {
                            biased;
                            () = queue.overflowed.notified() => return true,
                            sent = write.send(&frame) => sent,
                        };
                        if sent.is_err() {
                            return false;
                        }
                        queue.bytes.fetch_sub(frame.len(), Ordering::AcqRel);
                        // A sender waiting on the queue may go on.
                        if let Some(shared) = shared.upgrade() {
                            shared.wake.notify_waiters();
                        }
                    }
                }
                .await;
                // A peer that reads nothing would hold the close up too.
                if !overflowed {
                    let _ = write.close().await;
                }
                if let Some(shared) = shared.upgrade() {
                    shared.close(if overflowed {
                        "the peer read nothing of what was sent"
                    } else {
                        "the link was closed"
                    });
                }
            })
        };
        let reader = {
            let shared = Arc::downgrade(&shared);
            crate::rt::spawn(async move {
                let reason = loop {
                    let received = tokio::select! {
                        biased;
                        _ = stopped.wait_for(|stop| *stop) => return,
                        received = read.recv() => received,
                    };
                    let plain = match received {
                        Ok(Some(plain)) => plain,
                        Ok(None) => break "the peer closed the link".to_string(),
                        Err(error) => break error.to_string(),
                    };
                    let Some(shared) = shared.upgrade() else {
                        return;
                    };
                    if let Err(error) = Frame::decode(&plain).and_then(|frame| shared.handle(frame))
                    {
                        break error.to_string();
                    }
                };
                if let Some(shared) = shared.upgrade() {
                    shared.close(reason);
                }
            })
        };
        Self {
            shared,
            incoming: incoming_rx,
            reader,
            writer,
            written,
            runtime: crate::rt::Runtime::current(),
        }
    }

    /// The other side's key.
    pub fn remote(&self) -> Fingerprint {
        self.shared.remote
    }

    /// Opens a stream the other side will know by `name`.
    pub fn open(&self, name: impl Into<String>) -> Result<Stream, Error> {
        self.opener().open(name)
    }

    /// A handle that opens streams while the connection lasts.
    pub fn opener(&self) -> Opener {
        Opener(Arc::downgrade(&self.shared))
    }

    /// The next stream the other side opened, or `None` once the link closed.
    pub async fn accept(&mut self) -> Option<Stream> {
        let stream = tokio::select! {
            biased;
            stream = self.incoming.recv() => stream,
            _ = self.shared.closed() => self.incoming.try_recv().ok(),
        };
        if stream.is_some() {
            self.shared.state.lock().unwrap().unaccepted -= 1;
        }
        stream
    }

    /// Closes the link as dropping it does, and returns once what was queued
    /// is sent and the transport closed, or once a peer that reads nothing
    /// has had [`CLOSING`] to take it.
    pub async fn close(self) {
        let mut written = self.written.clone();
        drop(self);
        let _ = written.changed().await;
    }

    /// Waits until the link closes, and says why.
    pub async fn closed(&self) -> String {
        self.shared.closed().await
    }

    /// Waits as [`Connection::closed`] does, but holds the link open no
    /// longer than the connection itself does.
    pub fn closing(&self) -> impl Future<Output = String> + 'static {
        let shared = self.shared.clone();
        async move { shared.closed().await }
    }
}

impl Drop for Connection {
    /// Sends what is queued, then closes the transport; a peer that stops
    /// reading has [`CLOSING`] to take it before the transport is dropped.
    fn drop(&mut self) {
        self.shared.close("the link was closed");
        self.reader.abort();
        let writer = self.writer.abort_handle();
        // On the runtime the connection was made on, not the dropping
        // thread's: a binding's last reference may go on a thread with none.
        self.runtime.spawn(async move {
            crate::rt::sleep(CLOSING).await;
            writer.abort();
        });
    }
}

/// Opens streams on a connection while it lasts.
#[derive(Clone)]
pub struct Opener(Weak<Shared>);

impl Opener {
    pub fn open(&self, name: impl Into<String>) -> Result<Stream, Error> {
        let name = name.into();
        if name.is_empty() || name.len() > MAX_NAME {
            return Err(Error::Protocol("a stream's name is empty or too long"));
        }
        let shared = self.0.upgrade().ok_or(Error::Closed)?;
        let mut state = shared.state.lock().unwrap();
        if state.closed.is_some() {
            return Err(Error::Closed);
        }
        let id = state.next_id;
        state.next_id = id
            .checked_add(2)
            .ok_or(Error::Protocol("out of stream ids"))?;
        let stream = shared.stream(&mut state, id, name.clone());
        shared.send(Frame::Open { id, name });
        Ok(stream)
    }
}

/// A stream: messages in both directions under one name.
pub struct Stream {
    name: String,
    sender: StreamSender,
    receiver: StreamReceiver,
}

impl Stream {
    pub fn name(&self) -> &str {
        &self.name
    }

    pub async fn send(&self, message: impl AsRef<[u8]>) -> Result<(), Error> {
        self.sender.send(message).await
    }

    /// The next message, or `None` once the other side ended the stream.
    pub async fn recv(&mut self) -> Result<Option<Vec<u8>>, Error> {
        self.receiver.recv().await
    }

    /// Sends nothing more; the other side reads the end after the last message.
    pub fn finish(&self) {
        self.sender.finish()
    }

    pub fn reset(&self, reason: impl Into<String>) {
        self.sender.reset(reason)
    }

    pub fn split(self) -> (StreamSender, StreamReceiver) {
        (self.sender, self.receiver)
    }
}

/// The sending half of a stream. The stream ends when the last clone goes.
#[derive(Clone)]
pub struct StreamSender {
    inner: Arc<SenderInner>,
}

struct SenderInner {
    id: u32,
    shared: Arc<Shared>,
    /// Keeps one message's fragments together when clones send at once.
    order: tokio::sync::Mutex<()>,
}

/// Resets the stream when a message is given up halfway, since the rest of
/// it would otherwise be joined to the next message.
struct Halfway<'a> {
    inner: &'a SenderInner,
    started: bool,
    done: bool,
}

impl Drop for Halfway<'_> {
    fn drop(&mut self) {
        if self.started && !self.done {
            self.inner.reset("a message was given up halfway".into());
        }
    }
}

impl StreamSender {
    /// Observes a reset or link closure without consuming inbound messages.
    /// A peer finishing only its sending half leaves this pending.
    pub fn closing(&self) -> impl Future<Output = ()> + Send + 'static {
        let inner = self.inner.clone();
        async move {
            loop {
                let notified = inner.shared.wake.notified();
                {
                    let state = inner.shared.state.lock().unwrap();
                    if state.closed.is_some() || !state.streams.contains_key(&inner.id) {
                        return;
                    }
                }
                notified.await;
            }
        }
    }

    /// Sends `message` whole. A send given up after its first fragment went
    /// resets the stream.
    pub async fn send(&self, message: impl AsRef<[u8]>) -> Result<(), Error> {
        let message = message.as_ref();
        if message.len() > MAX_MESSAGE {
            return Err(Error::TooLarge);
        }
        let inner = &self.inner;
        let _order = inner.order.lock().await;
        let mut halfway = Halfway {
            inner,
            started: false,
            done: false,
        };
        let mut rest = message;
        loop {
            let sent = inner.send_fragment(rest).await?;
            halfway.started = true;
            rest = &rest[sent..];
            if rest.is_empty() {
                halfway.done = true;
                return Ok(());
            }
        }
    }

    pub fn finish(&self) {
        self.inner.finish();
    }

    pub fn reset(&self, reason: impl Into<String>) {
        self.inner.reset(reason.into());
    }
}

impl SenderInner {
    /// Waits for credit, then queues the next fragment of `rest`, the last
    /// when it holds all of `rest`, and says how much of `rest` it holds.
    async fn send_fragment(&self, rest: &[u8]) -> Result<usize, Error> {
        let want = rest.len().min(FRAGMENT);
        loop {
            let notified = self.shared.wake.notified();
            {
                let mut state = self.shared.state.lock().unwrap();
                if state.closed.is_some() {
                    return Err(Error::Closed);
                }
                let Some(entry) = state.streams.get_mut(&self.id) else {
                    return Err(Error::Reset("the stream was reset".into()));
                };
                if entry.sent_end {
                    return Err(Error::Protocol("the stream was finished"));
                }
                // Whole fragments only: fragments cut down to the credit left
                // would make a message cost more than the window holds.
                if entry.credit >= cost(want) && self.shared.queue.takes(HEADER + 1 + want) {
                    entry.credit -= cost(want);
                    self.shared.send(Frame::Data {
                        id: self.id,
                        last: want == rest.len(),
                        bytes: rest[..want].to_vec(),
                    });
                    return Ok(want);
                }
            }
            notified.await;
        }
    }

    fn finish(&self) {
        let mut state = self.shared.state.lock().unwrap();
        let Some(entry) = state.streams.get_mut(&self.id) else {
            return;
        };
        if entry.sent_end {
            return;
        }
        entry.sent_end = true;
        if entry.done() {
            state.streams.remove(&self.id);
        }
        self.shared.send(Frame::End { id: self.id });
        drop(state);
        self.shared.wake.notify_waiters();
    }

    fn reset(&self, reason: String) {
        let mut state = self.shared.state.lock().unwrap();
        let Some(entry) = state.streams.remove(&self.id) else {
            return;
        };
        if let Some(inbound) = entry.inbound {
            let _ = inbound.send(Inbound::Reset(reason.clone()));
        }
        self.shared.send(Frame::Reset {
            id: self.id,
            reason,
        });
        drop(state);
        self.shared.wake.notify_waiters();
    }
}

impl Drop for SenderInner {
    fn drop(&mut self) {
        self.finish();
    }
}

/// The receiving half of a stream.
pub struct StreamReceiver {
    id: u32,
    shared: Arc<Shared>,
    inbound: mpsc::UnboundedReceiver<Inbound>,
}

impl StreamReceiver {
    pub async fn recv(&mut self) -> Result<Option<Vec<u8>>, Error> {
        match self.inbound.recv().await {
            Some(Inbound::Message(message, cost)) => {
                self.shared.give_back(self.id, cost);
                Ok(Some(message))
            }
            Some(Inbound::End) => Ok(None),
            Some(Inbound::Reset(reason)) => Err(Error::Reset(reason)),
            None => Err(Error::Closed),
        }
    }
}

impl Drop for StreamReceiver {
    fn drop(&mut self) {
        // Stop what arrives from reaching the queue before draining it, so no
        // message is dropped without its credit given back.
        let mut unread = 0;
        if let Some(entry) = self.shared.state.lock().unwrap().streams.get_mut(&self.id) {
            entry.inbound = None;
            entry.partial.clear();
            unread += std::mem::take(&mut entry.partial_cost);
        }
        while let Ok(inbound) = self.inbound.try_recv() {
            if let Inbound::Message(_, cost) = inbound {
                unread += cost;
            }
        }
        self.shared.give_back(self.id, unread);
    }
}

#[cfg(test)]
mod tests;
