//! Adroit Link: the one connection between an Adroit server and a client.
//!
//! A transport ([`wire`]) carries a Noise handshake ([`noise`]) that checks
//! both sides' keys by fingerprint, and the encrypted channel it leaves
//! carries any number of named streams ([`mux`]). A server admits a client
//! whose key it knows ([`admit`]); one it does not know yet pairs with a short
//! code ([`pair`]), and on the server's own machine a client of the same user
//! is admitted without one ([`local`]).

pub mod admit;
#[cfg(feature = "native")]
mod device;
mod error;
mod key;
#[cfg(feature = "native")]
pub mod local;
pub mod mux;
#[cfg(feature = "native")]
pub mod nearby;
pub mod noise;
pub mod pair;
#[cfg(feature = "native")]
mod peers;
pub mod pipe;
pub mod rt;
#[cfg(target_arch = "wasm32")]
pub mod web;
pub mod wire;

pub use admit::*;
#[cfg(feature = "native")]
pub use device::*;
pub use error::*;
pub use key::*;
pub use mux::*;
pub use noise::*;
pub use pair::*;
#[cfg(feature = "native")]
pub use peers::*;
pub use pipe::*;
#[cfg(target_arch = "wasm32")]
pub use web::*;
pub use wire::*;
