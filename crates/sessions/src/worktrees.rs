//! Where the worktrees sessions start in are made: by the version control
//! the repository is kept in, which this crate does not know.

use std::future::Future;
use std::pin::Pin;

pub type Boxed<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub trait Worktrees: Send + Sync {
    /// Makes a worktree named `name` of the repository holding the absolute
    /// `cwd`, and gives its root.
    fn create<'a>(&'a self, cwd: &'a str, name: &'a str) -> Boxed<'a, Result<String, String>>;

    /// Takes back the worktree at `path` it made.
    fn remove<'a>(&'a self, path: &'a str) -> Boxed<'a, Result<(), String>>;
}
