//! adroit.git and adroit.jj: reading worktrees and making them, through git
//! or jj, provided to the core in the terms of [`adroit_extension::vcs`].

mod read;

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};

use adroit_extension::vcs::{Files, KIND, Made, Request, Rooted};
use adroit_extension::{Event, Link, RpcError};
use adroit_vcs::Repo;
use adroit_vcs::worktree::{self, Worktree};
use serde_json::Value;

/// adroit.git's manifest. The host replaces the program it names with the
/// one it runs from.
pub const GIT_MANIFEST: &str = r#"
id = "adroit.git"
version = "0.1.0"
runs = "machine"

[engines]
adroit = "^0.1"

[entry]
command = ["adroit-next", "extension", "git"]

[[contributes.providers]]
kind = "vcs"
"#;

/// adroit.jj's manifest: asked before git, as a jj repository colocated
/// with git is kept by both.
pub const JJ_MANIFEST: &str = r#"
id = "adroit.jj"
version = "0.1.0"
runs = "machine"

[engines]
adroit = "^0.1"

[entry]
command = ["adroit-next", "extension", "jj"]

[[contributes.providers]]
kind = "vcs"
rank = 10
"#;

/// The version control one of these extensions reads through.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Vcs {
    Git,
    Jj,
}

impl Vcs {
    fn name(self) -> &'static str {
        match self {
            Vcs::Git => "git",
            Vcs::Jj => "jj",
        }
    }

    /// The root of the worktree holding `path` that it keeps: the nearest
    /// folder holding its own folder, `.git` (or a file naming one, in a
    /// linked worktree) or `.jj`.
    fn root(self, path: &Path) -> Option<PathBuf> {
        path.ancestors()
            .find(|dir| match self {
                Vcs::Git => dir.join(".git").exists(),
                Vcs::Jj => dir.join(".jj").is_dir(),
            })
            .map(Path::to_path_buf)
    }

    fn repo(self, root: PathBuf) -> Repo {
        match self {
            Vcs::Git => Repo::Git(root),
            Vcs::Jj => Repo::Jj(root),
        }
    }
}

/// Serves its host on standard input and output until the host is done.
pub async fn run(vcs: Vcs) -> io::Result<()> {
    let (mut link, _) = Link::stdio().await?;
    let mut provider = Provider::new(vcs);
    loop {
        match link.next().await {
            Event::Provide {
                request,
                provider: kind,
                asked,
            } => {
                let answer = if kind == KIND {
                    provider.answer(asked).await
                } else {
                    Err(refused(
                        RpcError::METHOD_NOT_FOUND,
                        format!("it provides no {kind}"),
                    ))
                };
                link.provided(&request, answer).await?;
            }
            Event::Shutdown { request } => link.let_go(&request).await?,
            Event::End => return Ok(()),
            Event::Watch(_) | Event::Unwatch(_) | Event::Command { .. } => {}
        }
    }
}

/// What one of these extensions answers, and the worktrees it has made.
struct Provider {
    vcs: Vcs,
    made: HashMap<PathBuf, Worktree>,
}

impl Provider {
    fn new(vcs: Vcs) -> Self {
        Self {
            vcs,
            made: HashMap::new(),
        }
    }

    async fn answer(&mut self, asked: Value) -> Result<Value, RpcError> {
        let request: Request = serde_json::from_value(asked)
            .map_err(|e| refused(RpcError::INVALID_PARAMS, e.to_string()))?;
        let answer = match request {
            Request::Root { path } => {
                let path = absolute(&path)?;
                let rooted = self.vcs.root(&path).map(|root| Rooted {
                    root: root.display().to_string(),
                    vcs: self.vcs.name().into(),
                });
                serde_json::to_value(rooted)
            }
            Request::Read { root, look } => {
                let repo = self.vcs.repo(absolute(&root)?);
                serde_json::to_value(read::read(&repo, &look).await)
            }
            Request::Files { root } => {
                let repo = self.vcs.repo(absolute(&root)?);
                let files = repo.files().await.map_err(failed)?;
                serde_json::to_value(Files {
                    paths: files.paths,
                    truncated: files.truncated,
                })
            }
            Request::CreateWorktree { root, name } => {
                let made = worktree::create(absolute(&root)?, &name, None, &name)
                    .await
                    .map_err(failed)?;
                let path = made.path.clone();
                self.made.insert(path.clone(), made);
                serde_json::to_value(Made {
                    path: path.display().to_string(),
                })
            }
            Request::RemoveWorktree { path } => {
                let at = absolute(&path)?;
                let made = self.made.get(&at).ok_or_else(|| {
                    refused(
                        RpcError::INVALID_PARAMS,
                        format!("it made no worktree at {path}"),
                    )
                })?;
                worktree::remove(made).await.map_err(failed)?;
                self.made.remove(&at);
                Ok(Value::Null)
            }
        };
        Ok(answer.expect("an answer serializes"))
    }
}

fn absolute(path: &str) -> Result<PathBuf, RpcError> {
    let path = PathBuf::from(path);
    if path.is_absolute() {
        Ok(path)
    } else {
        Err(refused(
            RpcError::INVALID_PARAMS,
            format!("{} is not an absolute path", path.display()),
        ))
    }
}

/// Why the version control did not do what was asked.
const FAILED: i64 = -32000;

fn failed(error: impl std::fmt::Display) -> RpcError {
    refused(FAILED, error.to_string())
}

fn refused(code: i64, message: String) -> RpcError {
    RpcError { code, message }
}

#[cfg(test)]
mod tests {
    use adroit_extension::Manifest;
    use adroit_protocol::work::{Look, Shown};
    use serde_json::json;

    use super::*;

    fn git(dir: &Path, args: &[&str]) {
        let status = std::process::Command::new("git")
            .args(["-c", "user.name=t", "-c", "user.email=t@t"])
            .args(args)
            .current_dir(dir)
            .stdin(std::process::Stdio::null())
            .status()
            .unwrap();
        assert!(status.success(), "git {args:?}");
    }

    fn repository(dir: &Path) {
        git(dir, &["init", "-q", "-b", "main"]);
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        git(dir, &["add", "."]);
        git(dir, &["commit", "-q", "-m", "first"]);
    }

    async fn ask(provider: &mut Provider, request: Request) -> Result<Value, RpcError> {
        provider
            .answer(serde_json::to_value(request).unwrap())
            .await
    }

    #[test]
    fn their_manifests_are_ones_a_host_runs_as_adroit_s_own_jj_first() {
        let git = Manifest::parse(GIT_MANIFEST, true).unwrap();
        let jj = Manifest::parse(JJ_MANIFEST, true).unwrap();

        assert!(jj.provides(KIND).unwrap().rank > git.provides(KIND).unwrap().rank);
    }

    #[tokio::test]
    async fn a_folder_s_worktree_is_found_from_its_root() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        std::fs::create_dir(dir.path().join("web")).unwrap();
        let web = dir.path().join("web").display().to_string();

        let rooted = ask(
            &mut Provider::new(Vcs::Git),
            Request::Root { path: web.clone() },
        )
        .await;
        let not_jj = ask(&mut Provider::new(Vcs::Jj), Request::Root { path: web }).await;

        assert_eq!(
            rooted,
            Ok(json!({"root": dir.path().display().to_string(), "vcs": "git"}))
        );
        assert_eq!(not_jj, Ok(Value::Null));
    }

    #[tokio::test]
    async fn a_colocated_jj_repository_is_kept_by_both() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        std::fs::create_dir(dir.path().join(".jj")).unwrap();
        let path = dir.path().display().to_string();

        for vcs in [Vcs::Git, Vcs::Jj] {
            let rooted = ask(
                &mut Provider::new(vcs),
                Request::Root { path: path.clone() },
            )
            .await;
            assert_eq!(rooted.unwrap()["root"], json!(path), "{vcs:?}");
        }
    }

    #[tokio::test]
    async fn what_a_look_shows_is_read_from_the_root() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        std::fs::write(dir.path().join("a.txt"), "two\n").unwrap();

        let read = ask(
            &mut Provider::new(Vcs::Git),
            Request::Read {
                root: dir.path().display().to_string(),
                look: Look::Files { rev: None },
            },
        )
        .await
        .unwrap();

        let read: adroit_extension::vcs::Read = serde_json::from_value(read).unwrap();
        assert!(matches!(read.shown, Shown::Files { changes, .. } if changes.len() == 1));
    }

    #[tokio::test]
    async fn the_files_of_a_worktree_are_listed() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());

        let files = ask(
            &mut Provider::new(Vcs::Git),
            Request::Files {
                root: dir.path().display().to_string(),
            },
        )
        .await;

        assert_eq!(files, Ok(json!({"paths": ["a.txt"], "truncated": false})));
    }

    #[tokio::test]
    async fn a_worktree_it_made_is_taken_back_and_no_other() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        let mut provider = Provider::new(Vcs::Git);

        let made = ask(
            &mut provider,
            Request::CreateWorktree {
                root: dir.path().display().to_string(),
                name: "fix".into(),
            },
        )
        .await
        .unwrap();
        let path = made["path"].as_str().unwrap().to_string();
        assert!(Path::new(&path).join("a.txt").exists());

        let other = ask(
            &mut provider,
            Request::RemoveWorktree {
                path: dir.path().display().to_string(),
            },
        )
        .await;
        assert!(other.is_err());
        assert_eq!(
            ask(
                &mut provider,
                Request::RemoveWorktree { path: path.clone() }
            )
            .await,
            Ok(Value::Null)
        );
        assert!(!Path::new(&path).exists());
    }

    #[tokio::test]
    async fn a_relative_path_or_a_request_it_does_not_know_is_refused() {
        let mut provider = Provider::new(Vcs::Git);

        let relative = ask(&mut provider, Request::Root { path: "src".into() }).await;
        let unknown = provider.answer(json!({"call": "dance"})).await;

        assert_eq!(relative.unwrap_err().code, RpcError::INVALID_PARAMS);
        assert_eq!(unknown.unwrap_err().code, RpcError::INVALID_PARAMS);
    }
}
