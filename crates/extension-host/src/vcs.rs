//! The core's side of the providers of version control: which keeps a
//! folder, and asking it.

use std::path::Path;
use std::time::Duration;

use adroit_extension::vcs::{KIND, Request, Rooted};
use serde::de::DeserializeOwned;

use crate::host::{Host, ProvideError};

/// How long a provider has to say whether it keeps a folder, which needs no
/// more than a look at the folders above it.
const ROOT_PATIENCE: Duration = Duration::from_secs(5);
/// How long a provider has to do anything else asked of it.
const PATIENCE: Duration = Duration::from_secs(60);

/// A worktree, and the provider of version control that keeps it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Kept {
    /// The extension that keeps it.
    pub provider: String,
    /// Its root, absolute.
    pub root: String,
    /// The version control's name, as the provider gives it.
    pub vcs: String,
}

impl Host {
    /// The worktree holding the absolute `path`: the nearest root a provider
    /// of version control keeps, where its links lead, of the higher-ranked
    /// provider where two keep the same. A provider that gives no answer
    /// keeps nothing.
    pub async fn vcs_root(&self, path: &str) -> Option<Kept> {
        let mut nearest: Option<(usize, Kept)> = None;
        for provider in self.providers(KIND) {
            let asked = Request::Root { path: path.into() };
            let asked = self.ask_within::<Option<Rooted>>(provider, &asked, ROOT_PATIENCE);
            let Ok(Some(rooted)) = asked.await else {
                continue;
            };
            // Measured where it leads: one provider may tell a root as the
            // folder was named, another where its links lead.
            let real = tokio::fs::canonicalize(&rooted.root).await;
            let depth = real
                .as_deref()
                .unwrap_or(Path::new(&rooted.root))
                .components()
                .count();
            if nearest.as_ref().is_none_or(|(deepest, _)| depth > *deepest) {
                let kept = Kept {
                    provider: provider.into(),
                    root: rooted.root,
                    vcs: rooted.vcs,
                };
                nearest = Some((depth, kept));
            }
        }
        nearest.map(|(_, kept)| kept)
    }

    /// Asks the provider of version control `provider` for `request`.
    pub async fn ask_vcs<T: DeserializeOwned>(
        &self,
        provider: &str,
        request: &Request,
    ) -> Result<T, ProvideError> {
        self.ask_within(provider, request, PATIENCE).await
    }

    async fn ask_within<T: DeserializeOwned>(
        &self,
        provider: &str,
        request: &Request,
        patience: Duration,
    ) -> Result<T, ProvideError> {
        let request = serde_json::to_value(request).expect("a request serializes");
        let answer = tokio::time::timeout(patience, self.provide(provider, KIND, request))
            .await
            .map_err(|_| ProvideError::TimedOut(provider.into()))??;
        serde_json::from_value(answer).map_err(|e| ProvideError::Unreadable {
            extension: provider.into(),
            reason: e.to_string(),
        })
    }
}
