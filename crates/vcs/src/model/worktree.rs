use std::path::PathBuf;

/// A git worktree as found on disk.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Worktree {
    pub path: PathBuf,
    /// The main checkout of the repository the worktree belongs to.
    pub repo: PathBuf,
    pub branch: Option<String>,
}

impl Worktree {
    /// Whether this is the repository's main checkout.
    pub fn is_main(&self) -> bool {
        self.path == self.repo
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_worktree_is_the_main_checkout_only_where_it_is_its_repository() {
        let worktree = |path: &str| Worktree {
            path: path.into(),
            repo: "/src/api".into(),
            branch: None,
        };
        assert!(worktree("/src/api").is_main());
        assert!(!worktree("/src/api-wt/fix").is_main());
    }
}
