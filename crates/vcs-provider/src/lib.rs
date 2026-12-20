//! adroit.git and adroit.jj: reading worktrees and making them, through git
//! or jj, provided to the core in the terms of [`adroit_extension::vcs`].

mod read;

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use adroit_extension::vcs::{Files, KIND, Made, Planned, Remote, Request, Rooted};
use adroit_extension::{Event, Link, RpcError};
use adroit_protocol::sessions::Fetched;
use adroit_vcs::worktree::{self, Worktree};
use adroit_vcs::{Backend, Repo};
use serde_json::Value;

/// adroit.git's manifest. The host replaces the program it names with the
/// one it runs from.
pub const GIT_MANIFEST: &str = r#"
id = "adroit.git"
version = "0.1.0"
name = "Git"
about = "Branches, changes and worktrees of Git repositories."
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
name = "Jujutsu"
about = "Changes and workspaces of jj repositories."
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

    fn backend(self) -> Backend {
        match self {
            Vcs::Git => Backend::Git,
            Vcs::Jj => Backend::Jj,
        }
    }

    fn repo(self, root: PathBuf) -> Repo {
        match self {
            Vcs::Git => Repo::Git(root),
            Vcs::Jj => Repo::Jj(root),
        }
    }
}

/// How long a request is worked on before it is given up.
const PATIENCE: Duration = Duration::from_secs(60);

/// Serves its host on standard input and output until the host is done.
pub async fn run(vcs: Vcs) -> io::Result<()> {
    let (mut link, _) = Link::stdio().await?;
    let provider = Provider { vcs };
    loop {
        match link.next().await {
            // Each is answered on its own, so a slow read holds no other up.
            Event::Provide {
                request,
                provider: kind,
                asked,
            } => {
                let replier = link.replier();
                tokio::spawn(async move {
                    let answer = if kind == KIND {
                        // Given up, the programs it runs are stopped with it.
                        tokio::time::timeout(PATIENCE, provider.answer(asked))
                            .await
                            .unwrap_or_else(|_| Err(failed("it took too long")))
                    } else {
                        Err(refused(
                            RpcError::METHOD_NOT_FOUND,
                            format!("it provides no {kind}"),
                        ))
                    };
                    let _ = replier.provided(&request, answer).await;
                });
            }
            Event::Shutdown { request } => link.let_go(&request).await?,
            Event::End => return Ok(()),
            Event::Watch(_) | Event::Unwatch(_) | Event::Command { .. } => {}
        }
    }
}

/// What one of these extensions answers.
#[derive(Clone, Copy)]
struct Provider {
    vcs: Vcs,
}

impl Provider {
    async fn answer(self, asked: Value) -> Result<Value, RpcError> {
        let request: Request = serde_json::from_value(asked)
            .map_err(|e| refused(RpcError::INVALID_PARAMS, e.to_string()))?;
        let answer = match request {
            Request::Identify { path } => {
                let id = worktree::repository_id_as(self.vcs.backend(), absolute(&path)?)
                    .await
                    .map_err(failed)?;
                serde_json::to_value(id)
            }
            Request::Root { path } => {
                let path = absolute(&path)?;
                // Found as named first, so a root is told as the window
                // names its folders.
                let root = match self.vcs.root(&path) {
                    Some(root) => Some(root),
                    None => match tokio::fs::canonicalize(&path).await {
                        Ok(real) => self.vcs.root(&real),
                        Err(_) => None,
                    },
                };
                let rooted = root.map(|root| Rooted {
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
            Request::Branches { root } => {
                let repo = self.vcs.repo(absolute(&root)?);
                serde_json::to_value(repo.branches().await)
            }
            Request::Remotes { root } => {
                let repo = self.vcs.repo(absolute(&root)?);
                let remotes = repo.remotes().await.map_err(failed)?;
                let remotes: Vec<Remote> = remotes
                    .into_iter()
                    .map(|r| Remote {
                        name: r.name,
                        url: r.url,
                    })
                    .collect();
                serde_json::to_value(remotes)
            }
            Request::PlanWorktree { path, name, from } => {
                let name = match &from {
                    Some(Fetched::Branch { branch, .. }) => branch,
                    _ => &name,
                };
                let path = worktree::planned_as(self.vcs.backend(), absolute(&path)?, name)
                    .await
                    .map_err(failed)?;
                serde_json::to_value(Planned {
                    path: path.display().to_string(),
                })
            }
            Request::CreateWorktree { path, name, from } => {
                let (backend, path) = (self.vcs.backend(), absolute(&path)?);
                let made = match from {
                    None => worktree::create_as(backend, path, &name, None, &name).await,
                    Some(Fetched::Revision { revision }) => {
                        worktree::create_as(backend, path, &name, Some(&revision), &name).await
                    }
                    Some(Fetched::Branch { remote, branch }) => {
                        worktree::create_on_branch(Some(backend), path, branch, remote, &name).await
                    }
                    Some(Fetched::Reference { remote, reference }) => {
                        worktree::create_fetched(
                            Some(backend),
                            path,
                            &name,
                            remote,
                            reference,
                            &name,
                        )
                        .await
                    }
                }
                .map_err(failed)?;
                serde_json::to_value(Made {
                    path: made.path.display().to_string(),
                    worktree: serde_json::to_value(&made).expect("a worktree serializes"),
                })
            }
            Request::Worktrees { root } => {
                let linked = worktree::linked_as(self.vcs.backend(), absolute(&root)?)
                    .await
                    .map_err(failed)?;
                let linked: Vec<_> = linked
                    .iter()
                    .map(|path| path.display().to_string())
                    .collect();
                serde_json::to_value(linked)
            }
            Request::DeleteWorktree { root } => {
                worktree::delete_as(self.vcs.backend(), absolute(&root)?)
                    .await
                    .map_err(failed)?;
                Ok(Value::Null)
            }
            Request::RemoveWorktree { worktree: made } => {
                let made: Worktree = serde_json::from_value(made).map_err(|e| {
                    refused(
                        RpcError::INVALID_PARAMS,
                        format!("no worktree it made: {e}"),
                    )
                })?;
                worktree::remove(&made).await.map_err(failed)?;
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
            .args(["-c", "commit.gpgsign=false"])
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

    async fn ask(provider: Provider, request: Request) -> Result<Value, RpcError> {
        provider
            .answer(serde_json::to_value(request).unwrap())
            .await
    }

    #[tokio::test]
    async fn a_linked_folder_is_kept_where_its_link_leads() {
        let dir = tempfile::tempdir().unwrap();
        let work = dir.path().join("work");
        std::fs::create_dir_all(work.join("src")).unwrap();
        repository(&work);
        std::os::unix::fs::symlink(work.join("src"), dir.path().join("alias")).unwrap();

        let rooted = ask(
            Provider { vcs: Vcs::Git },
            Request::Root {
                path: dir.path().join("alias").display().to_string(),
            },
        )
        .await
        .unwrap();

        let real = std::fs::canonicalize(&work).unwrap();
        assert_eq!(rooted["root"], json!(real.display().to_string()));
    }

    #[tokio::test]
    async fn the_remotes_are_named_with_their_urls() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        git(
            dir.path(),
            &["remote", "add", "origin", "https://github.com/o/r.git"],
        );

        let remotes = ask(
            Provider { vcs: Vcs::Git },
            Request::Remotes {
                root: dir.path().display().to_string(),
            },
        )
        .await;

        assert_eq!(
            remotes,
            Ok(json!([{"name": "origin", "url": "https://github.com/o/r.git"}]))
        );
    }

    #[tokio::test]
    async fn the_branch_a_worktree_is_on_is_named() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        git(dir.path(), &["checkout", "-q", "-b", "fix-login"]);

        let branches = ask(
            Provider { vcs: Vcs::Git },
            Request::Branches {
                root: dir.path().display().to_string(),
            },
        )
        .await;

        assert_eq!(branches, Ok(json!(["fix-login"])));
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
            Provider { vcs: Vcs::Git },
            Request::Root { path: web.clone() },
        )
        .await;
        let not_jj = ask(Provider { vcs: Vcs::Jj }, Request::Root { path: web }).await;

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
            let rooted = ask(Provider { vcs }, Request::Root { path: path.clone() }).await;
            assert_eq!(rooted.unwrap()["root"], json!(path), "{vcs:?}");
        }
    }

    #[tokio::test]
    async fn what_a_look_shows_is_read_from_the_root() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        std::fs::write(dir.path().join("a.txt"), "two\n").unwrap();

        let read = ask(
            Provider { vcs: Vcs::Git },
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
            Provider { vcs: Vcs::Git },
            Request::Files {
                root: dir.path().display().to_string(),
            },
        )
        .await;

        assert_eq!(files, Ok(json!({"paths": ["a.txt"], "truncated": false})));
    }

    #[tokio::test]
    async fn a_worktree_it_made_is_taken_back_with_what_it_said_of_it() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        let provider = Provider { vcs: Vcs::Git };

        let made = ask(
            provider,
            Request::CreateWorktree {
                path: dir.path().display().to_string(),
                name: "fix".into(),
                from: None,
            },
        )
        .await
        .unwrap();
        let made: Made = serde_json::from_value(made).unwrap();
        assert!(Path::new(&made.path).join("a.txt").exists());

        let unknown = ask(
            provider,
            Request::RemoveWorktree {
                worktree: json!({}),
            },
        )
        .await;
        assert_eq!(unknown.unwrap_err().code, RpcError::INVALID_PARAMS);
        let removed = ask(
            provider,
            Request::RemoveWorktree {
                worktree: made.worktree,
            },
        )
        .await;
        assert_eq!(removed, Ok(Value::Null));
        assert!(!Path::new(&made.path).exists());
    }

    #[tokio::test]
    async fn a_worktree_is_made_on_what_the_remote_names_once_fetched() {
        let dir = tempfile::tempdir().unwrap();
        let (hub, clone) = (dir.path().join("hub"), dir.path().join("clone"));
        std::fs::create_dir(&hub).unwrap();
        repository(&hub);
        git(dir.path(), &["clone", "-q", "hub", "clone"]);
        std::fs::write(hub.join("b.txt"), "two\n").unwrap();
        git(&hub, &["add", "."]);
        git(&hub, &["commit", "-q", "-m", "second"]);
        git(&hub, &["update-ref", "refs/pull/12/head", "HEAD"]);

        let made = ask(
            Provider { vcs: Vcs::Git },
            Request::CreateWorktree {
                path: clone.display().to_string(),
                name: "pr-12".into(),
                from: Some(Fetched::Reference {
                    remote: "origin".into(),
                    reference: "refs/pull/12/head".into(),
                }),
            },
        )
        .await
        .unwrap();

        let path = made["path"].as_str().unwrap();
        assert!(Path::new(path).join("b.txt").exists());
    }

    #[tokio::test]
    async fn git_makes_a_git_worktree_though_jj_keeps_the_repository_too() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        std::fs::create_dir(dir.path().join(".jj")).unwrap();

        let made = ask(
            Provider { vcs: Vcs::Git },
            Request::CreateWorktree {
                path: dir.path().display().to_string(),
                name: "fix".into(),
                from: None,
            },
        )
        .await
        .unwrap();

        let listed = std::process::Command::new("git")
            .args(["worktree", "list", "--porcelain"])
            .current_dir(dir.path())
            .output()
            .unwrap();
        let path = made["path"].as_str().unwrap();
        assert!(String::from_utf8_lossy(&listed.stdout).contains(path));
    }

    #[tokio::test]
    async fn a_worktree_is_made_of_the_repository_a_linked_folder_leads_to() {
        let dir = tempfile::tempdir().unwrap();
        let (outer, inner) = (dir.path().join("outer"), dir.path().join("inner"));
        for repo in [&outer, &inner] {
            std::fs::create_dir(repo).unwrap();
            repository(repo);
        }
        std::os::unix::fs::symlink(&inner, outer.join("link")).unwrap();

        let made = ask(
            Provider { vcs: Vcs::Git },
            Request::CreateWorktree {
                path: outer.join("link").display().to_string(),
                name: "fix".into(),
                from: None,
            },
        )
        .await
        .unwrap();

        let listed = std::process::Command::new("git")
            .args(["worktree", "list", "--porcelain"])
            .current_dir(&inner)
            .output()
            .unwrap();
        let path = made["path"].as_str().unwrap();
        assert!(String::from_utf8_lossy(&listed.stdout).contains(path));
    }

    #[tokio::test]
    async fn a_relative_path_or_a_request_it_does_not_know_is_refused() {
        let provider = Provider { vcs: Vcs::Git };

        let relative = ask(provider, Request::Root { path: "src".into() }).await;
        let unknown = provider.answer(json!({"call": "dance"})).await;

        assert_eq!(relative.unwrap_err().code, RpcError::INVALID_PARAMS);
        assert_eq!(unknown.unwrap_err().code, RpcError::INVALID_PARAMS);
    }
    #[tokio::test]
    async fn planning_a_remote_branch_uses_its_name_without_fetching_or_creating_folders() {
        let dir = tempfile::tempdir().unwrap();
        repository(dir.path());
        git(dir.path(), &["config", "wt.basedir", "future/trees"]);
        let plan = ask(
            Provider { vcs: Vcs::Git },
            Request::PlanWorktree {
                path: dir.path().display().to_string(),
                name: "different-display-name".into(),
                from: Some(Fetched::Branch {
                    remote: "not-configured".into(),
                    branch: "topic".into(),
                }),
            },
        )
        .await
        .unwrap();
        assert!(Path::new(plan["path"].as_str().unwrap()).ends_with("topic"));
        assert!(!dir.path().join("future").exists());
    }
    #[tokio::test]
    async fn a_local_base_is_resolved_by_each_provider_before_a_worktree_is_made() {
        for vcs in [Vcs::Git, Vcs::Jj] {
            let dir = tempfile::tempdir().unwrap();
            repository(dir.path());
            std::fs::write(dir.path().join("later.txt"), "later\n").unwrap();
            git(dir.path(), &["add", "."]);
            git(dir.path(), &["commit", "-q", "-m", "later"]);
            let revision = match vcs {
                Vcs::Git => "HEAD~1",
                Vcs::Jj => {
                    let output = std::process::Command::new("jj")
                        .args(["git", "init", "--colocate", "."])
                        .current_dir(dir.path())
                        .output()
                        .unwrap();
                    assert!(
                        output.status.success(),
                        "{}",
                        String::from_utf8_lossy(&output.stderr)
                    );
                    "@--"
                }
            };
            let provider = Provider { vcs };
            let made = provider
                .answer(json!({
                    "call": "create_worktree", "path": dir.path(), "name": "earlier",
                    "from": {"kind": "revision", "revision": revision}
                }))
                .await
                .unwrap();
            let made: Made = serde_json::from_value(made).unwrap();
            assert!(Path::new(&made.path).join("a.txt").exists(), "{vcs:?}");
            assert!(!Path::new(&made.path).join("later.txt").exists(), "{vcs:?}");
            ask(
                provider,
                Request::RemoveWorktree {
                    worktree: made.worktree,
                },
            )
            .await
            .unwrap();
            let invalid = provider
                .answer(json!({
                    "call": "create_worktree", "path": dir.path(), "name": "invalid",
                    "from": {"kind": "revision", "revision": "does-not-exist"}
                }))
                .await;
            assert!(invalid.is_err(), "{vcs:?}");
            let plan = ask(
                provider,
                Request::PlanWorktree {
                    path: dir.path().display().to_string(),
                    name: "invalid".into(),
                    from: None,
                },
            )
            .await
            .unwrap();
            assert!(!Path::new(plan["path"].as_str().unwrap()).exists());
        }
    }
    #[tokio::test]
    async fn repository_identity_is_shared_by_git_and_jj_worktrees_without_snapshotting() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("repo");
        std::fs::create_dir(&source).unwrap();
        repository(&source);
        let jj = |path: &Path, args: &[&str]| {
            let output = std::process::Command::new("jj")
                .args(args)
                .current_dir(path)
                .env("JJ_USER", "Test")
                .env("JJ_EMAIL", "test@example.invalid")
                .output()
                .unwrap();
            assert!(
                output.status.success(),
                "{}",
                String::from_utf8_lossy(&output.stderr)
            );
            String::from_utf8(output.stdout).unwrap().trim().to_string()
        };
        jj(&source, &["git", "init", "--colocate", "."]);
        let git_child = worktree::create_as(Backend::Git, &source, "git-child", None, "git child")
            .await
            .unwrap();
        let jj_child = worktree::create_as(Backend::Jj, &source, "jj-child", None, "jj child")
            .await
            .unwrap();
        let plain_child = dir.path().join("plain-child");
        jj(
            &source,
            &[
                "workspace",
                "add",
                "--no-colocate",
                "--name",
                "plain-child",
                plain_child.to_str().unwrap(),
            ],
        );
        assert!(!plain_child.join(".git").exists());
        std::fs::write(source.join("unsnapshotted.txt"), "not committed\n").unwrap();
        let revision = [
            "--ignore-working-copy",
            "--at-operation=@",
            "log",
            "-r",
            "@",
            "--no-graph",
            "-T",
            "commit_id",
        ];
        let before = jj(&source, &revision);
        let mut identities = Vec::new();
        for (vcs, path) in [
            (Vcs::Git, &source),
            (Vcs::Jj, &source),
            (Vcs::Git, &git_child.path),
            (Vcs::Jj, &jj_child.path),
            (Vcs::Jj, &plain_child),
        ] {
            let id = (Provider { vcs })
                .answer(json!({"call":"identify", "path":path}))
                .await
                .unwrap();
            assert!(id.as_str().is_some_and(|id| !id.is_empty()));
            identities.push(id);
        }
        assert!(identities.iter().all(|id| id == &identities[0]));
        assert_eq!(jj(&source, &revision), before);
        let other = dir.path().join("other");
        std::fs::create_dir(&other).unwrap();
        repository(&other);
        let other = (Provider { vcs: Vcs::Git })
            .answer(json!({"call":"identify", "path":other}))
            .await
            .unwrap();
        assert_ne!(other, identities[0]);
        worktree::remove(&git_child).await.unwrap();
        worktree::remove(&jj_child).await.unwrap();
    }
}
