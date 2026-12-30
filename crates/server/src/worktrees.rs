//! Worktrees for sessions, made by the provider of version control that
//! keeps the repository.

use std::sync::Arc;

use adroit_extension::vcs::{Made, Planned, Request};
use adroit_extension_host::Host;
use adroit_protocol::sessions::Fetched;
use adroit_sessions::worktrees::{Boxed, Worktrees};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::Mutex;

/// Makes worktrees through the providers `extensions` runs, and keeps what
/// each said of what it made, to have it taken back by the same.
pub(crate) struct Provided {
    extensions: Arc<Host>,
    made: Mutex<Vec<Receipt>>,
}

#[derive(Serialize, Deserialize)]
struct Receipt {
    path: String,
    provider: String,
    /// What the provider said of it.
    worktree: Value,
}

impl Provided {
    pub(crate) fn new(extensions: Arc<Host>) -> Self {
        Self {
            extensions,
            made: Mutex::default(),
        }
    }
    async fn provider(&self, cwd: &str) -> Result<(String, String), String> {
        let (folder, provider, _) = self.kept(cwd).await?;
        Ok((folder, provider))
    }

    /// The folder `cwd` leads to, the provider that keeps it, and the root of
    /// the worktree it is in.
    async fn kept(&self, cwd: &str) -> Result<(String, String, String), String> {
        let folder = tokio::fs::canonicalize(cwd)
            .await
            .map_or_else(|_| cwd.to_string(), |real| real.display().to_string());
        let kept = self
            .extensions
            .vcs_root(&folder)
            .await
            .ok_or_else(|| format!("{cwd} is in no repository a version control keeps"))?;
        Ok((folder, kept.provider, kept.root))
    }
}

impl Worktrees for Provided {
    fn plan<'a>(
        &'a self,
        cwd: &'a str,
        name: &'a str,
        from: Option<&'a Fetched>,
    ) -> Boxed<'a, Result<String, String>> {
        Box::pin(async move {
            let (folder, provider) = self.provider(cwd).await?;
            let planned: Planned = self
                .extensions
                .ask_vcs(
                    &provider,
                    &Request::PlanWorktree {
                        path: folder,
                        name: name.into(),
                        from: from.cloned(),
                    },
                )
                .await
                .map_err(|error| format!("the worktree folder could not be resolved: {error}"))?;
            Ok(planned.path)
        })
    }

    fn create<'a>(
        &'a self,
        cwd: &'a str,
        name: &'a str,
        from: Option<&'a Fetched>,
    ) -> Boxed<'a, Result<String, String>> {
        Box::pin(async move {
            let (folder, provider) = self.provider(cwd).await?;
            let asked = Request::CreateWorktree {
                path: folder,
                name: name.into(),
                from: from.cloned(),
            };
            let made: Made = self
                .extensions
                .ask_vcs(&provider, &asked)
                .await
                .map_err(|e| format!("the worktree could not be made: {e}"))?;
            self.made.lock().await.push(Receipt {
                path: made.path.clone(),
                provider,
                worktree: made.worktree,
            });
            Ok(made.path)
        })
    }

    fn delete<'a>(&'a self, path: &'a str) -> Boxed<'a, Result<(), String>> {
        Box::pin(async move {
            let (folder, provider, root) = self.kept(path).await?;
            if root != folder {
                return Err(format!("{path} is not the root of a worktree"));
            }
            self.extensions
                .ask_vcs::<()>(&provider, &Request::DeleteWorktree { root })
                .await
                .map_err(|error| format!("the worktree could not be deleted: {error}"))
        })
    }

    fn remove<'a>(&'a self, path: &'a str) -> Boxed<'a, Result<(), String>> {
        Box::pin(async move {
            let receipt = self
                .receipt(path)
                .await
                .ok_or_else(|| format!("no worktree was made at {path}"))?;
            self.take_back(&receipt).await
        })
    }

    fn receipt<'a>(&'a self, path: &'a str) -> Boxed<'a, Option<Value>> {
        Box::pin(async move {
            let made = self.made.lock().await;
            let receipt = made.iter().find(|receipt| receipt.path == path)?;
            serde_json::to_value(receipt).ok()
        })
    }

    fn take_back<'a>(&'a self, receipt: &'a Value) -> Boxed<'a, Result<(), String>> {
        Box::pin(async move {
            let Receipt {
                path,
                provider,
                worktree,
            } = Receipt::deserialize(receipt).map_err(|e| e.to_string())?;
            let asked = Request::RemoveWorktree { worktree };
            self.extensions
                .ask_vcs::<()>(&provider, &asked)
                .await
                .map_err(|e| e.to_string())?;
            self.made.lock().await.retain(|made| made.path != path);
            Ok(())
        })
    }
}
