use std::fmt;

use felis_client_core::ConnectError;
use felis_transport::TransportError;

/// Why the terminal host could not do what was asked.
#[derive(Debug)]
pub enum Error {
    /// The host could not be reached, refused, or broke off.
    Host(ConnectError),
    /// A frame could not be read from or written to the host.
    Transport(TransportError),
    /// The host did not answer in time.
    Unanswered,
    /// A message from a window that is not one input frame.
    NotInput(String),
    /// A headless operation was refused or could not finish completely.
    Operation(String),
}

pub type Result<T> = std::result::Result<T, Error>;

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Host(e) => write!(f, "the terminal host: {e}"),
            Self::Transport(e) => write!(f, "the terminal host: {e}"),
            Self::Unanswered => f.write_str("the terminal host did not answer in time"),
            Self::NotInput(why) => write!(f, "not a terminal input: {why}"),
            Self::Operation(why) => write!(f, "the terminal operation: {why}"),
        }
    }
}

impl std::error::Error for Error {}

impl From<ConnectError> for Error {
    fn from(e: ConnectError) -> Self {
        Self::Host(e)
    }
}

impl From<TransportError> for Error {
    fn from(e: TransportError) -> Self {
        Self::Transport(e)
    }
}
