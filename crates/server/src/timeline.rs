//! A window reads the plan of a retained conversation without starting it.

use adroit_link::Stream;
use adroit_protocol::timeline::{Reply, Request};

use crate::serve::Shared;

pub(super) async fn serve(mut stream: Stream, shared: &Shared) {
    let Ok(Some(bytes)) = stream.recv().await else {
        return;
    };
    let Ok(Request::Read { session }) = serde_json::from_slice(&bytes) else {
        stream.reset("the timeline request does not read");
        return;
    };
    let reply = match shared.sessions.conversation_code(&session) {
        Ok(code) => {
            let store = shared.correspondence.clone();
            match tokio::task::spawn_blocking(move || {
                store.timeline(&code).map(|timeline| timeline.trees())
            })
            .await
            {
                Ok(Ok(trees)) => Reply::Timeline { trees },
                Ok(Err(error)) => Reply::Refused {
                    reason: error.to_string(),
                },
                Err(error) => Reply::Refused {
                    reason: error.to_string(),
                },
            }
        }
        Err(reason) => Reply::Refused { reason },
    };
    crate::serve::recorded_reply(stream, &reply).await;
}
