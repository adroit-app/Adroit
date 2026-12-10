//! Headless operations use felis's own session-addressed APIs, never a window.
use super::{ASK, Host, asked};
use crate::{Error, Result, name_of};
pub use felis_client_core::sessions::{Capture, WaitEnd};
use felis_client_core::{
    keymap::Chord,
    sessions::{self, CaptureOptions, PayloadKind, SendPlan},
};
use felis_protocol::messages::RegionSource;
use std::time::Duration;

fn plan(text: &str, kind: PayloadKind, keys: &[String]) -> Result<SendPlan> {
    let mut plan = SendPlan::new(text.as_bytes().to_vec(), kind)
        .map_err(|error| Error::NotInput(error.to_string()))?;
    for key in keys {
        let chord: Chord =
            key.parse()
                .map_err(|error: felis_client_core::keymap::ParseChordError| {
                    Error::NotInput(error.to_string())
                })?;
        plan.key(&chord)
            .map_err(|error| Error::NotInput(error.to_string()))?;
    }
    Ok(plan)
}

impl Host {
    /// Capture a bounded tail without attaching to or changing a window.
    pub async fn capture(&self, id: u128, last: u32, history: bool) -> Result<Capture> {
        asked(async {
            let mut connection = self.ops().await?;
            let capture = sessions::capture(
                &mut connection,
                &name_of(id),
                CaptureOptions {
                    source: if history {
                        RegionSource::Scrollback
                    } else {
                        RegionSource::Visible
                    },
                    ansi: false,
                    max_rows: Some(last),
                },
            )
            .await
            .map_err(|error| Error::Operation(error.to_string()))?;
            if capture.failed.is_some() {
                return Err(Error::Operation(
                    "the capture did not finish completely".into(),
                ));
            }
            Ok(capture)
        })
        .await
    }

    /// Paste text, then native key chords; optional completion watches before writing.
    pub async fn input(
        &self,
        id: u128,
        text: &str,
        keys: &[String],
        wait: Option<Duration>,
    ) -> Result<Option<WaitEnd>> {
        let plan = plan(text, PayloadKind::Paste, keys)?;
        let deadline = wait.map(|wait| tokio::time::Instant::now() + wait);
        tokio::time::timeout(ASK + wait.unwrap_or_default(), async {
            let mut connection = self.ops().await?;
            if let Some(deadline) = deadline {
                sessions::send_and_wait(&mut connection, &name_of(id), plan, Some(deadline))
                    .await
                    .map(Some)
                    .map_err(|error| Error::Operation(error.to_string()))
            } else {
                sessions::send(&mut connection, &name_of(id), plan)
                    .await
                    .map(|_| None)
                    .map_err(|error| Error::Operation(error.to_string()))
            }
        })
        .await
        .map_err(|_| Error::Unanswered)?
    }

    /// Type text as it is, then native key chords.
    pub async fn typed(&self, id: u128, text: &str, keys: &[String]) -> Result<()> {
        let plan = plan(text, PayloadKind::Raw, keys)?;
        tokio::time::timeout(ASK, async {
            let mut connection = self.ops().await?;
            sessions::send(&mut connection, &name_of(id), plan)
                .await
                .map(|_| ())
                .map_err(|error| Error::Operation(error.to_string()))
        })
        .await
        .map_err(|_| Error::Unanswered)?
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn all_keys_are_validated_before_a_plan_can_reach_any_terminal() {
        assert!(
            plan(
                "must not be written",
                PayloadKind::Paste,
                &["enter".into(), "impossible-modifier+enter".into()]
            )
            .is_err()
        );
        assert!(
            !plan(
                "日本語",
                PayloadKind::Raw,
                &["enter".into(), "ctrl+c".into()]
            )
            .unwrap()
            .is_empty()
        );
    }
}
