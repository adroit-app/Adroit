//! A client's session stream, carried to the session's host.
//!
//! A host that acknowledges deliveries gets private forwarding envelopes.
//! Its control replies stay in the relay; the client keeps its ordinary
//! session stream. Older hosts keep their original byte relay.

mod managed;

use std::io;
use std::path::{Path, PathBuf};

use adroit_link::Stream;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::UnixStream;

/// The most bytes the relay sends the client at once.
const PIECE: usize = 256 << 10;

/// The socket of the session a stream named `session/<id>` is for, among
/// the session hosts' sockets in `dir`; `None` for any other stream, and for
/// an id that could name a path outside `dir`.
pub fn socket_for(dir: &Path, name: &str) -> Option<PathBuf> {
    let id = name.strip_prefix("session/")?;
    let resolved = crate::codes::resolve(dir, id).ok()?;
    let id = resolved.as_deref().unwrap_or(id);
    let plain = !id.is_empty() && id != "." && id != ".." && !id.contains(['/', '\\', '\0']);
    plain.then(|| dir.join(format!("{id}.sock")))
}

/// Carries `stream` to the session host listening on `socket` and back,
/// until the host ends it or the client resets it. A client that ends its
/// side is still sent what the host answers. A session with no host listening resets the stream.
pub async fn relay(stream: Stream, socket: &Path) -> io::Result<()> {
    let mut host = match UnixStream::connect(socket).await {
        Ok(host) => host,
        Err(_) => return crate::archive::replay(stream, socket).await,
    };
    if let Ok(max) = managed::attach(&mut host).await {
        return managed::relay(stream, host, max).await;
    }
    drop(host);
    let host = match UnixStream::connect(socket).await {
        Ok(host) => host,
        Err(_) => return crate::archive::replay(stream, socket).await,
    };
    let (from_host, mut to_host) = host.into_split();
    let (to_client, mut from_client) = stream.split();

    let up = async {
        while let Some(message) = from_client.recv().await.map_err(io::Error::other)? {
            to_host.write_all(&message).await?;
        }
        to_host.shutdown().await
    };
    let down = async {
        let mut from_host = from_host;
        let mut buffer = vec![0; PIECE];
        loop {
            let read = from_host.read(&mut buffer).await?;
            if read == 0 {
                break;
            }
            to_client
                .send(&buffer[..read])
                .await
                .map_err(io::Error::other)?;
        }
        to_client.finish();
        Ok::<_, io::Error>(())
    };
    tokio::pin!(up, down);
    tokio::select! {
        result = &mut up => {
            result?;
            down.await
        }
        result = &mut down => result,
    }
}
