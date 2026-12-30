//! Where the worktrees sessions start in are made: by the version control
//! the repository is kept in, which this crate does not know.

use std::future::Future;
use std::pin::Pin;

use adroit_protocol::sessions::Fetched;

pub type Boxed<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

pub trait Worktrees: Send + Sync {
    /// The folder a new worktree would use, without creating or reserving it.
    fn plan<'a>(
        &'a self,
        _cwd: &'a str,
        _name: &'a str,
        _from: Option<&'a Fetched>,
    ) -> Boxed<'a, Result<String, String>> {
        Box::pin(async { Err("this version control cannot preview a worktree folder".into()) })
    }

    /// Makes a worktree named `name` of the repository holding the absolute
    /// `cwd`, on what `from` fetched when it is given, and gives its root.
    fn create<'a>(
        &'a self,
        cwd: &'a str,
        name: &'a str,
        from: Option<&'a Fetched>,
    ) -> Boxed<'a, Result<String, String>>;

    /// Deletes the worktree at `path`, whoever made it, with what is not
    /// committed in it; its branch and commits stay.
    fn delete<'a>(&'a self, _path: &'a str) -> Boxed<'a, Result<(), String>> {
        Box::pin(async { Err("this version control cannot delete a worktree".into()) })
    }

    /// Takes back the worktree at `path` it made.
    fn remove<'a>(&'a self, path: &'a str) -> Boxed<'a, Result<(), String>>;

    /// What takes back the worktree at `path` it made when it no longer
    /// remembers making it, as after a restart.
    fn receipt<'a>(&'a self, _path: &'a str) -> Boxed<'a, Option<serde_json::Value>> {
        Box::pin(async { None })
    }

    /// Takes back the worktree `receipt` was given for.
    fn take_back<'a>(&'a self, _receipt: &'a serde_json::Value) -> Boxed<'a, Result<(), String>> {
        Box::pin(async { Err("this version control gives no receipts".into()) })
    }
}
