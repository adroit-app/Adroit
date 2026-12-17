//! The links the shell holds and the streams the page opens on them, each
//! under a number the page names it by: a page can hold no Rust value.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

use adroit_link::{Connection, StreamReceiver, StreamSender};

struct Carried {
    owner: String,
    sender: StreamSender,
    receiver: Arc<tokio::sync::Mutex<StreamReceiver>>,
}

/// A window as it was when it began to make a link: a window under the same
/// label opened after it closed is another.
#[derive(Clone, Debug)]
pub struct Life {
    owner: String,
    closings: u64,
}

/// How often a window's label has closed, and whether it is closed now.
#[derive(Default)]
struct Closings {
    count: u64,
    gone: bool,
}

#[derive(Default)]
pub struct Carrier {
    next: AtomicU64,
    /// Each link, with the window that holds it.
    links: Mutex<HashMap<u64, (String, Connection)>>,
    streams: Mutex<HashMap<u64, Carried>>,
    /// The windows that have closed, whose links are no longer held.
    closings: Mutex<HashMap<String, Closings>>,
}

impl Carrier {
    fn number(&self) -> u64 {
        self.next.fetch_add(1, Ordering::Relaxed) + 1
    }

    /// The window `owner` as it is now, to hold the link it begins to make.
    pub fn life(&self, owner: impl Into<String>) -> Life {
        let owner = owner.into();
        let closings = self
            .closings
            .lock()
            .unwrap()
            .get(&owner)
            .map_or(0, |closed| closed.count);
        Life { owner, closings }
    }

    /// Holds `link` for the window `life` names until it is let go, and
    /// returns its number; a link made for a window that has closed since it
    /// began is let go, even when another has opened under its label.
    pub fn hold(&self, life: Life, link: Connection) -> Result<u64, String> {
        let closings = self.closings.lock().unwrap();
        if let Some(closed) = closings.get(&life.owner)
            && (closed.gone || closed.count != life.closings)
        {
            return Err("the window closed".into());
        }
        let number = self.number();
        self.links
            .lock()
            .unwrap()
            .insert(number, (life.owner, link));
        Ok(number)
    }

    /// Takes the window `owner` as open again, under the label of one that
    /// closed, so the links it makes are held.
    pub fn came(&self, owner: &str) {
        if let Some(closed) = self.closings.lock().unwrap().get_mut(owner) {
            closed.gone = false;
        }
    }

    /// Opens a stream called `name` on the link numbered `link`.
    pub fn open(&self, link: u64, name: &str) -> Result<u64, String> {
        let (owner, stream) = {
            let links = self.links.lock().unwrap();
            let (owner, held) = links.get(&link).ok_or("no such link")?;
            (owner.clone(), held.open(name).map_err(|e| e.to_string())?)
        };
        let (sender, receiver) = stream.split();
        let number = self.number();
        self.streams.lock().unwrap().insert(
            number,
            Carried {
                owner,
                sender,
                receiver: Arc::new(tokio::sync::Mutex::new(receiver)),
            },
        );
        Ok(number)
    }

    fn sender(&self, stream: u64) -> Result<StreamSender, String> {
        let streams = self.streams.lock().unwrap();
        let carried = streams.get(&stream).ok_or("no such stream")?;
        Ok(carried.sender.clone())
    }

    pub async fn send(&self, stream: u64, message: &[u8]) -> Result<(), String> {
        let sender = self.sender(stream)?;
        sender.send(message).await.map_err(|e| e.to_string())
    }

    /// The next message, or none once the other side ended the stream.
    pub async fn recv(&self, stream: u64) -> Result<Option<Vec<u8>>, String> {
        let receiver = {
            let streams = self.streams.lock().unwrap();
            let carried = streams.get(&stream).ok_or("no such stream")?;
            carried.receiver.clone()
        };
        let mut receiver = receiver.lock().await;
        receiver.recv().await.map_err(|e| e.to_string())
    }

    pub fn finish(&self, stream: u64) -> Result<(), String> {
        self.sender(stream)?.finish();
        Ok(())
    }

    pub fn reset(&self, stream: u64, reason: &str) -> Result<(), String> {
        self.sender(stream)?.reset(reason);
        Ok(())
    }

    /// Lets the stream go, reset unless both sides ended it.
    pub fn free_stream(&self, stream: u64) {
        if let Some(carried) = self.streams.lock().unwrap().remove(&stream) {
            carried.sender.reset("the stream was closed");
        }
    }

    /// Resolves with why the link closed, once it has, and lets it go: the
    /// page links anew rather than closing a link that closed.
    pub async fn closed(&self, link: u64) -> Result<String, String> {
        let closing = {
            let links = self.links.lock().unwrap();
            links.get(&link).ok_or("no such link")?.1.closing()
        };
        let why = closing.await;
        self.free_link(link);
        Ok(why)
    }

    /// Closes the link and lets it go; its streams fail from then on.
    pub fn free_link(&self, link: u64) {
        self.links.lock().unwrap().remove(&link);
    }

    /// Lets go of every link and stream the window `owner` held, as it
    /// closes without letting them go itself.
    pub fn let_go(&self, owner: &str) {
        let mut closings = self.closings.lock().unwrap();
        let closed = closings.entry(owner.into()).or_default();
        closed.count += 1;
        closed.gone = true;
        self.links
            .lock()
            .unwrap()
            .retain(|_, (held_by, _)| held_by != owner);
        self.streams.lock().unwrap().retain(|_, carried| {
            let kept = carried.owner != owner;
            if !kept {
                carried.sender.reset("the window closed");
            }
            kept
        });
    }
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;
    use std::time::Duration;

    use adroit_link::{Accepted, Identity, Origin, PeerFile, Server, byte_stream, connect};

    use super::*;

    async fn linked() -> (Connection, Connection, tempfile::TempDir) {
        let dir = tempfile::tempdir().unwrap();
        let server = Server::new(
            Identity::generate(),
            Arc::new(PeerFile::open(dir.path().join("peers.json")).unwrap()),
        );
        let fingerprint = server.identity().fingerprint();
        let (a, b) = tokio::io::duplex(1 << 20);
        let (ar, aw) = byte_stream(a);
        let (br, bw) = byte_stream(b);
        let client = Identity::generate();
        let (client, served) = tokio::join!(
            connect(ar, aw, &client, fingerprint),
            server.accept(br, bw, Origin::SameUser),
        );
        let Accepted::Link(served) = served.unwrap() else {
            panic!("a link")
        };
        (client.unwrap(), served, dir)
    }

    async fn soon<T>(future: impl Future<Output = T>) -> T {
        tokio::time::timeout(Duration::from_secs(10), future)
            .await
            .expect("in time")
    }

    #[tokio::test]
    async fn a_stream_opened_by_number_carries_messages_both_ways_until_ended() {
        let (client, mut server, _dir) = linked().await;
        let carrier = Carrier::default();
        let link = carrier.hold(carrier.life("main"), client).unwrap();
        let stream = carrier.open(link, "sessions").unwrap();
        carrier.send(stream, b"ask").await.unwrap();
        let mut theirs = soon(server.accept()).await.unwrap();
        assert_eq!(theirs.name(), "sessions");
        assert_eq!(soon(theirs.recv()).await.unwrap().unwrap(), b"ask");
        theirs.send(b"answer").await.unwrap();
        theirs.finish();
        assert_eq!(
            soon(carrier.recv(stream)).await.unwrap().unwrap(),
            b"answer"
        );
        assert_eq!(soon(carrier.recv(stream)).await.unwrap(), None);
    }

    #[tokio::test]
    async fn a_message_is_sent_while_a_receive_waits_on_the_same_stream() {
        let (client, mut server, _dir) = linked().await;
        let carrier = Arc::new(Carrier::default());
        let link = carrier.hold(carrier.life("main"), client).unwrap();
        let stream = carrier.open(link, "session/s1").unwrap();
        let waiting = tokio::spawn({
            let carrier = carrier.clone();
            async move { carrier.recv(stream).await }
        });
        carrier.send(stream, b"prompt").await.unwrap();
        let mut theirs = soon(server.accept()).await.unwrap();
        assert_eq!(soon(theirs.recv()).await.unwrap().unwrap(), b"prompt");
        theirs.send(b"entry").await.unwrap();
        assert_eq!(soon(waiting).await.unwrap().unwrap().unwrap(), b"entry");
    }

    #[tokio::test]
    async fn a_stream_let_go_is_reset_and_its_number_names_nothing() {
        let (client, mut server, _dir) = linked().await;
        let carrier = Carrier::default();
        let link = carrier.hold(carrier.life("main"), client).unwrap();
        let stream = carrier.open(link, "work").unwrap();
        carrier.send(stream, b"watch").await.unwrap();
        let mut theirs = soon(server.accept()).await.unwrap();
        soon(theirs.recv()).await.unwrap();
        carrier.free_stream(stream);
        assert!(soon(theirs.recv()).await.is_err());
        assert!(carrier.send(stream, b"more").await.is_err());
        assert!(carrier.open(link + 100, "work").is_err());
    }

    #[tokio::test]
    async fn a_link_that_closed_is_let_go_once_its_closing_is_told() {
        let (client, server, _dir) = linked().await;
        let carrier = Carrier::default();
        let link = carrier.hold(carrier.life("main"), client).unwrap();
        drop(server);
        soon(carrier.closed(link)).await.unwrap();
        assert!(!carrier.links.lock().unwrap().contains_key(&link));
    }

    #[tokio::test]
    async fn what_a_window_held_is_let_go_with_it_and_no_other_window_s() {
        let (closing, closing_server, _a) = linked().await;
        let (staying, _staying_server, _b) = linked().await;
        let carrier = Carrier::default();
        let closed = carrier.hold(carrier.life("window-2"), closing).unwrap();
        let stream = carrier.open(closed, "work").unwrap();
        let kept = carrier.hold(carrier.life("main"), staying).unwrap();
        carrier.let_go("window-2");
        soon(closing_server.closed()).await;
        assert!(carrier.send(stream, b"more").await.is_err());
        assert!(carrier.open(closed, "work").is_err());
        assert!(carrier.open(kept, "work").is_ok());
    }

    #[tokio::test]
    async fn a_link_made_for_a_window_that_has_closed_is_not_held() {
        let (late, server, _dir) = linked().await;
        let carrier = Carrier::default();
        carrier.let_go("window-2");
        assert!(carrier.hold(carrier.life("window-2"), late).is_err());
        soon(server.closed()).await;
    }

    #[tokio::test]
    async fn a_window_opened_again_under_a_closed_one_s_label_holds_its_links() {
        let (link, _server, _dir) = linked().await;
        let carrier = Carrier::default();
        carrier.let_go("settings");
        carrier.came("settings");
        let held = carrier.hold(carrier.life("settings"), link).unwrap();
        assert!(carrier.open(held, "settings").is_ok());
    }

    #[tokio::test]
    async fn a_link_begun_before_its_window_closed_is_not_held_by_one_opened_again_under_its_label()
    {
        let (late, server, _dir) = linked().await;
        let carrier = Carrier::default();
        let begun = carrier.life("settings");
        carrier.let_go("settings");
        carrier.came("settings");
        assert!(carrier.hold(begun, late).is_err());
        soon(server.closed()).await;
    }

    #[tokio::test]
    async fn letting_a_link_go_closes_it_for_the_other_side() {
        let (client, server, _dir) = linked().await;
        let carrier = Carrier::default();
        let link = carrier.hold(carrier.life("main"), client).unwrap();
        carrier.free_link(link);
        soon(server.closed()).await;
        assert!(carrier.closed(link).await.is_err());
    }
}
