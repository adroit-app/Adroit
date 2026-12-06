//! The repositories the `github` stream reads of, found by the provider of
//! version control that keeps each.

use std::path::PathBuf;
use std::sync::Arc;

use adroit_extension::vcs::{Remote, Request};
use adroit_extension_host::Host;
use adroit_github::{Boxed, Located, Repositories};

/// Finds repositories through the providers `extensions` runs.
pub(crate) struct Provided {
    extensions: Arc<Host>,
}

impl Provided {
    pub(crate) fn new(extensions: Arc<Host>) -> Self {
        Self { extensions }
    }
}

impl Repositories for Provided {
    fn locate<'a>(&'a self, path: &'a str) -> Boxed<'a, Result<Located, String>> {
        Box::pin(async move {
            let kept = self
                .extensions
                .vcs_root(path)
                .await
                .ok_or_else(|| format!("{path} is in no repository a version control keeps"))?;
            let asked = Request::Remotes {
                root: kept.root.clone(),
            };
            let remotes: Vec<Remote> = self
                .extensions
                .ask_vcs(&kept.provider, &asked)
                .await
                .map_err(|e| format!("the remotes could not be read: {e}"))?;
            Ok(Located {
                root: PathBuf::from(kept.root),
                remotes: remotes.into_iter().map(|r| (r.name, r.url)).collect(),
            })
        })
    }
}
