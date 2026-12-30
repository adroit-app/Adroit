//! New worktrees for sessions to work in: a jj workspace where the directory
//! belongs to jj, a Git worktree where it belongs to Git alone.
use std::{
    ffi::OsStr,
    path::{Component, Path, PathBuf},
    process::Stdio,
    time::Duration,
};

use crate::Backend;

type Result<T> = std::result::Result<T, String>;

/// Serialized, it is all [`remove`] needs, so whoever made it can keep it.
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Worktree {
    pub path: PathBuf,
    /// The full commit the worktree starts from.
    pub base: String,
    backend: Backend,
    root: PathBuf,
    native: String,
    /// The branch, or jj's bookmark, made for it, which goes with it.
    branch: Option<String>,
    /// The change jj made for it; none for Git, or when it could not be read.
    change: Option<Change>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
struct Change {
    commit: String,
    /// The repository's operation that was the last once it was made.
    operation: String,
}

/// The most operations of a repository looked through for what was done in a
/// worktree.
const OPERATIONS: usize = 100;

/// The folder a worktree would use, without creating or reserving it.
pub async fn planned_as(
    backend: Backend,
    source: impl AsRef<Path>,
    name: impl AsRef<str>,
) -> Result<PathBuf> {
    Ok(Spot::find(source.as_ref(), name.as_ref(), Some(backend))
        .await?
        .path)
}

/// The Git store the backend uses, as a shared opaque repository identity.
pub async fn repository_id_as(backend: Backend, source: impl AsRef<Path>) -> Result<String> {
    let (_, root, repository) = identify(source.as_ref(), Some(backend)).await?;
    let store = match backend {
        Backend::Git => repository,
        Backend::Jj => root.join(jj(&root, &["git".as_ref(), "root".as_ref()]).await?.trim()),
    };
    Ok(format!("git:{}", canonical(&store)?.display()))
}

/// Makes a worktree named `name` of the repository holding `source`, starting
/// from `base`, or from `source`'s current change or commit when none is given.
pub async fn create(
    source: impl AsRef<Path>,
    name: impl AsRef<str>,
    base: Option<&str>,
    description: impl AsRef<str>,
) -> Result<Worktree> {
    create_through(None, source, name, base, description).await
}

/// [`create`], through `backend` rather than the version control the
/// repository is found to belong to: a colocated jj repository is also git's.
pub async fn create_as(
    backend: Backend,
    source: impl AsRef<Path>,
    name: impl AsRef<str>,
    base: Option<&str>,
    description: impl AsRef<str>,
) -> Result<Worktree> {
    create_through(Some(backend), source, name, base, description).await
}

async fn create_through(
    backend: Option<Backend>,
    source: impl AsRef<Path>,
    name: impl AsRef<str>,
    base: Option<&str>,
    description: impl AsRef<str>,
) -> Result<Worktree> {
    let (source, name, description) = (source.as_ref(), name.as_ref(), description.as_ref());
    let spot = Spot::find(source, name, backend).await?;
    let default = match spot.backend {
        Backend::Jj => "@",
        Backend::Git => "HEAD",
    };
    let base = revision(
        &spot.source,
        spot.backend,
        base.unwrap_or(default),
        base.is_none(),
    )
    .await?;
    spot.make(&base, description).await?;
    let branch = (spot.backend == Backend::Git).then(|| spot.native.clone());
    Ok(spot.with(base, branch).await)
}

/// Makes a worktree named `name` of the repository holding `source`, through
/// `backend` when one is given, at what `remote` names `reference`: fetched
/// first as a new branch of the worktree's own name, which jj sees too.
pub async fn create_fetched(
    backend: Option<Backend>,
    source: impl AsRef<Path>,
    name: impl AsRef<str>,
    remote: impl AsRef<str>,
    reference: impl AsRef<str>,
    description: impl AsRef<str>,
) -> Result<Worktree> {
    let (remote, reference) = (remote.as_ref(), reference.as_ref());
    let spot = Spot::find(source.as_ref(), name.as_ref(), backend).await?;
    let native = spot.native.clone();
    // A branch of its own: a remote's branch of the same name is not taken.
    let branch = format!("refs/heads/{native}");
    spot.fetch(remote, reference, &branch).await?;
    let base = match spot.backend {
        Backend::Jj => {
            let bookmark = format!("bookmarks(exact:{})", revset_string(&native));
            let base = revision(&spot.source, spot.backend, &bookmark, false).await?;
            spot.workspace(&base, description.as_ref()).await?;
            base
        }
        Backend::Git => {
            let base = revision(&spot.source, spot.backend, &branch, false).await?;
            spot.git(&[spot.path.as_os_str(), native.as_ref()]).await?;
            base
        }
    };
    Ok(spot.with(base, Some(native)).await)
}

/// Makes a worktree of the repository holding `source`, through `backend`
/// when one is given, on its branch `branch`, as `remote` has it once
/// fetched: git checks the branch out there, made to track `remote`'s when
/// there is none yet; jj tracks `remote`'s bookmark and starts a workspace on
/// it, its change described as `description`.
pub async fn create_on_branch(
    backend: Option<Backend>,
    source: impl AsRef<Path>,
    branch: impl AsRef<str>,
    remote: impl AsRef<str>,
    description: impl AsRef<str>,
) -> Result<Worktree> {
    let (source, branch, remote) = (source.as_ref(), branch.as_ref(), remote.as_ref());
    let description = description.as_ref();
    let spot = Spot::find(source, branch, backend).await?;
    let tracked = format!("refs/remotes/{remote}/{branch}");
    spot.fetch(remote, &format!("+refs/heads/{branch}"), &tracked)
        .await?;
    match spot.backend {
        Backend::Jj => {
            let at = format!("{branch}@{remote}");
            // A bookmark tracked already says so and stays as it is.
            let _ = command(
                &spot.root,
                "jj",
                &[
                    "--no-pager".as_ref(),
                    "bookmark".as_ref(),
                    "track".as_ref(),
                    at.as_ref(),
                ],
            )
            .await;
            let bookmark = remote_bookmark(branch, remote);
            let base = revision(&spot.source, spot.backend, &bookmark, false).await?;
            spot.workspace(&base, description).await?;
            Ok(spot.with(base, None).await)
        }
        Backend::Git => {
            // Named in full: a tag of the same short name would come first.
            let local = format!("refs/heads/{branch}");
            let base = revision(&spot.source, spot.backend, &tracked, false).await?;
            let has = command(
                &spot.root,
                "git",
                &[
                    "show-ref".as_ref(),
                    "--verify".as_ref(),
                    "--quiet".as_ref(),
                    local.as_ref(),
                ],
            )
            .await
            .is_ok();
            if has {
                let at = revision(&spot.source, spot.backend, &local, false).await?;
                if at != base {
                    return Err(format!(
                        "the branch {branch} is at {at}, not at {tracked}'s {base}"
                    ));
                }
                spot.git(&[spot.path.as_os_str(), branch.as_ref()]).await?;
                Ok(spot.with(base, None).await)
            } else {
                // A branch the remote's configured fetch leaves out, as a
                // single branch's clone does, git would not track.
                if !fetches(&spot.root, remote, branch).await? {
                    command(
                        &spot.root,
                        "git",
                        &[
                            "remote".as_ref(),
                            "set-branches".as_ref(),
                            "--add".as_ref(),
                            remote.as_ref(),
                            branch.as_ref(),
                        ],
                    )
                    .await?;
                }
                spot.git(&[
                    "--track".as_ref(),
                    "-b".as_ref(),
                    branch.as_ref(),
                    spot.path.as_os_str(),
                    tracked.as_ref(),
                ])
                .await?;
                Ok(spot.with(base, Some(branch.to_string())).await)
            }
        }
    }
}

/// Whether `remote`'s configured fetch keeps its branch `branch` as
/// `remote`'s.
async fn fetches(root: &Path, remote: &str, branch: &str) -> Result<bool> {
    let key = format!("remote.{remote}.fetch");
    let args: &[&OsStr] = &["config".as_ref(), "--get-all".as_ref(), key.as_ref()];
    let configured = output(root, "git", args).await?;
    let (one, all) = (
        (
            format!("refs/heads/{branch}"),
            format!("refs/remotes/{remote}/{branch}"),
        ),
        (
            "refs/heads/*".to_string(),
            format!("refs/remotes/{remote}/*"),
        ),
    );
    Ok(String::from_utf8_lossy(&configured.stdout)
        .lines()
        .filter_map(|spec| spec.trim_start_matches('+').split_once(':'))
        .any(|(from, to)| (from, to) == (&one.0, &one.1) || (from, to) == (&all.0, &all.1)))
}

/// The revset of `remote`'s bookmark `branch`, quoted: a branch may hold what
/// a revset reads as its own.
fn remote_bookmark(branch: &str, remote: &str) -> String {
    format!(
        "remote_bookmarks(exact:{}, exact:{})",
        revset_string(branch),
        revset_string(remote)
    )
}

/// `text` as a string literal of a jj revset.
fn revset_string(text: &str) -> String {
    let mut quoted = String::from('"');
    for c in text.chars() {
        if matches!(c, '"' | '\\') {
            quoted.push('\\');
        }
        quoted.push(c);
    }
    quoted.push('"');
    quoted
}

/// Where a new worktree goes: a free directory named after it beside the
/// repository's others.
struct Spot {
    source: PathBuf,
    backend: Backend,
    root: PathBuf,
    path: PathBuf,
    native: String,
}

impl Spot {
    async fn find(source: &Path, name: &str, backend: Option<Backend>) -> Result<Self> {
        let source = canonical(source)?;
        let (backend, root, repository) = identify(&source, backend).await?;
        let slug = slug(name);
        let parent = destination(&base_directory(&root, &repository, backend).await?)?;
        // Free both as a directory and as the branch or workspace named after
        // it: one left behind by a worktree taken back would refuse the name.
        let mut n = 1;
        let (path, native) = loop {
            let native = match n {
                1 => slug.clone(),
                n => format!("{slug}-{n}"),
            };
            n += 1;
            let path = parent.join(&native);
            if !exists(&path)? && !named(&root, backend, &native).await? {
                break (path, native);
            }
        };
        Ok(Self {
            source,
            backend,
            root,
            path,
            native,
        })
    }

    fn prepare(&self) -> Result<()> {
        let parent = self.path.parent().ok_or("the worktree has no parent")?;
        std::fs::create_dir_all(parent)
            .map_err(|error| format!("cannot create {}: {error}", parent.display()))
    }

    async fn workspace(&self, base: &str, description: &str) -> Result<()> {
        self.prepare()?;
        command(
            &self.root,
            "jj",
            &[
                "--no-pager".as_ref(),
                "workspace".as_ref(),
                "add".as_ref(),
                "--name".as_ref(),
                self.native.as_ref(),
                "--revision".as_ref(),
                base.as_ref(),
                "--message".as_ref(),
                description.as_ref(),
                self.path.as_os_str(),
            ],
        )
        .await?;
        Ok(())
    }

    /// Makes the worktree from `base`, on a branch of its own name for git.
    async fn make(&self, base: &str, description: &str) -> Result<()> {
        match self.backend {
            Backend::Jj => self.workspace(base, description).await,
            Backend::Git => {
                self.git(&[
                    "-b".as_ref(),
                    self.native.as_ref(),
                    self.path.as_os_str(),
                    base.as_ref(),
                ])
                .await
            }
        }
    }

    /// Fetches what `remote` names `reference` into the ref `into`, through
    /// the git repository jj keeps when it is jj's; a `reference` that starts
    /// with `+` may move `into` wherever.
    async fn fetch(&self, remote: &str, reference: &str, into: &str) -> Result<()> {
        let refspec = format!("{reference}:{into}");
        let store = match self.backend {
            Backend::Jj => Some(jj(&self.root, &["git".as_ref(), "root".as_ref()]).await?),
            Backend::Git => None,
        };
        let mut args: Vec<&OsStr> = Vec::new();
        if let Some(store) = &store {
            args.extend::<[&OsStr; 2]>(["--git-dir".as_ref(), store.trim().as_ref()]);
        }
        args.extend::<[&OsStr; 6]>([
            "fetch".as_ref(),
            "-q".as_ref(),
            "--no-tags".as_ref(),
            "--".as_ref(),
            remote.as_ref(),
            refspec.as_ref(),
        ]);
        command(&self.root, "git", &args).await?;
        if self.backend == Backend::Jj {
            jj(&self.root, &["git".as_ref(), "import".as_ref()]).await?;
        }
        Ok(())
    }

    async fn git(&self, args: &[&OsStr]) -> Result<()> {
        self.prepare()?;
        let all: Vec<&OsStr> = ["worktree".as_ref(), "add".as_ref()]
            .into_iter()
            .chain(args.iter().copied())
            .collect();
        command(&self.root, "git", &all).await?;
        Ok(())
    }

    async fn with(self, base: String, branch: Option<String>) -> Worktree {
        let change = match self.backend {
            Backend::Jj => Change::of(&self.root, &self.native).await.ok(),
            Backend::Git => None,
        };
        Worktree {
            path: self.path,
            base,
            backend: self.backend,
            root: self.root,
            native: self.native,
            branch,
            change,
        }
    }
}

impl Change {
    async fn of(root: &Path, workspace: &str) -> Result<Self> {
        let operation = operations(root, 1).await?.pop();
        let operation = operation.ok_or("jj told no operation")?;
        Ok(Self {
            commit: Self::at(root, workspace, &operation).await?,
            operation,
        })
    }

    /// The commit `workspace` had checked out at `operation`.
    async fn at(root: &Path, workspace: &str, operation: &str) -> Result<String> {
        let operation = format!("--at-operation={operation}");
        let revision = format!("--revisions={}@", revset_string(workspace));
        command(
            root,
            "jj",
            &[
                "--no-pager".as_ref(),
                "--color=never".as_ref(),
                "--ignore-working-copy".as_ref(),
                operation.as_ref(),
                "log".as_ref(),
                "--no-graph".as_ref(),
                revision.as_ref(),
                "-T".as_ref(),
                "commit_id".as_ref(),
            ],
        )
        .await
    }
}

/// The last operations of the repository at `root`, the newest first.
async fn operations(root: &Path, most: usize) -> Result<Vec<String>> {
    let most = format!("--limit={most}");
    let told = jj(
        root,
        &[
            "operation".as_ref(),
            "log".as_ref(),
            "--no-graph".as_ref(),
            most.as_ref(),
            "-T".as_ref(),
            "id ++ \"\\n\"".as_ref(),
        ],
    )
    .await?;
    Ok(told.lines().map(str::to_string).collect())
}

/// Undoes `create` for a worktree nothing has worked in yet: the directory,
/// the worktree or workspace, and the branch or change made for it. One that
/// is not as it was made is left whole, and what differs is the error.
pub async fn remove(worktree: &Worktree) -> Result<()> {
    untouched(worktree).await?;
    let native: &OsStr = worktree.native.as_ref();
    match worktree.backend {
        Backend::Jj => {
            let change = format!("{}@", worktree.native);
            command(
                &worktree.root,
                "jj",
                &["--no-pager".as_ref(), "abandon".as_ref(), change.as_ref()],
            )
            .await?;
            command(
                &worktree.root,
                "jj",
                &[
                    "--no-pager".as_ref(),
                    "workspace".as_ref(),
                    "forget".as_ref(),
                    native,
                ],
            )
            .await?;
            if exists(&worktree.path)? {
                std::fs::remove_dir_all(&worktree.path).map_err(|error| {
                    format!("cannot remove {}: {error}", worktree.path.display())
                })?;
            }
            if let Some(branch) = &worktree.branch {
                let bookmark = format!("exact:{}", revset_string(branch));
                command(
                    &worktree.root,
                    "jj",
                    &[
                        "--no-pager".as_ref(),
                        "bookmark".as_ref(),
                        "delete".as_ref(),
                        bookmark.as_ref(),
                    ],
                )
                .await?;
            }
        }
        Backend::Git => {
            command(
                &worktree.root,
                "git",
                &[
                    "worktree".as_ref(),
                    "remove".as_ref(),
                    worktree.path.as_os_str(),
                ],
            )
            .await?;
            if let Some(branch) = &worktree.branch {
                command(
                    &worktree.root,
                    "git",
                    &["branch".as_ref(), "-D".as_ref(), branch.as_ref()],
                )
                .await?;
            }
        }
    }
    Ok(())
}

/// Whether `worktree` holds nothing but what it was made with, ignored files
/// and commits since dropped included, or how it differs.
async fn untouched(worktree: &Worktree) -> Result<()> {
    if let Some(branch) = &worktree.branch {
        let named = match worktree.backend {
            Backend::Git => format!("refs/heads/{branch}"),
            Backend::Jj => format!("bookmarks(exact:{})", revset_string(branch)),
        };
        if revision(&worktree.root, worktree.backend, &named, false).await? != worktree.base {
            return Err(format!("{branch} is no longer where it was made"));
        }
    }
    match worktree.backend {
        Backend::Git => untouched_by_git(worktree).await,
        Backend::Jj => untouched_by_jj(worktree).await,
    }
}

async fn untouched_by_git(worktree: &Worktree) -> Result<()> {
    let path = &worktree.path;
    // Its first entry tells that it is whole: Git drops the oldest ones.
    let reflog = command(
        path,
        "git",
        &[
            "rev-parse".as_ref(),
            "--path-format=absolute".as_ref(),
            "--git-path".as_ref(),
            "logs/HEAD".as_ref(),
        ],
    )
    .await?;
    let reflog = std::fs::read_to_string(reflog.trim_end_matches('\n'))
        .map_err(|error| format!("what was checked out in it cannot be read: {error}"))?;
    let mut been = reflog.lines().map(|line| line.split(' '));
    let whole = been.next().is_some_and(|mut first| {
        first
            .next()
            .is_some_and(|from| from.bytes().all(|byte| byte == b'0'))
            && first.next() == Some(&worktree.base)
    });
    let stayed = been.all(|entry| entry.take(2).all(|commit| commit == worktree.base));
    let head = revision(path, Backend::Git, "HEAD", false).await?;
    if head != worktree.base || !whole || !stayed {
        return Err("commits were made or checked out in it".into());
    }
    let changed = command(
        path,
        "git",
        &[
            "status".as_ref(),
            "--porcelain".as_ref(),
            "--ignored".as_ref(),
            "--untracked-files=all".as_ref(),
            "--ignore-submodules=none".as_ref(),
        ],
    )
    .await?;
    if !changed.is_empty() {
        return Err("files in it were changed or added".into());
    }
    // Git was told not to look at a file marked otherwise.
    let files = command(path, "git", &["ls-files".as_ref(), "-v".as_ref()]).await?;
    if files.lines().any(|file| !file.starts_with("H ")) {
        return Err("Git does not tell whether files in it were changed".into());
    }
    Ok(())
}

async fn untouched_by_jj(worktree: &Worktree) -> Result<()> {
    let path = &worktree.path;
    let made = worktree
        .change
        .as_ref()
        .ok_or("what it was made with is not known")?;
    let run = |args: &'static [&'static str]| {
        let args: Vec<&OsStr> = ["--no-pager", "--color=never"]
            .iter()
            .chain(args)
            .map(OsStr::new)
            .collect();
        async move { command(path, "jj", &args).await }
    };
    // Its change alone: one with others on it is not empty of work.
    let now = run(&[
        "log",
        "--no-graph",
        "--revisions=@::",
        "-T",
        "commit_id ++ \" \" ++ local_bookmarks.join(\" \") ++ \"\\n\"",
    ])
    .await?;
    if now.trim_end() != made.commit {
        return Err("its change is no longer as it was made".into());
    }
    // It may have been left for another change and come back to since.
    let since = operations(&worktree.root, OPERATIONS).await?;
    let first = since
        .iter()
        .position(|operation| *operation == made.operation)
        .ok_or("too much was done in the repository since to tell what was done in it")?;
    for operation in &since[..first] {
        if Change::at(&worktree.root, &worktree.native, operation).await? != made.commit {
            return Err("commits were made or checked out in it".into());
        }
    }
    // jj says nothing of the files it ignores.
    let tracked = run(&["file", "list"]).await?;
    let tracked: std::collections::HashSet<&Path> = tracked.lines().map(Path::new).collect();
    let mut folders = vec![path.clone()];
    while let Some(folder) = folders.pop() {
        let unread = |error| format!("cannot read {}: {error}", folder.display());
        for entry in std::fs::read_dir(&folder).map_err(unread)? {
            let entry = entry.map_err(unread)?;
            let at = entry.path();
            let inner = at.strip_prefix(path).map_err(|error| error.to_string())?;
            if inner == Path::new(".jj") || inner == Path::new(".git") {
                continue;
            }
            if entry.file_type().map_err(unread)?.is_dir() {
                folders.push(at);
            } else if !tracked.contains(inner) {
                return Err("files in it were changed or added".into());
            }
        }
    }
    Ok(())
}

/// The roots of the worktrees linked to the main one at `root`, which is left
/// out, by name; those whose folder is gone too. Git's are read from its
/// folder without running it, as they are asked for again and again.
pub async fn linked_as(backend: Backend, root: impl AsRef<Path>) -> Result<Vec<PathBuf>> {
    let root = root.as_ref();
    let mut linked = if root.join(".git").is_dir() {
        linked_by_git(&root.join(".git/worktrees"))?
    } else if backend == Backend::Jj {
        jj(
            root,
            &[
                "workspace".as_ref(),
                "list".as_ref(),
                "-T".as_ref(),
                "root ++ \"\\n\"".as_ref(),
            ],
        )
        .await?
        .lines()
        .map(PathBuf::from)
        .filter(|path| path.join(".jj/repo").is_file())
        .collect()
    } else {
        Vec::new()
    };
    linked.sort();
    Ok(linked)
}

/// The worktrees `registered`, Git's folder of them, names.
fn linked_by_git(registered: &Path) -> Result<Vec<PathBuf>> {
    let entries = match std::fs::read_dir(registered) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("cannot read {}: {error}", registered.display())),
    };
    Ok(entries
        .filter_map(|entry| {
            let entry = entry.ok()?.path();
            let link = std::fs::read_to_string(entry.join("gitdir")).ok()?;
            let link = std::fs::canonicalize(entry.join(link.trim())).ok()?;
            Some(link.parent()?.to_path_buf())
        })
        .collect())
}

/// Deletes the worktree at `root` with what is not committed in it. Its
/// branch, or the change made in it, stays.
pub async fn delete_as(backend: Backend, root: impl AsRef<Path>) -> Result<()> {
    let root = root.as_ref();
    let (_, top, repository) = identify(root, Some(backend)).await?;
    let main = match backend {
        Backend::Git => top.join(".git").is_dir(),
        Backend::Jj => top.join(".jj/repo").is_dir(),
    };
    if main || top != canonical(root)? {
        return Err(format!("{} is not a linked worktree", root.display()));
    }
    match backend {
        Backend::Git => {
            command(
                &repository,
                "git",
                &[
                    "worktree".as_ref(),
                    "remove".as_ref(),
                    "--force".as_ref(),
                    top.as_os_str(),
                ],
            )
            .await?;
        }
        Backend::Jj => {
            // What was changed since the last command is recorded first, so it
            // stays in the repository.
            command(&top, "jj", &["--no-pager".as_ref(), "status".as_ref()]).await?;
            command(
                &top,
                "jj",
                &[
                    "--no-pager".as_ref(),
                    "workspace".as_ref(),
                    "forget".as_ref(),
                ],
            )
            .await?;
            let colocated = exists(&top.join(".git"))?;
            std::fs::remove_dir_all(&top)
                .map_err(|error| format!("cannot remove {}: {error}", top.display()))?;
            let main = repository.parent().and_then(Path::parent);
            if let Some(main) = main.filter(|_| colocated) {
                command(main, "git", &["worktree".as_ref(), "prune".as_ref()]).await?;
            }
        }
    }
    Ok(())
}

/// Lower-case words joined by dashes, so a session's name can name a directory.
fn slug(name: &str) -> String {
    let words: Vec<String> = name
        .split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_ascii_lowercase)
        .collect();
    if words.is_empty() {
        "session".into()
    } else {
        words.join("-")
    }
}

async fn identify(source: &Path, backend: Option<Backend>) -> Result<(Backend, PathBuf, PathBuf)> {
    match backend.or_else(|| Backend::of(source)) {
        Some(Backend::Jj) => {
            let reported = jj(source, &["root".as_ref()]).await?;
            let root = canonical(Path::new(reported.trim()))?;
            let metadata = root.join(".jj/repo");
            let repository = if metadata.is_dir() {
                metadata
            } else {
                let pointer = std::fs::read_to_string(&metadata)
                    .map_err(|error| format!("cannot read the jj repository identity: {error}"))?;
                root.join(".jj").join(pointer.trim())
            };
            Ok((Backend::Jj, root, canonical(&repository)?))
        }
        Some(Backend::Git) => {
            let reported = command(
                source,
                "git",
                &[
                    "rev-parse".as_ref(),
                    "--path-format=absolute".as_ref(),
                    "--show-toplevel".as_ref(),
                    "--git-common-dir".as_ref(),
                ],
            )
            .await?;
            let lines: Vec<_> = reported.lines().collect();
            let [top, common] = lines.as_slice() else {
                return Err("Git did not report its worktree and repository".into());
            };
            Ok((
                Backend::Git,
                canonical(Path::new(top))?,
                canonical(Path::new(common))?,
            ))
        }
        None => Err(format!(
            "{} is not under version control, so no worktree can be made of it",
            source.display()
        )),
    }
}

async fn output(dir: &Path, program: &str, args: &[&OsStr]) -> Result<std::process::Output> {
    let mut process = tokio::process::Command::new(program);
    process
        .args(args)
        .current_dir(dir)
        .stdin(Stdio::null())
        .kill_on_drop(true);
    for key in [
        "GIT_DIR",
        "GIT_WORK_TREE",
        "GIT_INDEX_FILE",
        "GIT_COMMON_DIR",
    ] {
        process.env_remove(key);
    }
    tokio::time::timeout(Duration::from_secs(30), process.output())
        .await
        .map_err(|_| format!("{program} timed out"))?
        .map_err(|error| format!("cannot start {program}: {error}"))
}

async fn command(dir: &Path, program: &str, args: &[&OsStr]) -> Result<String> {
    let output = output(dir, program, args).await?;
    if !output.status.success() {
        return Err(format!(
            "{program} failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        ));
    }
    String::from_utf8(output.stdout).map_err(|_| format!("{program} returned invalid UTF-8"))
}

async fn jj(dir: &Path, args: &[&OsStr]) -> Result<String> {
    let mut full = vec![
        OsStr::new("--no-pager"),
        OsStr::new("--color=never"),
        OsStr::new("--at-operation=@"),
        OsStr::new("--ignore-working-copy"),
    ];
    full.extend_from_slice(args);
    command(dir, "jj", &full).await
}

/// Where new worktrees go: Git's `wt.basedir` when set, otherwise a sibling
/// of the repository named after it.
async fn base_directory(root: &Path, repository: &Path, backend: Backend) -> Result<PathBuf> {
    let anchor = match backend {
        Backend::Jj => repository
            .parent()
            .filter(|parent| parent.file_name().is_some_and(|name| name == ".jj"))
            .and_then(Path::parent),
        Backend::Git => (repository.file_name().is_some_and(|name| name == ".git"))
            .then(|| repository.parent())
            .flatten(),
    }
    .unwrap_or(root);
    if exists(&root.join(".git"))? {
        let configured = output(
            root,
            "git",
            &[
                "config".as_ref(),
                "--path".as_ref(),
                "--get".as_ref(),
                "wt.basedir".as_ref(),
            ],
        )
        .await?;
        if configured.status.success() {
            let configured = String::from_utf8(configured.stdout)
                .map_err(|_| "the configured worktree base is not UTF-8")?;
            let configured = configured.trim_end_matches('\n');
            if configured.is_empty() || configured.lines().count() != 1 {
                return Err("the configured worktree base must be one nonempty path".into());
            }
            let configured = Path::new(configured);
            return Ok(if configured.is_absolute() {
                configured.into()
            } else {
                anchor.join(configured)
            });
        }
        if configured.status.code() != Some(1) {
            return Err("cannot read the configured worktree base".into());
        }
    }
    Ok(anchor
        .parent()
        .ok_or("the repository has no parent directory")?
        .join(format!(
            "{}-wt",
            anchor.file_name().unwrap_or_default().to_string_lossy()
        )))
}

async fn revision(dir: &Path, backend: Backend, requested: &str, snapshot: bool) -> Result<String> {
    let output = match backend {
        Backend::Jj => {
            let revisions = format!("--revisions={requested}");
            let args: &[&OsStr] = &[
                "--no-pager".as_ref(),
                "--color=never".as_ref(),
                "log".as_ref(),
                revisions.as_ref(),
                "--no-graph".as_ref(),
                "-T".as_ref(),
                "(commit_id ++ \"\\n\")".as_ref(),
            ];
            if snapshot {
                command(dir, "jj", args).await?
            } else {
                jj(dir, args).await?
            }
        }
        Backend::Git => {
            command(
                dir,
                "git",
                &[
                    "rev-parse".as_ref(),
                    "--verify".as_ref(),
                    "--end-of-options".as_ref(),
                    format!("{requested}^{{commit}}").as_ref(),
                ],
            )
            .await?
        }
    };
    let values: Vec<_> = output.lines().collect();
    match values.as_slice() {
        [value]
            if matches!(value.len(), 40 | 64)
                && value.bytes().all(|byte| byte.is_ascii_hexdigit()) =>
        {
            Ok((*value).into())
        }
        _ => Err(format!("{requested} does not name exactly one revision")),
    }
}

/// Whether the repository at `root` already holds a branch (git) or a
/// workspace (jj) called `name`.
async fn named(root: &Path, backend: Backend, name: &str) -> Result<bool> {
    match backend {
        Backend::Git => {
            let branch = format!("refs/heads/{name}");
            let args: &[&OsStr] = &[
                "show-ref".as_ref(),
                "--verify".as_ref(),
                "--quiet".as_ref(),
                branch.as_ref(),
            ];
            Ok(output(root, "git", args).await?.status.success())
        }
        Backend::Jj => {
            let listed = command(
                root,
                "jj",
                &[
                    "--no-pager".as_ref(),
                    "workspace".as_ref(),
                    "list".as_ref(),
                    "-T".as_ref(),
                    "name ++ \"\\n\"".as_ref(),
                ],
            )
            .await?;
            if listed.lines().any(|listed| listed == name) {
                return Ok(true);
            }
            let bookmark = format!("exact:{}", revset_string(name));
            let bookmarks = command(
                root,
                "jj",
                &[
                    "--no-pager".as_ref(),
                    "bookmark".as_ref(),
                    "list".as_ref(),
                    "-T".as_ref(),
                    "if(!remote, name ++ \"\\n\")".as_ref(),
                    bookmark.as_ref(),
                ],
            )
            .await?;
            Ok(bookmarks.lines().any(|listed| listed == name))
        }
    }
}

fn exists(path: &Path) -> Result<bool> {
    match std::fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(format!("cannot inspect {}: {error}", path.display())),
    }
}

fn canonical(path: &Path) -> Result<PathBuf> {
    crate::canonicalize(path).map_err(|error| format!("cannot resolve {}: {error}", path.display()))
}

/// `path` with its existing part resolved, refused inside VCS metadata.
fn destination(path: &Path) -> Result<PathBuf> {
    let inside_metadata = |path: &Path| {
        path.components()
            .any(|part| matches!(part, Component::Normal(name) if name == ".git" || name == ".jj"))
    };
    if !path.is_absolute() || inside_metadata(path) {
        return Err(format!("{} cannot hold worktrees", path.display()));
    }
    let mut parent = path;
    let mut suffix = Vec::new();
    while !exists(parent)? {
        suffix.push(
            parent
                .file_name()
                .ok_or("the destination has no name")?
                .to_owned(),
        );
        parent = parent.parent().ok_or("the destination has no parent")?;
    }
    let mut resolved = canonical(parent)?;
    for component in suffix.into_iter().rev() {
        resolved.push(component);
    }
    if inside_metadata(&resolved) {
        return Err(format!("{} cannot hold worktrees", resolved.display()));
    }
    Ok(resolved)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn run(dir: &Path, program: &str, args: &[&str]) -> String {
        let output = Command::new(program)
            .args(args)
            .current_dir(dir)
            .env("GIT_CONFIG_COUNT", "1")
            .env("GIT_CONFIG_KEY_0", "commit.gpgsign")
            .env("GIT_CONFIG_VALUE_0", "false")
            .env("GIT_AUTHOR_NAME", "Test")
            .env("GIT_AUTHOR_EMAIL", "test@example.invalid")
            .env("GIT_COMMITTER_NAME", "Test")
            .env("GIT_COMMITTER_EMAIL", "test@example.invalid")
            .env("JJ_USER", "Test")
            .env("JJ_EMAIL", "test@example.invalid")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8(output.stdout).unwrap()
    }

    fn git_repository(dir: &Path) -> PathBuf {
        let source = dir.join("api");
        std::fs::create_dir(&source).unwrap();
        run(&source, "git", &["init", "-q", "-b", "main"]);
        std::fs::write(source.join("a.txt"), "a").unwrap();
        run(&source, "git", &["add", "a.txt"]);
        run(&source, "git", &["commit", "-q", "-m", "first"]);
        source
    }

    #[tokio::test]
    async fn a_git_repository_gets_a_worktree_where_git_keeps_them_named_after_the_session() {
        let dir = tempfile::tempdir().unwrap();
        let source = git_repository(dir.path());
        run(&source, "git", &["config", "wt.basedir", "../trees"]);
        let head = run(&source, "git", &["rev-parse", "HEAD"]);

        let made = create(&source, "Fix the flaky login test", None, "fix")
            .await
            .unwrap();

        let trees = crate::canonicalize(dir.path()).unwrap().join("trees");
        assert_eq!(made.path, trees.join("fix-the-flaky-login-test"));
        assert_eq!(made.base, head.trim());
        assert!(made.path.join("a.txt").is_file());
    }

    #[tokio::test]
    async fn a_second_worktree_of_the_same_name_gets_a_number() {
        let dir = tempfile::tempdir().unwrap();
        let source = git_repository(dir.path());

        let first = create(&source, "review", None, "review").await.unwrap();
        let second = create(&source, "review", None, "review").await.unwrap();

        assert_ne!(first.path, second.path);
        assert!(second.path.ends_with("review-2"));
    }

    #[tokio::test]
    async fn a_name_a_branch_left_behind_holds_gets_a_number() {
        let dir = tempfile::tempdir().unwrap();
        let source = git_repository(dir.path());
        run(&source, "git", &["branch", "review"]);

        let made = create(&source, "review", None, "review").await.unwrap();

        assert!(made.path.ends_with("review-2"), "{}", made.path.display());
    }

    #[tokio::test]
    async fn a_worktree_starts_from_the_revision_asked_for() {
        let dir = tempfile::tempdir().unwrap();
        let source = git_repository(dir.path());
        let first = run(&source, "git", &["rev-parse", "HEAD"]);
        std::fs::write(source.join("b.txt"), "b").unwrap();
        run(&source, "git", &["add", "b.txt"]);
        run(&source, "git", &["commit", "-q", "-m", "second"]);

        let made = create(&source, "continue", Some(first.trim()), "continue")
            .await
            .unwrap();

        assert_eq!(made.base, first.trim());
        assert!(!made.path.join("b.txt").exists());
    }

    #[tokio::test]
    #[cfg_attr(windows, ignore = "runs jj")]
    async fn an_explicit_jj_working_revision_includes_unsnapshotted_edits() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("api");
        std::fs::create_dir(&source).unwrap();
        run(&source, "jj", &["git", "init", "--colocate"]);
        std::fs::write(source.join("draft.txt"), "unfinished").unwrap();

        let made = create_as(Backend::Jj, &source, "take-over", Some("@"), "take over")
            .await
            .unwrap();

        assert_eq!(
            std::fs::read_to_string(made.path.join("draft.txt")).unwrap(),
            "unfinished"
        );
    }

    #[tokio::test]
    #[cfg_attr(windows, ignore = "runs jj")]
    async fn a_jj_repository_gets_a_workspace_holding_the_current_change() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("api");
        std::fs::create_dir(&source).unwrap();
        run(&source, "jj", &["git", "init", "--colocate"]);
        std::fs::write(source.join("draft.txt"), "unfinished").unwrap();

        let made = create(&source, "take over", None, "take over")
            .await
            .unwrap();

        assert!(made.path.join("draft.txt").is_file());
        let workspaces = run(&source, "jj", &["workspace", "list"]);
        assert!(workspaces.contains("take-over"), "{workspaces}");
    }

    #[tokio::test]
    async fn a_git_worktree_taken_back_leaves_no_directory_worktree_or_branch() {
        let dir = tempfile::tempdir().unwrap();
        let source = git_repository(dir.path());
        let made = create(&source, "review", None, "review").await.unwrap();

        remove(&made).await.unwrap();

        assert!(!made.path.exists());
        let worktrees = run(&source, "git", &["worktree", "list"]);
        assert!(!worktrees.contains("review"), "{worktrees}");
        let branches = run(&source, "git", &["branch", "--list", "review"]);
        assert!(branches.trim().is_empty(), "{branches}");
    }

    type Touch = (&'static str, Box<dyn Fn(&Path)>);

    /// What anyone may have done in a worktree since it was made.
    fn touched(program: &'static str) -> Vec<Touch> {
        let write = |name: &'static str| {
            move |path: &Path| std::fs::write(path.join(name), "written since").unwrap()
        };
        let mut touched: Vec<Touch> = vec![
            ("a changed file", Box::new(write("a.txt"))),
            ("a new file", Box::new(write("new.txt"))),
            ("an ignored file", Box::new(write("secret.env"))),
            (
                "a file in an ignored folder",
                Box::new(|path| {
                    std::fs::create_dir(path.join("target")).unwrap();
                    std::fs::write(path.join("target/built"), "built").unwrap();
                }),
            ),
            (
                "a deleted file",
                Box::new(|path| std::fs::remove_file(path.join("a.txt")).unwrap()),
            ),
        ];
        let commit = move |path: &Path| {
            std::fs::write(path.join("new.txt"), "new").unwrap();
            if program == "git" {
                run(path, "git", &["add", "new.txt"]);
                run(path, "git", &["commit", "-q", "-m", "work"]);
            } else {
                run(path, "jj", &["commit", "-m", "work"]);
            }
        };
        touched.push(("a commit", Box::new(commit)));
        if program == "git" {
            touched.push((
                "a commit dropped and forgotten",
                Box::new(move |path| {
                    commit(path);
                    run(path, "git", &["reset", "-q", "--hard", "HEAD~"]);
                    run(path, "git", &["reflog", "delete", "HEAD@{1}"]);
                    run(path, "git", &["reflog", "delete", "HEAD@{1}"]);
                }),
            ));
            for unseen in ["--assume-unchanged", "--skip-worktree"] {
                touched.push((
                    unseen,
                    Box::new(move |path| {
                        run(path, "git", &["update-index", unseen, "a.txt"]);
                        std::fs::write(path.join("a.txt"), "written since").unwrap();
                    }),
                ));
            }
            touched.push((
                "a commit dropped again",
                Box::new(move |path| {
                    commit(path);
                    run(path, "git", &["reset", "-q", "--hard", "HEAD~"]);
                }),
            ));
        } else {
            touched.push((
                "a change described",
                Box::new(|path| {
                    run(path, "jj", &["describe", "-m", "what to do"]);
                }),
            ));
            touched.push((
                "a change made on its own",
                Box::new(|path| {
                    run(path, "jj", &["new", "--no-edit", "@", "-m", "next"]);
                }),
            ));
            touched.push((
                "a commit elsewhere, and its first change taken up again",
                Box::new(|path| {
                    let first = run(
                        path,
                        "jj",
                        &["log", "--no-graph", "-r", "@", "-T", "commit_id"],
                    );
                    // Its empty change would go when it is left undescribed.
                    run(path, "jj", &["new", "@-", "-m", "work"]);
                    std::fs::write(path.join("new.txt"), "new").unwrap();
                    run(path, "jj", &["edit", first.trim()]);
                }),
            ));
        }
        touched
    }

    fn contents(path: &Path) -> Vec<(PathBuf, Vec<u8>)> {
        let mut found = Vec::new();
        for entry in std::fs::read_dir(path).unwrap() {
            let at = entry.unwrap().path();
            if at.ends_with(".git") || at.ends_with(".jj") {
                continue;
            }
            if at.is_dir() {
                found.extend(contents(&at));
            } else {
                found.push((at.clone(), std::fs::read(&at).unwrap()));
            }
        }
        found.sort();
        found
    }

    #[tokio::test]
    async fn a_git_worktree_anything_was_done_in_is_left_whole() {
        for (what, touch) in touched("git") {
            let dir = tempfile::tempdir().unwrap();
            let source = git_repository(dir.path());
            // A user's init template need not hold info/.
            std::fs::create_dir_all(source.join(".git/info")).unwrap();
            std::fs::write(source.join(".git/info/exclude"), "*.env\ntarget\n").unwrap();
            let made = create(&source, "review", None, "review").await.unwrap();
            touch(&made.path);
            let before = contents(&made.path);
            let at = run(&made.path, "git", &["rev-parse", "HEAD"]);

            let refused = remove(&made).await;

            assert!(refused.is_err(), "{what}");
            assert_eq!(contents(&made.path), before, "{what}");
            let branch = run(&source, "git", &["rev-parse", "review"]);
            assert_eq!(branch, at, "{what}");
            let worktrees = run(&source, "git", &["worktree", "list"]);
            assert!(worktrees.contains("review"), "{what}: {worktrees}");
        }
    }

    #[tokio::test]
    async fn a_git_worktree_whose_branch_got_a_commit_elsewhere_is_left() {
        let dir = tempfile::tempdir().unwrap();
        let source = git_repository(dir.path());
        let made = create(&source, "review", None, "review").await.unwrap();
        run(
            &source,
            "git",
            &["commit", "-q", "--allow-empty", "-m", "n"],
        );
        run(&source, "git", &["update-ref", "refs/heads/review", "HEAD"]);

        assert!(remove(&made).await.is_err());

        assert!(made.path.join("a.txt").exists());
        run(&source, "git", &["rev-parse", "--verify", "review"]);
    }

    #[tokio::test]
    #[cfg_attr(windows, ignore = "runs jj")]
    async fn a_jj_workspace_anything_was_done_in_is_left_whole() {
        for (what, touch) in touched("jj") {
            let dir = tempfile::tempdir().unwrap();
            let source = dir.path().join("api");
            std::fs::create_dir(&source).unwrap();
            run(&source, "jj", &["git", "init", "--colocate"]);
            std::fs::write(source.join(".gitignore"), "*.env\ntarget\n").unwrap();
            std::fs::write(source.join("a.txt"), "a").unwrap();
            let made = create(&source, "review", None, "review").await.unwrap();
            touch(&made.path);
            let before = contents(&made.path);
            let changes = [
                "log",
                "--no-graph",
                "-r",
                "all()",
                "-T",
                "commit_id ++ \"\\n\"",
            ];
            let logged = run(&made.path, "jj", &changes);

            let refused = remove(&made).await;

            assert!(refused.is_err(), "{what}");
            assert_eq!(contents(&made.path), before, "{what}");
            assert_eq!(run(&made.path, "jj", &changes), logged, "{what}");
            let workspaces = run(&source, "jj", &["workspace", "list"]);
            assert!(workspaces.contains("review"), "{what}: {workspaces}");
        }
    }

    #[tokio::test]
    #[cfg_attr(windows, ignore = "runs jj")]
    async fn a_jj_workspace_taken_back_leaves_no_directory_workspace_or_change() {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("api");
        std::fs::create_dir(&source).unwrap();
        run(&source, "jj", &["git", "init", "--colocate"]);
        std::fs::write(source.join("draft.txt"), "unfinished").unwrap();
        let made = create(&source, "take over", None, "take over")
            .await
            .unwrap();

        remove(&made).await.unwrap();

        assert!(!made.path.exists());
        let workspaces = run(&source, "jj", &["workspace", "list"]);
        assert!(!workspaces.contains("take-over"), "{workspaces}");
        let described = run(
            &source,
            "jj",
            &[
                "log",
                "--no-graph",
                "-r",
                "description(substring:\"take over\")",
                "-T",
                "change_id",
            ],
        );
        assert!(described.is_empty(), "{described}");
    }

    /// A clone of a repository whose branch `fix` is one commit past `main`,
    /// with `origin/fix` fetched; the commit `fix` is at.
    fn cloned_with_a_branch(dir: &Path) -> (PathBuf, String) {
        let hub = git_repository(dir);
        run(&hub, "git", &["switch", "-q", "-c", "fix"]);
        std::fs::write(hub.join("b.txt"), "b").unwrap();
        run(&hub, "git", &["add", "b.txt"]);
        run(&hub, "git", &["commit", "-q", "-m", "fix"]);
        let head = run(&hub, "git", &["rev-parse", "HEAD"]).trim().to_string();
        run(&hub, "git", &["switch", "-q", "main"]);
        run(dir, "git", &["clone", "-q", "api", "clone"]);
        let clone = dir.join("clone");
        run(&clone, "git", &["fetch", "-q", "origin"]);
        (clone, head)
    }

    #[tokio::test]
    async fn a_local_branch_where_the_remote_s_is_gets_a_worktree_at_that_commit() {
        let dir = tempfile::tempdir().unwrap();
        let (clone, head) = cloned_with_a_branch(dir.path());
        run(&clone, "git", &["branch", "fix", "origin/fix"]);

        let made = create_on_branch(None, &clone, "fix", "origin", "t")
            .await
            .unwrap();

        assert_eq!(made.base, head);
        let checked_out = run(&made.path, "git", &["rev-parse", "HEAD"]);
        assert_eq!(checked_out.trim(), made.base);
    }

    #[tokio::test]
    async fn a_local_branch_away_from_the_remote_s_gets_no_worktree() {
        let dir = tempfile::tempdir().unwrap();
        let (clone, _) = cloned_with_a_branch(dir.path());
        run(&clone, "git", &["branch", "fix", "main"]);

        let refused = create_on_branch(None, &clone, "fix", "origin", "t")
            .await
            .unwrap_err();

        assert!(refused.contains("fix"), "{refused}");
        let worktrees = run(&clone, "git", &["worktree", "list", "--porcelain"]);
        assert_eq!(worktrees.matches("worktree ").count(), 1, "{worktrees}");
    }

    #[tokio::test]
    async fn a_tag_named_like_the_remote_s_branch_is_not_taken_for_it() {
        let dir = tempfile::tempdir().unwrap();
        let (clone, _) = cloned_with_a_branch(dir.path());
        run(&clone, "git", &["branch", "fix", "main"]);
        run(&clone, "git", &["tag", "origin/fix", "main"]);

        let refused = create_on_branch(None, &clone, "fix", "origin", "t")
            .await
            .unwrap_err();

        assert!(refused.contains("fix"), "{refused}");
    }

    #[tokio::test]
    async fn a_jj_workspace_is_made_on_a_branch_whose_name_a_revset_would_misread() {
        let dir = tempfile::tempdir().unwrap();
        let hub = git_repository(dir.path());
        run(&hub, "git", &["switch", "-q", "-c", "fix(login)"]);
        std::fs::write(hub.join("b.txt"), "b").unwrap();
        run(&hub, "git", &["add", "b.txt"]);
        run(&hub, "git", &["commit", "-q", "-m", "fix"]);
        let head = run(&hub, "git", &["rev-parse", "HEAD"]).trim().to_string();
        run(&hub, "git", &["switch", "-q", "main"]);
        run(dir.path(), "git", &["clone", "-q", "api", "clone"]);
        let clone = dir.path().join("clone");
        run(&clone, "jj", &["git", "init", "--colocate", "--quiet"]);

        let made = create_on_branch(None, &clone, "fix(login)", "origin", "t")
            .await
            .unwrap();

        assert_eq!(made.base, head);
    }

    /// A clone of a repository, then a commit the clone has not fetched,
    /// at `reference` of the repository cloned; the commit.
    fn cloned_before(dir: &Path, reference: &str) -> (PathBuf, String) {
        let hub = git_repository(dir);
        run(dir, "git", &["clone", "-q", "api", "clone"]);
        std::fs::write(hub.join("c.txt"), "c").unwrap();
        run(&hub, "git", &["add", "c.txt"]);
        run(&hub, "git", &["commit", "-q", "-m", "later"]);
        let later = run(&hub, "git", &["rev-parse", "HEAD"]).trim().to_string();
        run(&hub, "git", &["update-ref", reference, &later]);
        run(&hub, "git", &["reset", "-q", "--hard", "HEAD~"]);
        (dir.join("clone"), later)
    }

    #[tokio::test]
    async fn a_branch_moved_on_the_remote_is_fetched_before_the_worktree_is_made_on_it() {
        let dir = tempfile::tempdir().unwrap();
        let (clone, later) = cloned_before(dir.path(), "refs/heads/fix");

        let made = create_on_branch(None, &clone, "fix", "origin", "t")
            .await
            .unwrap();

        assert_eq!(made.base, later);
    }

    #[tokio::test]
    async fn a_git_worktree_starts_at_a_reference_only_the_remote_has() {
        let dir = tempfile::tempdir().unwrap();
        let (clone, later) = cloned_before(dir.path(), "refs/pull/12/head");

        let made = create_fetched(None, &clone, "pr-12", "origin", "refs/pull/12/head", "t")
            .await
            .unwrap();

        assert_eq!(made.base, later);
        let branch = run(&made.path, "git", &["branch", "--show-current"]);
        assert_eq!(branch.trim(), "pr-12");
    }

    #[tokio::test]
    async fn a_reference_fetched_takes_no_remote_branch_s_name() {
        let dir = tempfile::tempdir().unwrap();
        let (clone, later) = cloned_before(dir.path(), "refs/pull/12/head");
        let main = run(&clone, "git", &["rev-parse", "origin/main"]);

        let made = create_fetched(None, &clone, "main", "origin", "refs/pull/12/head", "t")
            .await
            .unwrap();

        assert_eq!(made.base, later);
        assert_eq!(run(&clone, "git", &["rev-parse", "origin/main"]), main);
    }

    #[tokio::test]
    async fn a_branch_a_single_branch_clone_does_not_fetch_gets_a_worktree_tracking_it() {
        let dir = tempfile::tempdir().unwrap();
        let hub = git_repository(dir.path());
        run(&hub, "git", &["branch", "fix"]);
        run(
            dir.path(),
            "git",
            &["clone", "-q", "--single-branch", "api", "clone"],
        );
        let clone = dir.path().join("clone");

        let made = create_on_branch(None, &clone, "fix", "origin", "t")
            .await
            .unwrap();

        let upstream = run(&made.path, "git", &["rev-parse", "--abbrev-ref", "@{u}"]);
        assert_eq!(upstream.trim(), "origin/fix");
    }

    #[tokio::test]
    async fn a_jj_workspace_takes_no_name_a_bookmark_has() {
        let dir = tempfile::tempdir().unwrap();
        let (clone, later) = cloned_before(dir.path(), "refs/pull/12/head");
        run(&clone, "jj", &["git", "init", "--colocate", "--quiet"]);
        run(&clone, "jj", &["bookmark", "create", "pr-12", "-r", "@-"]);

        let made = create_fetched(None, &clone, "pr-12", "origin", "refs/pull/12/head", "t")
            .await
            .unwrap();

        assert_eq!(made.base, later);
        assert!(made.path.ends_with("pr-12-2"), "{}", made.path.display());
        remove(&made).await.unwrap();
        let left = run(&clone, "jj", &["bookmark", "list", "-T", "name ++ \"\\n\""]);
        assert!(!left.contains("pr-12-2"), "{left}");
    }

    #[tokio::test]
    async fn a_jj_workspace_starts_at_a_reference_only_the_remote_has() {
        let dir = tempfile::tempdir().unwrap();
        let (clone, later) = cloned_before(dir.path(), "refs/pull/12/head");
        run(&clone, "jj", &["git", "init", "--colocate", "--quiet"]);

        let made = create_fetched(None, &clone, "pr-12", "origin", "refs/pull/12/head", "t")
            .await
            .unwrap();

        assert_eq!(made.base, later);
    }

    #[tokio::test]
    async fn deleting_a_git_worktree_takes_its_folder_and_leaves_its_branch() {
        let dir = tempfile::tempdir().unwrap();
        let source = git_repository(dir.path());
        let made = create_as(Backend::Git, &source, "fix", None, "fix")
            .await
            .unwrap();
        std::fs::write(made.path.join("draft.txt"), "not committed").unwrap();
        let listed = linked_as(Backend::Git, &source).await.unwrap();
        assert_eq!(listed, std::slice::from_ref(&made.path));

        delete_as(Backend::Git, &made.path).await.unwrap();

        assert!(!made.path.exists());
        assert!(
            linked_as(Backend::Git, &source).await.unwrap().is_empty(),
            "still listed"
        );
        let branch = made.branch.unwrap();
        run(&source, "git", &["rev-parse", "--verify", &branch]);
    }

    #[tokio::test]
    async fn deleting_a_jj_workspace_keeps_what_was_changed_in_it() {
        let dir = tempfile::tempdir().unwrap();
        for colocate in ["--colocate", "--no-colocate"] {
            let base = dir.path().join(colocate.trim_start_matches('-'));
            std::fs::create_dir(&base).unwrap();
            let source = base.join("repo");
            run(&base, "jj", &["git", "init", colocate, "repo"]);
            let made = create_as(Backend::Jj, &source, "fix", None, "fix it")
                .await
                .unwrap();
            std::fs::write(made.path.join("draft.txt"), "kept").unwrap();
            let listed = linked_as(Backend::Jj, &source).await.unwrap();
            assert_eq!(listed, std::slice::from_ref(&made.path), "{colocate}");

            delete_as(Backend::Jj, &made.path).await.unwrap();

            assert!(!made.path.exists());
            assert!(linked_as(Backend::Jj, &source).await.unwrap().is_empty());
            let kept = run(
                &source,
                "jj",
                &[
                    "file",
                    "show",
                    "-r",
                    "description(substring:'fix it')",
                    "draft.txt",
                ],
            );
            assert_eq!(kept, "kept", "{colocate}");
        }
    }

    #[tokio::test]
    async fn the_main_worktree_is_never_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let source = git_repository(dir.path());

        delete_as(Backend::Git, &source).await.unwrap_err();

        assert!(source.join(".git").exists());
    }

    #[test]
    fn a_revset_string_escapes_its_quotes_and_backslashes() {
        assert_eq!(revset_string(r#"a"b\c"#), r#""a\"b\\c""#);
    }

    #[tokio::test]
    async fn a_directory_outside_version_control_gets_no_worktree() {
        let dir = tempfile::tempdir().unwrap();

        let refused = create(dir.path(), "anything", None, "anything")
            .await
            .unwrap_err();

        assert!(refused.contains("not under version control"), "{refused}");
    }

    #[test]
    fn a_name_in_words_becomes_a_directory_name() {
        assert_eq!(slug("Review the API!"), "review-the-api");
        assert_eq!(slug("ログイン修正"), "session");
    }
    #[tokio::test]
    async fn planning_a_worktree_uses_the_same_path_without_creating_its_parent() {
        let dir = tempfile::tempdir().unwrap();
        let source = git_repository(dir.path());
        run(&source, "git", &["config", "wt.basedir", "../future/trees"]);
        let planned = planned_as(Backend::Git, &source, "Fix login")
            .await
            .unwrap();
        assert!(!planned.exists());
        assert!(!dir.path().join("future").exists());
        let made = create_as(Backend::Git, &source, "Fix login", None, "fix")
            .await
            .unwrap();
        assert_eq!(made.path, planned);
        remove(&made).await.unwrap();
    }
}
