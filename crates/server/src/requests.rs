//! User-owned work-request preferences, separate from native agent permissions.

use adroit_protocol::delegation::Settings;

pub trait Preferences: Send + Sync {
    /// Publish the live source after the server owns its state directory.
    fn activate(&self, _state: &std::path::Path) -> Result<(), String> {
        Ok(())
    }
    fn read(&self) -> Result<Settings, String>;
    fn set(&self, key: Key, value: bool) -> Result<(), String>;
}

pub use adroit_protocol::delegation::Key;
use adroit_protocol::delegation::{PolicyReply as Reply, PolicyRequest as Request};

pub(super) async fn serve(mut stream: adroit_link::Stream, shared: &crate::serve::Shared) {
    let Ok(Some(bytes)) = stream.recv().await else {
        return;
    };
    let Ok(request) = serde_json::from_slice::<Request>(&bytes) else {
        stream.reset("the work-request policy does not read");
        return;
    };
    let result = answer(shared, request).await;
    let reply = result.unwrap_or_else(|reason| Reply::Refused { reason });
    crate::serve::recorded_reply(stream, &reply).await;
}

async fn answer(shared: &crate::serve::Shared, request: Request) -> Result<Reply, String> {
    let target = match &request {
        Request::Read { session }
        | Request::Grant { session, .. }
        | Request::Parent { session, .. }
        | Request::Configure { session, .. } => session,
    };
    let recipient = shared.sessions.conversation_code(target)?;
    let sender = if let Request::Grant { sender, .. } = &request {
        let code = shared.sessions.conversation_code(sender)?;
        match shared.sessions.party(sender) {
            Ok(party) => Some(party),
            Err(_) => {
                let store = shared.correspondence.clone();
                let recipient = recipient.clone();
                Some(
                    tokio::task::spawn_blocking(move || store.requesters(&recipient))
                        .await
                        .map_err(|_| "the work-request policy is unavailable")?
                        .map_err(|_| "the work-request policy is unavailable")?
                        .into_iter()
                        .find(|requester| requester.sender.code == code)
                        .ok_or("this conversation's public identity is no longer available")?
                        .sender,
                )
            }
        }
    } else {
        None
    };
    let parent = match &request {
        Request::Parent {
            parent: Some(parent),
            ..
        } => Some(shared.sessions.party(parent)?),
        _ => None,
    };
    let store = shared.correspondence.clone();
    let source = shared.requests.clone();
    tokio::task::spawn_blocking(move || {
        match request {
            Request::Read { .. } => (),
            Request::Grant { allowed, .. } => store
                .grant(
                    sender.as_ref().expect("a grant resolved its sender"),
                    &recipient,
                    allowed,
                )
                .map_err(|_| "the work grant could not be saved".to_string())?,
            Request::Parent { .. } => match &parent {
                Some(parent) => store.adopt(&recipient, parent),
                None => store.let_go(&recipient),
            }
            .map_err(|error| error.to_string())?,
            Request::Configure { key, value, .. } => source
                .as_ref()
                .ok_or("this machine has no writable delegation settings")?
                .set(key, value)
                .map_err(|_| "the delegation settings could not be saved")?,
        }
        let settings = source
            .map_or_else(|| Ok(Settings::default()), |source| source.read())
            .map_err(|_| "the delegation settings cannot be read")?;
        Ok(Reply::Policy {
            settings,
            opened_by: store
                .opened_by(&recipient)
                .map_err(|_| "the opener could not be read")?,
            parent: store
                .parent_of(&recipient)
                .map_err(|_| "the parent could not be read")?,
            requesters: store
                .requesters(&recipient)
                .map_err(|_| "the work grants could not be read")?,
        })
    })
    .await
    .map_err(|_| "the work-request policy is unavailable".to_string())?
}
