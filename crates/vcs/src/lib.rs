//! What adroit reads of and makes in repositories: through jj in a jj
//! repository, through git otherwise, and the repositories ghq keeps.

use std::path::{Path, PathBuf};

use tokio::process::Command;

mod changed;
mod discover;
pub mod ghq;
pub mod git;
mod jj;
mod model;
mod view;
pub mod worktree;

pub use changed::*;
pub use discover::*;
pub use model::*;
pub use view::*;

/// The most diff lines read; the rest is cut.
pub const DIFF_LINES: usize = 2000;

/// The most files [`Repo::files`] lists.
pub const FILES: usize = 5000;

/// The most diff bytes read, for a diff of few but very long lines.
pub const DIFF_BYTES: usize = 1 << 20;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("cannot run {program}: {source}")]
    Spawn {
        program: String,
        source: std::io::Error,
    },
    #[error("{program} failed: {stderr}")]
    Failed { program: String, stderr: String },
}

/// The version control a directory belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Backend {
    Git,
    Jj,
}

impl Backend {
    /// The version control of the nearest directory above `dir` holding
    /// `.jj` or `.git`: jj when it holds `.jj`, as a colocated one also
    /// does; `None` outside both.
    pub fn of(dir: impl AsRef<Path>) -> Option<Backend> {
        Backend::root(dir.as_ref()).map(|(backend, _)| backend)
    }

    /// The version control of `dir` and the root of the worktree holding it.
    fn root(dir: &Path) -> Option<(Backend, &Path)> {
        let found = dir
            .ancestors()
            .find(|d| d.join(".jj").is_dir() || d.join(".git").exists())?;
        let backend = if found.join(".jj").is_dir() {
            Backend::Jj
        } else {
            Backend::Git
        };
        Some((backend, found))
    }
}

/// A worktree, read through the version control it belongs to, at its root.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Repo {
    Git(PathBuf),
    Jj(PathBuf),
}

impl Repo {
    /// The worktree holding `path`, from its root, as every path read of it
    /// is relative to: a jj workspace when it belongs to jj, read through git
    /// otherwise, where reading fails outside git.
    pub fn open(path: impl AsRef<Path>) -> Repo {
        let path = path.as_ref();
        match Backend::root(path) {
            Some((Backend::Jj, root)) => Repo::Jj(root.to_path_buf()),
            Some((Backend::Git, root)) => Repo::Git(root.to_path_buf()),
            None => Repo::Git(path.to_path_buf()),
        }
    }

    pub fn path(&self) -> &Path {
        match self {
            Repo::Git(path) | Repo::Jj(path) => path,
        }
    }

    pub fn is_jj(&self) -> bool {
        matches!(self, Repo::Jj(_))
    }

    /// What `spot` shows, read through jj in a jj workspace, through git
    /// otherwise or when jj cannot be run.
    pub async fn load(&self, spot: &Spot, limits: Limits) -> View {
        view::load(self, spot, limits).await
    }

    /// What the version control says of each file of the worktree. git
    /// reads it in a jj workspace too, which jj colocates with git.
    pub async fn marks(&self) -> Marks {
        let root = self.path();
        let changes = git::changes(root).await.unwrap_or_default();
        let ignored = git::ignored(root).await.unwrap_or_default();
        Marks::new(root, &changes, &ignored, self.is_jj())
    }

    /// The files git tracks or would track, relative to the root, at most [`FILES`].
    pub async fn files(&self) -> Result<Files, Error> {
        git::files(self.path()).await
    }

    /// The branches the worktree is on: git's checked out one, or the jj
    /// bookmarks nearest what is being worked on; none when it cannot tell.
    pub async fn branches(&self) -> Vec<String> {
        let read = match self {
            Repo::Git(root) => run("git", &["branch", "--show-current"], Some(root)).await,
            Repo::Jj(root) => {
                run(
                    "jj",
                    &[
                        "log",
                        "--no-graph",
                        "--ignore-working-copy",
                        "-r",
                        "heads(::@ & bookmarks())",
                        "-T",
                        r#"local_bookmarks.map(|b| b.name() ++ "\n").join("")"#,
                    ],
                    Some(root),
                )
                .await
            }
        };
        let mut names: Vec<String> = Vec::new();
        for name in read.unwrap_or_default().lines().map(str::trim) {
            if !name.is_empty() && !names.iter().any(|known| known == name) {
                names.push(name.into());
            }
        }
        names
    }

    /// The repository's remotes, each once: read by git, which a jj
    /// workspace colocates with, and by jj where git cannot read them.
    pub async fn remotes(&self) -> Result<Vec<Remote>, Error> {
        let root = self.path();
        let listed = match (run("git", &["remote", "-v"], Some(root)).await, self) {
            (Ok(listed), _) => listed,
            (Err(_), Repo::Jj(_)) => run("jj", &["git", "remote", "list"], Some(root)).await?,
            (Err(error), Repo::Git(_)) => return Err(error),
        };
        Ok(remotes(&listed))
    }
}

/// A remote of a repository.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Remote {
    pub name: String,
    pub url: String,
}

/// Each remote `git remote -v` or `jj git remote list` names, once.
fn remotes(listed: &str) -> Vec<Remote> {
    let mut found: Vec<Remote> = Vec::new();
    for line in listed.lines() {
        let mut words = line.split_whitespace();
        let (Some(name), Some(url)) = (words.next(), words.next()) else {
            continue;
        };
        if !found.iter().any(|r| r.name == name) {
            found.push(Remote {
                name: name.into(),
                url: url.into(),
            });
        }
    }
    found
}

/// What `program` prints, run with `args` in `cwd`, or why it failed.
async fn run(program: &str, args: &[&str], cwd: Option<&Path>) -> Result<String, Error> {
    run_with(program, args, cwd, &[]).await
}

async fn run_with(
    program: &str,
    args: &[&str],
    cwd: Option<&Path>,
    env: &[(String, String)],
) -> Result<String, Error> {
    let mut cmd = Command::new(program);
    cmd.envs(env.iter().map(|(name, value)| (name, value)));
    // Given nothing to read: a program that reads its input, as
    // `hash-object --stdin` does, would otherwise wait on the caller's.
    cmd.args(args)
        .stdin(std::process::Stdio::null())
        .kill_on_drop(true);
    if let Some(cwd) = cwd {
        cmd.current_dir(cwd);
    }
    let out = cmd.output().await.map_err(|source| Error::Spawn {
        program: program.into(),
        source,
    })?;
    if !out.status.success() {
        return Err(Error::Failed {
            program: program.into(),
            stderr: String::from_utf8_lossy(&out.stderr).trim().to_string(),
        });
    }
    Ok(String::from_utf8_lossy(&out.stdout).into_owned())
}

/// Files listed, relative to the worktree's root.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Files {
    pub paths: Vec<String>,
    /// More were there than were listed.
    pub truncated: bool,
}

/// What [`run`] prints, up to `max_lines` lines and `max_bytes` bytes: the
/// program is killed once either is read, so output past them is never read
/// nor waited for. Whether it would have failed is then unknown, and not told.
async fn run_head(
    program: &str,
    args: &[&str],
    cwd: Option<&Path>,
    max_lines: usize,
    max_bytes: usize,
) -> Result<String, Error> {
    use std::process::Stdio;
    use tokio::io::{AsyncBufReadExt, AsyncReadExt, BufReader};
    let spawn_error = |source| Error::Spawn {
        program: program.into(),
        source,
    };
    let mut cmd = Command::new(program);
    if let Some(cwd) = cwd {
        cmd.current_dir(cwd);
    }
    let mut child = cmd
        .args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .spawn()
        .map_err(spawn_error)?;
    // Read beside the output: a child blocked writing errors no one reads
    // would never finish the output either.
    let mut stderr = child.stderr.take().expect("stderr is piped");
    let errors = tokio::spawn(async move {
        let mut kept = Vec::new();
        let _ = (&mut stderr).take(ERRORS_KEPT).read_to_end(&mut kept).await;
        let _ = tokio::io::copy(&mut stderr, &mut tokio::io::sink()).await;
        kept
    });
    let stdout = child.stdout.take().expect("stdout is piped");
    let limit = u64::try_from(max_bytes).unwrap_or(u64::MAX);
    let mut reader = BufReader::new(stdout.take(limit));
    let mut read = Vec::new();
    let mut lines = 0;
    while lines < max_lines {
        if reader
            .read_until(b'\n', &mut read)
            .await
            .map_err(spawn_error)?
            == 0
        {
            break;
        }
        lines += 1;
    }
    let text = String::from_utf8_lossy(&read).into_owned();
    if lines == max_lines || reader.get_ref().limit() == 0 {
        let _ = child.start_kill();
        let _ = child.wait().await;
        return Ok(text);
    }
    let status = child.wait().await.map_err(spawn_error)?;
    if !status.success() {
        let errors = errors.await.unwrap_or_default();
        return Err(Error::Failed {
            program: program.into(),
            stderr: String::from_utf8_lossy(&errors).trim().to_string(),
        });
    }
    Ok(text)
}

/// The most of a capped command's errors kept to report.
const ERRORS_KEPT: u64 = 64 * 1024;

/// The absolute path `path` names, with every link resolved.
#[cfg(not(windows))]
fn canonicalize(path: impl AsRef<Path>) -> std::io::Result<PathBuf> {
    std::fs::canonicalize(path)
}

/// The absolute path `path` names, with every link resolved, written as
/// people and programs write it: Windows gives it as a verbatim path, which
/// a shell shows as it is and many programs refuse.
#[cfg(windows)]
fn canonicalize(path: impl AsRef<Path>) -> std::io::Result<PathBuf> {
    let path = std::fs::canonicalize(path)?;
    let text = path.to_string_lossy();
    Ok(if let Some(share) = text.strip_prefix(r"\\?\UNC\") {
        PathBuf::from(format!(r"\\{share}"))
    } else if let Some(local) = text
        .strip_prefix(r"\\?\")
        .filter(|rest| rest.as_bytes().get(1) == Some(&b':'))
    {
        PathBuf::from(local)
    } else {
        path
    })
}

#[cfg(test)]
mod tests {
    use std::time::Duration;

    use super::*;

    #[test]
    fn remotes_are_read_once_each_from_git_s_and_jj_s_listings() {
        let git = "origin\tgit@github.com:o/r.git (fetch)\norigin\tgit@github.com:o/r.git (push)\n";
        assert_eq!(
            remotes(git),
            [Remote {
                name: "origin".into(),
                url: "git@github.com:o/r.git".into()
            }]
        );
        let jj = "origin https://github.com/o/r.git\nupstream https://github.com/u/r.git\n";
        assert_eq!(remotes(jj).len(), 2);
    }

    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("adroit-vcs-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn a_directory_is_jj_s_when_the_nearest_repository_above_it_is() {
        let dir = scratch("detect");
        for d in [
            "jj/.jj",
            "jj/src",
            "colo/.jj",
            "colo/.git",
            "jj/wt/.git",
            "plain/.git",
        ] {
            std::fs::create_dir_all(dir.join(d)).unwrap();
        }
        assert_eq!(Backend::of(dir.join("jj/src")), Some(Backend::Jj));
        assert_eq!(Backend::of(dir.join("colo")), Some(Backend::Jj));
        // A git worktree inside a jj repository is git's.
        assert_eq!(Backend::of(dir.join("jj/wt")), Some(Backend::Git));
        assert_eq!(Backend::of(dir.join("plain")), Some(Backend::Git));
        assert!(Repo::open(dir.join("jj/src")).is_jj());
        assert!(!Repo::open(dir.join("plain")).is_jj());
    }

    #[tokio::test]
    async fn a_worktree_opened_at_a_deep_subdirectory_is_read_from_its_root() {
        let dir = tempfile::tempdir().unwrap();
        let root = canonicalize(dir.path()).unwrap();
        let ok = std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(&root)
            .status()
            .unwrap()
            .success();
        assert!(ok);
        std::fs::create_dir_all(root.join("sub/deep")).unwrap();
        std::fs::write(root.join("top.txt"), "top\n").unwrap();
        std::fs::write(root.join("sub/deep/u.txt"), "under\n").unwrap();

        let repo = Repo::open(root.join("sub/deep"));

        assert_eq!(repo.path(), root);
        let marks = repo.marks().await;
        assert_eq!(marks.of(root.join("top.txt"), false), Some('?'));
        assert_eq!(marks.of(root.join("sub/deep/u.txt"), false), Some('?'));
        let mut files = repo.files().await.unwrap().paths;
        files.sort();
        assert_eq!(files, ["sub/deep/u.txt", "top.txt"]);
        let under = Change {
            status: "??".into(),
            path: "sub/deep/u.txt".into(),
            from: None,
        };
        let limits = Limits {
            diff_lines: DIFF_LINES,
            log_commits: 10,
        };
        let diff = repo
            .load(&Spot::Diff(Rev::WorkingCopy, under), limits)
            .await;
        assert!(
            matches!(diff.listing, Ok(Listing::Diff(ref lines)) if lines.last().is_some_and(|l| l.text == "+under")),
            "{:?}",
            diff.listing
        );
    }

    #[tokio::test]
    #[cfg_attr(windows, ignore = "runs Unix programs")]
    async fn output_past_its_line_cap_is_not_waited_for() {
        let got = tokio::time::timeout(
            Duration::from_secs(5),
            run_head("yes", &["+a"], None, 3, usize::MAX),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(got, "+a\n+a\n+a\n");
    }

    #[tokio::test]
    #[cfg_attr(windows, ignore = "runs Unix programs")]
    async fn more_errors_than_a_pipe_holds_do_not_stall_the_output() {
        let got = tokio::time::timeout(
            Duration::from_secs(5),
            run_head(
                "sh",
                &["-c", "head -c 200000 /dev/zero >&2; echo done"],
                None,
                10,
                usize::MAX,
            ),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(got, "done\n");
    }

    #[tokio::test]
    #[cfg_attr(windows, ignore = "runs Unix programs")]
    async fn output_past_its_byte_cap_is_not_waited_for() {
        let got = tokio::time::timeout(
            Duration::from_secs(5),
            run_head("yes", &["a long line"], None, usize::MAX, 8),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(got, "a long l");
    }

    #[tokio::test]
    #[cfg_attr(windows, ignore = "runs Unix programs")]
    async fn output_within_its_caps_comes_whole() {
        assert_eq!(
            run_head("printf", &["a\\nb"], None, 3, 100).await.unwrap(),
            "a\nb"
        );
    }

    #[tokio::test]
    #[cfg_attr(windows, ignore = "runs Unix programs")]
    async fn a_failure_within_the_caps_is_reported() {
        assert!(matches!(
            run_head("false", &[], None, 3, 100).await,
            Err(Error::Failed { .. })
        ));
    }

    fn sh(dir: &Path, program: &str, args: &[&str]) {
        let ok = std::process::Command::new(program)
            .args(args)
            .current_dir(dir)
            .env("JJ_USER", "t")
            .env("JJ_EMAIL", "t@example.com")
            .env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", "commit.gpgsign")
            .env("GIT_CONFIG_VALUE_0", "false")
            .env("GIT_AUTHOR_NAME", "t")
            .env("GIT_AUTHOR_EMAIL", "t@example.com")
            .env("GIT_COMMITTER_NAME", "t")
            .env("GIT_COMMITTER_EMAIL", "t@example.com")
            .status()
            .unwrap()
            .success();
        assert!(ok, "{program} {args:?}");
    }

    #[tokio::test]
    async fn a_git_worktree_is_on_the_branch_it_checked_out() {
        let dir = tempfile::tempdir().unwrap();
        let root = canonicalize(dir.path()).unwrap();
        sh(&root, "git", &["init", "-q", "-b", "fix-login"]);
        sh(
            &root,
            "git",
            &["commit", "-q", "--allow-empty", "-m", "base"],
        );

        assert_eq!(Repo::open(&root).branches().await, ["fix-login"]);

        sh(&root, "git", &["checkout", "-q", "--detach"]);
        assert!(Repo::open(&root).branches().await.is_empty());
    }

    #[tokio::test]
    async fn a_jj_workspace_is_on_the_bookmarks_nearest_what_it_works_on() {
        let dir = tempfile::tempdir().unwrap();
        let root = canonicalize(dir.path()).unwrap();
        sh(&root, "jj", &["git", "init", "--colocate"]);
        sh(&root, "jj", &["describe", "-m", "base"]);
        sh(&root, "jj", &["bookmark", "create", "old", "-r", "@"]);
        sh(&root, "jj", &["new", "-m", "topic"]);
        sh(&root, "jj", &["bookmark", "create", "topic", "-r", "@"]);
        sh(&root, "jj", &["new"]);

        assert_eq!(Repo::open(&root).branches().await, ["topic"]);
    }
}
