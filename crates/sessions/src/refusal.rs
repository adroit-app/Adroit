//! Why a session was not started.

/// A start refused, in words for the user, and whether signing in to the
/// agent's account is what it waits for.
#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Refusal {
    pub(crate) reason: String,
    pub(crate) sign_in: bool,
}

impl From<String> for Refusal {
    fn from(reason: String) -> Self {
        Self {
            reason,
            sign_in: false,
        }
    }
}

impl From<&str> for Refusal {
    fn from(reason: &str) -> Self {
        reason.to_string().into()
    }
}

impl From<Refusal> for String {
    fn from(refusal: Refusal) -> Self {
        refusal.reason
    }
}

impl From<Refusal> for adroit_protocol::sessions::SessionsReply {
    fn from(Refusal { reason, sign_in }: Refusal) -> Self {
        if sign_in {
            Self::SignInRequired { reason }
        } else {
            Self::Refused { reason }
        }
    }
}
