//! A repository as a sight looks into it, read by the provider of version
//! control that keeps it.

use std::collections::BTreeMap;
use std::path::Path;

use adroit_extension::vcs::{Read, Request};
use adroit_extension_host::Host;
use adroit_protocol::work::{Repository, RepositorySight, Shown};

/// What `sight` looks at in its repository, as it is now.
pub(crate) async fn read(sight: &RepositorySight, extensions: &Host) -> Repository {
    let unread = |shown| Repository {
        path: sight.path.clone(),
        look: sight.look.clone(),
        root: None,
        vcs: None,
        revision: None,
        shown,
    };
    if !Path::new(&sight.path).is_absolute() {
        return unread(Shown::Unreadable {
            reason: format!("{} is not an absolute path", sight.path),
        });
    }
    let Some(kept) = extensions.vcs_root(&sight.path).await else {
        return unread(Shown::None);
    };
    let asked = Request::Read {
        root: kept.root.clone(),
        look: sight.look.clone(),
    };
    let read = extensions
        .ask_vcs::<Read>(&kept.provider, &asked)
        .await
        .unwrap_or_else(|error| Read {
            revision: None,
            shown: Shown::Unreadable {
                reason: error.to_string(),
            },
        });
    Repository {
        root: Some(kept.root),
        vcs: Some(kept.vcs),
        revision: read.revision,
        ..unread(read.shown)
    }
}

/// The worktrees linked to each of `workspaces`; none of one no provider
/// keeps, or whose provider cannot tell.
pub(crate) async fn worktrees(
    workspaces: impl Iterator<Item = &String>,
    extensions: &Host,
) -> BTreeMap<String, Vec<String>> {
    let mut listed = BTreeMap::new();
    for path in workspaces {
        let linked = match extensions.vcs_root(path).await {
            Some(kept) => extensions
                .ask_vcs(&kept.provider, &Request::Worktrees { root: kept.root })
                .await
                .unwrap_or_default(),
            None => Vec::new(),
        };
        listed.insert(path.clone(), linked);
    }
    listed
}

#[cfg(test)]
mod tests {
    use adroit_protocol::work::Look;

    use super::*;

    #[tokio::test]
    async fn a_folder_no_provider_keeps_shows_none_and_a_relative_one_is_refused() {
        let extensions = Host::start([]);
        let sight = |path: &str| RepositorySight {
            path: path.into(),
            look: Look::Log,
        };

        let none = read(&sight("/w"), &extensions).await;
        let relative = read(&sight("src"), &extensions).await;

        assert_eq!((none.vcs, none.shown), (None, Shown::None));
        assert!(matches!(relative.shown, Shown::Unreadable { .. }));
    }
}
