//! Adroit Link for the browser: the calls the TypeScript UI makes to pair
//! with a machine and to link to it over WebSocket, built to WebAssembly.
//!
//! The link itself is adroit-link's, run in the page; this crate only turns
//! its calls into ones JavaScript can make. `packages/link` gives them types.
//! Methods that wait return a `Promise` made here rather than being `async`,
//! so each holds what it needs and none borrows the object it was called on
//! across the wait.

#![cfg(target_arch = "wasm32")]

use std::cell::RefCell;
use std::rc::Rc;

use adroit_link::web::browser_web_socket;
use adroit_link::{Fingerprint, Identity, PairingCode, StreamReceiver, StreamSender};
use js_sys::{Promise, Uint8Array};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::future_to_promise;

fn identity(secret: &[u8]) -> Result<Identity, JsError> {
    let secret: [u8; 32] = secret
        .try_into()
        .map_err(|_| JsError::new("a secret is 32 bytes"))?;
    Ok(Identity::from_secret(secret))
}

fn error(error: impl std::fmt::Display) -> JsValue {
    JsError::new(&error.to_string()).into()
}

/// A new key's secret, for the page to keep: whoever holds it is this side
/// of every link.
#[wasm_bindgen(js_name = generateSecret)]
pub fn generate_secret() -> Vec<u8> {
    Identity::generate().secret().to_vec()
}

/// The fingerprint a machine records for the key whose secret is `secret`.
#[wasm_bindgen(js_name = fingerprintOf)]
pub fn fingerprint_of(secret: &[u8]) -> Result<String, JsError> {
    Ok(identity(secret)?.fingerprint().to_string())
}

/// Asks the machine at `url` to pair with the key `secret` under `name`,
/// with the code the page shows for its user to type on the machine; the
/// promise holds the machine's fingerprint once both sides proved the code.
#[wasm_bindgen]
pub fn pair(
    url: String,
    secret: Vec<u8>,
    name: String,
    code: String,
    queued: Option<js_sys::Function>,
) -> Promise {
    future_to_promise(async move {
        let identity = identity(&secret)?;
        let code: PairingCode = code.parse().map_err(error)?;
        let (read, write) = browser_web_socket(&url).await.map_err(error)?;
        let server = adroit_link::pair(read, write, &identity, &name, &code, || {
            if let Some(queued) = queued {
                let _ = queued.call0(&JsValue::NULL);
            }
        })
        .await
        .map_err(error)?;
        Ok(server.to_string().into())
    })
}

/// A new pairing code, as the page shows it.
#[wasm_bindgen(js_name = generateCode)]
pub fn generate_code() -> String {
    PairingCode::generate().to_string()
}

/// Links to the machine at `url` whose fingerprint is `server`, with the key
/// `secret` it paired; the promise holds a [`Link`].
#[wasm_bindgen]
pub fn connect(url: String, secret: Vec<u8>, server: String) -> Promise {
    future_to_promise(async move {
        let identity = identity(&secret)?;
        let server: Fingerprint = server.parse().map_err(error)?;
        let (read, write) = browser_web_socket(&url).await.map_err(error)?;
        let connection = adroit_link::connect(read, write, &identity, server)
            .await
            .map_err(error)?;
        Ok(Link {
            connection: Rc::new(connection),
        }
        .into())
    })
}

/// A link to a machine.
#[wasm_bindgen]
pub struct Link {
    connection: Rc<adroit_link::Connection>,
}

#[wasm_bindgen]
impl Link {
    /// Opens the stream `name`.
    pub fn open(&self, name: String) -> Result<Stream, JsError> {
        let (sender, receiver) = self.connection.open(name).map_err(JsError::from)?.split();
        Ok(Stream {
            sender,
            receiver: Rc::new(RefCell::new(Some(receiver))),
        })
    }

    /// A promise that holds why the link closed, once it has.
    pub fn closed(&self) -> Promise {
        // Not the connection: a promise left waiting would keep the link
        // open after the page let it go.
        let closing = self.connection.closing();
        future_to_promise(async move { Ok(closing.await.into()) })
    }
}

/// One stream of a link: whole messages each way.
#[wasm_bindgen]
pub struct Stream {
    sender: StreamSender,
    /// Taken while a `recv` waits, so a second one fails rather than racing
    /// the first for the next message.
    receiver: Rc<RefCell<Option<StreamReceiver>>>,
}

#[wasm_bindgen]
impl Stream {
    pub fn send(&self, message: Vec<u8>) -> Promise {
        let sender = self.sender.clone();
        future_to_promise(async move {
            sender.send(message).await.map_err(error)?;
            Ok(JsValue::UNDEFINED)
        })
    }

    /// A promise that holds the next message, or `undefined` once the other
    /// side ended the stream; it rejects when the stream was reset.
    pub fn recv(&self) -> Promise {
        let slot = self.receiver.clone();
        future_to_promise(async move {
            let Some(mut receiver) = slot.borrow_mut().take() else {
                return Err(error("a recv is already waiting on this stream"));
            };
            let message = receiver.recv().await;
            *slot.borrow_mut() = Some(receiver);
            match message.map_err(error)? {
                Some(message) => Ok(Uint8Array::from(message.as_slice()).into()),
                None => Ok(JsValue::UNDEFINED),
            }
        })
    }

    /// Sends nothing more; the other side reads the end after the last
    /// message.
    pub fn finish(&self) {
        self.sender.finish();
    }

    pub fn reset(&self, reason: String) {
        self.sender.reset(reason);
    }
}
