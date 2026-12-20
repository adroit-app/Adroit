//! What git says about a worktree: the files changed in it, its recent
//! commits, what each changed, and a file's diff.

use std::collections::HashSet;
use std::path::{Component, Path};

use crate::{
    Change, Commit, DIFF_BYTES, DiffKind, DiffLine, Error, FILES, Files, Revision, Worktree, run,
    run_head,
};

pub(crate) fn parse_revision(out: &str) -> Option<Revision> {
    let mut fields = out.splitn(3, '\0');
    Some(Revision {
        id: fields.next()?.to_string(),
        short: fields.next()?.to_string(),
        description: fields.next()?.trim_end_matches('\n').to_string(),
    })
}

pub(crate) async fn revision(path: &Path, rev: &str) -> Result<Revision, Error> {
    let out = run(
        "git",
        &[
            "show",
            "--no-patch",
            "--no-show-signature",
            "--format=%H%x00%h%x00%B",
            "--end-of-options",
            rev,
            "--",
        ],
        Some(path),
    )
    .await?;
    parse_revision(&out).ok_or_else(|| Error::Failed {
        program: "git".into(),
        stderr: "Cannot read the commit description".into(),
    })
}

const FIELD: char = '\u{1f}';

/// Read `git status --porcelain -z`, where a rename or copy is followed by
/// the path it came from.
pub(crate) fn parse_status(out: &str) -> Vec<Change> {
    let mut fields = out.split('\0');
    let mut found = Vec::new();
    while let Some(entry) = fields.next() {
        let (Some(status), Some(path)) = (entry.get(..2), entry.get(3..)) else {
            continue;
        };
        let from = if status.contains(['R', 'C']) {
            fields.next().map(str::to_string)
        } else {
            None
        };
        found.push(Change {
            status: status.to_string(),
            path: path.to_string(),
            from,
        });
    }
    found
}

/// Read `git show --name-status -z`: a status, then the path, or for a
/// rename or copy, scored as `R100`, the path it came from and the path.
pub(crate) fn parse_name_status(out: &str) -> Vec<Change> {
    let mut fields = out.split('\0').filter(|f| !f.is_empty());
    let mut found = Vec::new();
    while let Some(code) = fields.next() {
        let Some(letter) = code.get(..1) else {
            continue;
        };
        let Some(first) = fields.next() else { break };
        let (path, from) = if matches!(letter, "R" | "C") {
            match fields.next() {
                Some(to) => (to, Some(first.to_string())),
                None => (first, None),
            }
        } else {
            (first, None)
        };
        found.push(Change {
            status: letter.to_string(),
            path: path.to_string(),
            from,
        });
    }
    found
}

/// Read `git log` printed with [`LOG_FORMAT`].
pub(crate) fn parse_log(out: &str) -> Vec<Commit> {
    out.lines()
        .filter_map(|l| {
            let mut f = l.split(FIELD);
            let id = f.next()?.to_string();
            let parents = f.next()?.split_whitespace().map(str::to_string).collect();
            Some(Commit {
                node: id.clone(),
                id,
                parents,
                short: f.next()?.to_string(),
                subject: f.next()?.to_string(),
                when: f.next()?.to_string(),
                ..Default::default()
            })
        })
        .collect()
}

const LOG_FORMAT: &str = "--format=%H%x1f%P%x1f%h%x1f%s%x1f%cr";

/// The commit the branch of the worktree at `root` left the branch it goes
/// back to at: the remote's default, else `main` or `master`, else its own
/// last, or the empty tree before its first.
pub(crate) async fn base(root: &Path) -> Result<String, Error> {
    for branch in ["origin/HEAD", "main", "master"] {
        let asked = ["merge-base", "--end-of-options", branch, "HEAD"];
        if let Ok(base) = run("git", &asked, Some(root)).await {
            return Ok(base.trim().to_string());
        }
    }
    last_commit_or_empty(root).await
}

/// Read a unified diff, keeping at most `max` lines.
pub(crate) fn parse_diff(out: &str, max: usize) -> Vec<DiffLine> {
    // Between a file's `diff --git` line and its first hunk come header lines
    // (`index`, `---`, `+++`, modes, renames) that repeat what the file line
    // says; inside a hunk a line starting with `---` is a removed line.
    let mut in_header = false;
    let mut lines = Vec::new();
    for l in out.lines().take(max) {
        let kind = if l.starts_with("diff --git") {
            in_header = true;
            DiffKind::File
        } else if l.starts_with("@@") {
            in_header = false;
            DiffKind::Hunk
        } else if in_header {
            continue;
        } else if l.starts_with('+') {
            DiffKind::Added
        } else if l.starts_with('-') {
            DiffKind::Removed
        } else {
            DiffKind::Context
        };
        let text = match kind {
            DiffKind::File => l.rsplit_once(" b/").map_or(l, |(_, path)| path),
            _ => l,
        };
        lines.push(DiffLine {
            kind,
            text: text.to_string(),
        });
    }
    lines
}

/// A file git does not track yet, as the diff that would add it, at most
/// `max` lines.
pub(crate) fn added(path: &str, content: &[u8], max: usize) -> Vec<DiffLine> {
    let line = |kind, text: String| DiffLine { kind, text };
    let mut lines = vec![line(DiffKind::File, path.to_string())];
    if content.contains(&0) {
        lines.push(line(DiffKind::Context, "Binary file".into()));
        return lines;
    }
    let text = String::from_utf8_lossy(content);
    let count = text.lines().count();
    let hunk = match count {
        1 => "@@ -0,0 +1 @@".to_string(),
        n => format!("@@ -0,0 +1,{n} @@"),
    };
    lines.push(line(DiffKind::Hunk, hunk));
    lines.extend(text.lines().map(|l| line(DiffKind::Added, format!("+{l}"))));
    lines.truncate(max);
    lines
}

/// Has git write a path as it is rather than octal escapes for anything
/// outside ASCII, so a Japanese name reads as itself.
const UNQUOTED: &str = "core.quotePath=false";

fn git_dir(path: &Path) -> Result<&str, Error> {
    path.to_str().ok_or_else(|| Error::Failed {
        program: "git".into(),
        stderr: format!("{} is not valid UTF-8", path.display()),
    })
}

/// What git, asked `args` about the worktree at `path`, prints.
async fn git(path: &Path, args: &[&str]) -> Result<String, Error> {
    let mut all = vec!["-C", git_dir(path)?];
    all.extend(args);
    run("git", &all, None).await
}

/// The paths of a `-z` listing, at most [`FILES`].
fn nul_paths(out: &str) -> Vec<String> {
    out.split('\0')
        .filter(|f| !f.is_empty())
        .take(FILES)
        .map(str::to_string)
        .collect()
}

/// The paths of a `-z` listing that may have been cut short, at most
/// [`FILES`]: the piece after its last NUL may be part of a path, and is left.
fn whole_paths(out: &str) -> Files {
    let cut = out.len() >= FILES_BYTES || !(out.is_empty() || out.ends_with('\0'));
    let whole = out.rfind('\0').map_or("", |end| &out[..end]);
    let mut paths: Vec<String> = whole
        .split('\0')
        .filter(|f| !f.is_empty())
        .take(FILES + 1)
        .map(str::to_string)
        .collect();
    let truncated = cut || paths.len() > FILES;
    paths.truncate(FILES);
    Files { paths, truncated }
}

/// The most of a file listing read: enough for [`FILES`] paths of any usual
/// length, and no more however many files the worktree holds.
const FILES_BYTES: usize = FILES * 256;

/// The files changed in a worktree, staged or not, and every untracked one,
/// each file of an untracked directory too.
pub(crate) async fn changes(path: &Path) -> Result<Vec<Change>, Error> {
    let out = git(
        path,
        &["status", "--porcelain", "-z", "--untracked-files=all"],
    )
    .await?;
    Ok(parse_status(&out))
}

/// The last `n` commits of a worktree's branch, each before its parents.
pub(crate) async fn history(path: &Path, n: usize) -> Result<Vec<Commit>, Error> {
    let count = format!("-n{n}");
    let out = git(path, &["log", "--topo-order", &count, LOG_FORMAT]).await?;
    let since = format!("{}..HEAD", base(path).await?);
    let own = git(path, &["rev-list", "--end-of-options", &since]).await?;
    let own: HashSet<&str> = own.lines().collect();
    let mut commits = parse_log(&out);
    for commit in &mut commits {
        commit.landed = !own.contains(commit.id.as_str());
    }
    // What the trunk holds has only what it holds before it, so this keeps
    // each commit before its parents.
    commits.sort_by_key(|commit| commit.landed);
    Ok(commits)
}

/// The last `n` commits of a worktree's branch that `base` does not hold, each
/// before its parents.
pub(crate) async fn history_since(path: &Path, base: &str, n: usize) -> Result<Vec<Commit>, Error> {
    if last_commit(path).await.is_none() {
        return Ok(Vec::new());
    }
    let (count, since) = (format!("-n{n}"), format!("{base}..HEAD"));
    let args = [
        "log",
        "--topo-order",
        &count,
        LOG_FORMAT,
        "--end-of-options",
        &since,
    ];
    let out = git(path, &args).await?;
    Ok(parse_log(&out))
}

/// The files commit `rev` changed.
pub(crate) async fn commit_files(path: &Path, rev: &str) -> Result<Vec<Change>, Error> {
    let out = git(
        path,
        &[
            "-c",
            UNQUOTED,
            "show",
            // A merge is shown against its first parent, as the branch it
            // landed on saw it: by default only files changed against every
            // parent are named.
            "--diff-merges=first-parent",
            "--name-status",
            "-z",
            "--format=",
            "--end-of-options",
            rev,
            "--",
        ],
    )
    .await?;
    Ok(parse_name_status(&out))
}

/// What `change` does to its file: in commit `rev`, or in the worktree
/// against its last commit when `rev` is `None`; up to `lines` lines.
pub(crate) async fn file_diff(
    path: &Path,
    rev: Option<&str>,
    change: &Change,
    lines: usize,
) -> Result<Vec<DiffLine>, Error> {
    let dir = git_dir(path)?;
    if rev.is_none() && change.status == "??" {
        let content = untracked(path, &change.path, DIFF_BYTES).map_err(|e| Error::Failed {
            program: "git".into(),
            stderr: format!("cannot read {}: {e}", change.path),
        })?;
        return Ok(added(&change.path, &content, lines));
    }
    let Some(rev) = rev else {
        return diff_since(path, &last_commit_or_empty(path).await?, change, lines).await;
    };
    let mut args = vec!["--literal-pathspecs", "-C", dir, "-c", UNQUOTED];
    args.extend([
        "show",
        "--diff-merges=first-parent",
        "--format=",
        "--no-color",
        "--no-ext-diff",
        "--end-of-options",
        rev,
        "--",
    ]);
    args.extend(change.paths());
    let out = run_head("git", &args, None, lines, DIFF_BYTES).await?;
    Ok(parse_diff(&out, lines))
}

/// What the file of `change` holds over revision `base`, up to `lines` lines.
pub(crate) async fn diff_since(
    path: &Path,
    base: &str,
    change: &Change,
    lines: usize,
) -> Result<Vec<DiffLine>, Error> {
    let mut args = vec!["--literal-pathspecs", "-C", git_dir(path)?, "-c", UNQUOTED];
    args.extend([
        "diff",
        "--no-color",
        "--no-ext-diff",
        "--end-of-options",
        base,
        "--",
    ]);
    args.extend(change.paths());
    let out = run_head("git", &args, None, lines, DIFF_BYTES).await?;
    Ok(parse_diff(&out, lines))
}

async fn last_commit(path: &Path) -> Option<String> {
    let head = ["rev-parse", "--verify", "--quiet", "HEAD^{commit}"];
    Some(git(path, &head).await.ok()?.trim().to_string())
}

/// What the untracked file `path` of the worktree at `root` holds over the
/// file of that path in revision `base`, up to `lines` lines: git leaves an
/// untracked file out of its diffs of a worktree, and tells the one `base`
/// holds as deleted.
pub(crate) async fn untracked_since(
    root: &Path,
    base: &str,
    path: &str,
    lines: usize,
) -> Result<Vec<DiffLine>, Error> {
    let args = over_blob(&["--no-color"], base, path);
    let args: Vec<&str> = args.iter().map(String::as_str).collect();
    let out = run_head("git", &args, Some(root), lines, DIFF_BYTES).await?;
    Ok(parse_diff(&out, lines))
}

/// The arguments that diff `path` as the worktree holds it with what
/// revision `base` holds there.
pub(crate) fn over_blob(how: &[&str], base: &str, path: &str) -> Vec<String> {
    let blob = format!("{base}:{path}");
    let before = ["--literal-pathspecs", "-c", UNQUOTED, "diff"];
    let after = ["--no-ext-diff", "--end-of-options", &blob, "--", path];
    [&before, how, &after]
        .concat()
        .into_iter()
        .map(String::from)
        .collect()
}

/// Whether revision `base` holds a file at `path`.
pub(crate) async fn holds_file(root: &Path, base: &str, path: &str) -> bool {
    let at = format!("{base}:{path}");
    git(root, &["cat-file", "-t", &at])
        .await
        .is_ok_and(|kind| kind.trim() == "blob")
}

/// What the worktree at `path` is diffed against: its last commit, or before
/// the first one the empty tree, named in the repository's own hash, as a
/// SHA-256 repository names it differently.
async fn last_commit_or_empty(path: &Path) -> Result<String, Error> {
    if let Some(head) = last_commit(path).await {
        return Ok(head);
    }
    let empty = git(path, &["hash-object", "-t", "tree", "--stdin"]).await?;
    Ok(empty.trim().to_string())
}

/// What git would add for the untracked `path` of the worktree at `root`, at
/// most `max` bytes: where a symlink points, as git records a link, or a
/// regular file's bytes. A path that leaves the worktree, through `..`, from
/// the root or through a linked directory, and any other kind of file, as a
/// FIFO that would wait for a writer, are refused.
fn untracked(root: &Path, path: &str, max: usize) -> std::io::Result<Vec<u8>> {
    use std::io::{Error, ErrorKind, Read};
    let refused = |why: &str| Error::new(ErrorKind::PermissionDenied, why);
    let relative = Path::new(path);
    if !relative
        .components()
        .all(|c| matches!(c, Component::Normal(_)))
    {
        return Err(refused("not a path inside the worktree"));
    }
    let file = root.join(relative);
    let parent = file.parent().ok_or_else(|| refused("no parent"))?;
    if !crate::canonicalize(parent)?.starts_with(crate::canonicalize(root)?) {
        return Err(refused("not a path inside the worktree"));
    }
    if std::fs::symlink_metadata(&file)?.file_type().is_symlink() {
        let target = std::fs::read_link(&file)?.into_os_string();
        let mut kept = target.into_encoded_bytes();
        kept.truncate(max);
        return Ok(kept);
    }
    let opened = open_regular(&file)?;
    if !opened.metadata()?.is_file() {
        return Err(refused("not a regular file"));
    }
    let mut kept = Vec::new();
    opened
        .take(u64::try_from(max).unwrap_or(u64::MAX))
        .read_to_end(&mut kept)?;
    Ok(kept)
}

/// `file` opened to read, without following a link swapped in since it was
/// looked at, nor waiting for a FIFO's writer.
#[cfg(unix)]
fn open_regular(file: &Path) -> std::io::Result<std::fs::File> {
    use std::os::unix::fs::OpenOptionsExt;
    std::fs::OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(file)
}

#[cfg(not(unix))]
fn open_regular(file: &Path) -> std::io::Result<std::fs::File> {
    std::fs::File::open(file)
}

/// Read `git worktree list --porcelain -z`, its fields ended by NUL so a
/// path may hold a newline: the first entry is the main checkout,
/// which every worktree belongs to. A bare repository and a worktree whose
/// directory is gone are left out.
pub(crate) fn parse_worktrees(out: &str) -> Vec<Worktree> {
    let mut repo = None::<std::path::PathBuf>;
    let mut found = Vec::new();
    for entry in out.split("\0\0") {
        let mut path = None;
        let mut branch = None;
        let mut skip = false;
        for line in entry.split('\0') {
            if let Some(p) = line.strip_prefix("worktree ") {
                path = Some(std::path::PathBuf::from(p));
            } else if let Some(b) = line.strip_prefix("branch ") {
                branch = Some(b.strip_prefix("refs/heads/").unwrap_or(b).to_string());
            } else if line == "bare" || line.starts_with("prunable") {
                skip = true;
            }
        }
        let Some(path) = path else { continue };
        let repo = repo.get_or_insert_with(|| path.clone()).clone();
        if !skip {
            found.push(Worktree { path, repo, branch });
        }
    }
    found
}

/// Every worktree of the repository whose main checkout is `repo`, each
/// belonging to `repo`. git names the main checkout by the repository's git
/// directory when that is not its `.git`, as for a submodule, so `repo` is
/// taken for it instead.
pub async fn worktrees(repo: impl AsRef<Path>) -> Result<Vec<Worktree>, Error> {
    let repo = repo.as_ref();
    let out = git(repo, &["worktree", "list", "--porcelain", "-z"]).await?;
    Ok(parse_worktrees(&out)
        .into_iter()
        .map(|w| Worktree {
            path: if w.is_main() {
                repo.to_path_buf()
            } else {
                w.path
            },
            repo: repo.to_path_buf(),
            branch: w.branch,
        })
        .collect())
}

/// The files of a worktree git tracks or would track, at most [`FILES`].
pub(crate) async fn files(path: &Path) -> Result<Files, Error> {
    let args = [
        "-C",
        git_dir(path)?,
        "ls-files",
        "-z",
        "--cached",
        "--others",
        "--exclude-standard",
    ];
    let out = run_head("git", &args, None, usize::MAX, FILES_BYTES).await?;
    Ok(whole_paths(&out))
}

/// The paths in a worktree git ignores, relative to it; a directory ignored
/// whole is named once, with a trailing `/`.
pub(crate) async fn ignored(path: &Path) -> Result<Vec<String>, Error> {
    let out = git(
        path,
        &[
            "-c",
            UNQUOTED,
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
        ],
    )
    .await?;
    Ok(nul_paths(&out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::DIFF_LINES;

    #[tokio::test]
    async fn ignored_paths_name_a_directory_ignored_whole_once() {
        let dir = std::env::temp_dir().join(format!("adroit-git-ignored-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("target/debug")).unwrap();
        git(&dir, &["init", "-q"]);
        std::fs::write(dir.join(".gitignore"), "target/\n*.log\n").unwrap();
        std::fs::write(dir.join("target/debug/a"), "x").unwrap();
        std::fs::write(dir.join("run.log"), "x").unwrap();
        std::fs::write(dir.join("kept.rs"), "x").unwrap();
        let mut got = ignored(&dir).await.unwrap();
        got.sort();
        assert_eq!(got, ["run.log", "target/"]);
    }

    #[tokio::test]
    async fn revision_details_keep_the_whole_message_and_read_the_selected_commit() {
        let dir = repo("revision-description");
        git(
            &dir,
            &[
                "commit",
                "-q",
                "--allow-empty",
                "-m",
                "first subject",
                "-m",
                "Why this matters.\n\n日本語 and \"quotes\".",
            ],
        );
        let first = revision(&dir, "HEAD").await.unwrap();
        assert_eq!(
            first.description,
            "first subject\n\nWhy this matters.\n\n日本語 and \"quotes\"."
        );
        assert!(first.id.starts_with(&first.short));
        git(
            &dir,
            &["commit", "-q", "--allow-empty", "-m", "second subject"],
        );
        assert_eq!(
            revision(&dir, "HEAD").await.unwrap().description,
            "second subject"
        );
        assert_eq!(revision(&dir, &first.id).await.unwrap(), first);
    }

    #[test]
    fn revision_descriptions_keep_blank_lines_and_separator_characters() {
        let detail = parse_revision("full\0short\0subject\n\nbody\t日本語\u{1f}\u{1e}\n").unwrap();
        assert_eq!(detail.description, "subject\n\nbody\t日本語\u{1f}\u{1e}");
        assert_eq!(parse_revision("id\0id\0").unwrap().description, "");
        assert!(parse_revision("invalid").is_none());
    }

    #[test]
    fn every_worktree_belongs_to_the_main_checkout_listed_first() {
        let out = "worktree /src/api\0HEAD 1\0branch refs/heads/main\0\0\
                   worktree /src/api/.claude/worktrees/x\0HEAD 2\0branch refs/heads/feat/x\0\0\
                   worktree /src/api/.claude/worktrees/d\0HEAD 3\0detached\0\0";
        let got = parse_worktrees(out);
        assert_eq!(got.len(), 3);
        assert!(got.iter().all(|w| w.repo == Path::new("/src/api")));
        assert_eq!(got[0].branch.as_deref(), Some("main"));
        assert_eq!(got[1].branch.as_deref(), Some("feat/x"));
        assert_eq!(got[2].branch, None);
    }

    #[test]
    fn a_worktree_whose_path_holds_a_newline_is_read_whole() {
        let out = "worktree /src/api\0HEAD 1\0branch refs/heads/main\0\0\
                   worktree /src/odd\nname\0HEAD 2\0branch refs/heads/x\0\0";
        let got = parse_worktrees(out);
        assert_eq!(got[1].path, Path::new("/src/odd\nname"));
    }

    #[test]
    fn a_bare_repository_and_a_vanished_worktree_are_left_out() {
        let out = "worktree /src/api.git\0bare\0\0\
                   worktree /src/w1\0HEAD 1\0branch refs/heads/a\0prunable gitdir file points to non-existent location\0\0\
                   worktree /src/w2\0HEAD 2\0branch refs/heads/b\0\0";
        let got = parse_worktrees(out);
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].path, Path::new("/src/w2"));
        assert_eq!(got[0].repo, Path::new("/src/api.git"));
    }

    #[tokio::test]
    async fn a_file_named_in_japanese_is_listed_by_its_name() {
        let dir = std::env::temp_dir().join(format!("adroit-git-ja-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let ok = std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(&dir)
            .status()
            .unwrap()
            .success();
        assert!(ok);
        // Quoted, as git does unless told otherwise.
        let ok = std::process::Command::new("git")
            .args(["config", "core.quotePath", "true"])
            .current_dir(&dir)
            .status()
            .unwrap()
            .success();
        assert!(ok);
        std::fs::write(dir.join("日本語.md"), "x").unwrap();
        assert_eq!(files(&dir).await.unwrap().paths, ["日本語.md"]);
        assert_eq!(changes(&dir).await.unwrap()[0].path, "日本語.md");
    }

    #[tokio::test]
    #[cfg_attr(windows, ignore = "names a file as Windows cannot")]
    async fn a_file_name_git_would_quote_is_listed_as_it_is() {
        let dir = std::env::temp_dir().join(format!("adroit-git-quote-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let ok = std::process::Command::new("git")
            .args(["init", "-q"])
            .current_dir(&dir)
            .status()
            .unwrap()
            .success();
        assert!(ok);
        std::fs::write(dir.join("a\"b\\c.md"), "x").unwrap();
        assert_eq!(files(&dir).await.unwrap().paths, ["a\"b\\c.md"]);
        assert_eq!(changes(&dir).await.unwrap()[0].path, "a\"b\\c.md");
    }

    fn change(status: &str, path: &str, from: Option<&str>) -> Change {
        Change {
            status: status.into(),
            path: path.into(),
            from: from.map(Into::into),
        }
    }

    #[test]
    fn a_nul_separated_listing_names_each_path_once_up_to_files() {
        assert_eq!(nul_paths("a\0b c\0\0dir/\0"), ["a", "b c", "dir/"]);
        let many = "f\0".repeat(FILES + 3);
        assert_eq!(nul_paths(&many).len(), FILES);
    }

    #[test]
    fn a_listing_cut_short_keeps_only_the_paths_it_ends() {
        let cut = whole_paths("a\0b c\0di");
        assert_eq!(cut.paths, ["a", "b c"]);
        assert!(cut.truncated);
        let whole = whole_paths("a\0");
        assert_eq!(whole.paths, ["a"]);
        assert!(!whole.truncated);
        assert!(whole_paths("partial").paths.is_empty());
        let many = whole_paths(&"f\0".repeat(FILES + 1));
        assert_eq!(many.paths.len(), FILES);
        assert!(many.truncated);
    }

    #[test]
    fn status_entries_split_into_code_and_path() {
        let got = parse_status(" M src/lib.rs\0?? notes.md\0R  new.rs\0old.rs\0");
        assert_eq!(
            got,
            vec![
                change(" M", "src/lib.rs", None),
                change("??", "notes.md", None),
                change("R ", "new.rs", Some("old.rs")),
            ]
        );
    }

    #[test]
    fn log_lines_carry_hash_parents_subject_and_age() {
        let got = parse_log(
            "abc1234def\u{1f}1111111aaa 2222222bbb\u{1f}abc1234\u{1f}merge: the callback\u{1f}2 hours ago\n\
             0000000aaa\u{1f}\u{1f}0000000\u{1f}\u{1f}3 days ago\n",
        );
        assert_eq!(
            got,
            vec![
                Commit {
                    id: "abc1234def".into(),
                    short: "abc1234".into(),
                    subject: "merge: the callback".into(),
                    when: "2 hours ago".into(),
                    node: "abc1234def".into(),
                    parents: vec!["1111111aaa".into(), "2222222bbb".into()],
                    ..Default::default()
                },
                Commit {
                    id: "0000000aaa".into(),
                    short: "0000000".into(),
                    subject: "".into(),
                    when: "3 days ago".into(),
                    node: "0000000aaa".into(),
                    ..Default::default()
                },
            ]
        );
    }

    #[test]
    fn what_a_commit_changed_is_read_with_a_rename_s_two_paths() {
        let got =
            parse_name_status("M\0src/a.rs\0R100\0old.rs\0new.rs\0A\0日本語.md\0D\0gone.txt\0");
        assert_eq!(
            got,
            vec![
                change("M", "src/a.rs", None),
                change("R", "new.rs", Some("old.rs")),
                change("A", "日本語.md", None),
                change("D", "gone.txt", None),
            ]
        );
    }

    #[test]
    fn a_new_file_reads_as_every_line_added() {
        let got: Vec<_> = added("notes.md", b"one\ntwo\n", 100)
            .into_iter()
            .map(|d| (d.kind, d.text))
            .collect();
        assert_eq!(
            got,
            vec![
                (DiffKind::File, "notes.md".into()),
                (DiffKind::Hunk, "@@ -0,0 +1,2 @@".into()),
                (DiffKind::Added, "+one".into()),
                (DiffKind::Added, "+two".into()),
            ]
        );
    }

    #[test]
    fn a_new_binary_file_is_not_spelled_out_and_a_long_one_is_cut() {
        let got = added("logo.png", b"\x89PNG\0\0", 100);
        assert_eq!(got.len(), 2);
        assert_eq!(got[1].kind, DiffKind::Context);
        assert_eq!(added("long.txt", "x\n".repeat(50).as_bytes(), 10).len(), 10);
    }

    fn git(dir: &Path, args: &[&str]) {
        let ok = std::process::Command::new("git")
            .args(["-c", "user.name=a", "-c", "user.email=a@b"])
            .args(["-c", "commit.gpgsign=false"])
            .args(args)
            .current_dir(dir)
            .status()
            .unwrap()
            .success();
        assert!(ok, "git {args:?}");
    }

    fn repo(name: &str) -> std::path::PathBuf {
        let dir = std::env::temp_dir().join(format!("adroit-git-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        git(&dir, &["init", "-q"]);
        dir
    }

    #[tokio::test]
    async fn a_file_s_diff_in_the_worktree_is_against_the_last_commit_or_whole_when_untracked() {
        let dir = repo("file-diff");
        std::fs::write(dir.join("a.txt"), "old\n").unwrap();
        git(&dir, &["add", "a.txt"]);
        git(&dir, &["commit", "-q", "-m", "first"]);
        std::fs::write(dir.join("a.txt"), "new\n").unwrap();
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("sub/b.txt"), "fresh\n").unwrap();

        let listed = changes(&dir).await.unwrap();
        assert_eq!(
            listed,
            vec![change(" M", "a.txt", None), change("??", "sub/b.txt", None)]
        );
        let texts = |d: Vec<DiffLine>| d.into_iter().map(|d| d.text).collect::<Vec<_>>();
        let a = texts(file_diff(&dir, None, &listed[0], DIFF_LINES).await.unwrap());
        assert_eq!(a, ["a.txt", "@@ -1 +1 @@", "-old", "+new"]);
        let b = texts(file_diff(&dir, None, &listed[1], DIFF_LINES).await.unwrap());
        assert_eq!(b, ["sub/b.txt", "@@ -0,0 +1 @@", "+fresh"]);
    }

    #[tokio::test]
    async fn a_commit_lists_what_it_changed_and_diffs_one_file_of_it() {
        let dir = repo("commit-files");
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        std::fs::write(dir.join("b.txt"), "two\n").unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-q", "-m", "first"]);

        let log = history(&dir, 10).await.unwrap();
        assert_eq!(log.len(), 1);
        assert_eq!(log[0].subject, "first");
        let files = commit_files(&dir, &log[0].id).await.unwrap();
        assert_eq!(
            files,
            vec![change("A", "a.txt", None), change("A", "b.txt", None)]
        );
        let diff = file_diff(&dir, Some(&log[0].id), &files[1], DIFF_LINES)
            .await
            .unwrap();
        let texts: Vec<_> = diff.into_iter().map(|d| d.text).collect();
        assert_eq!(texts, ["b.txt", "@@ -0,0 +1 @@", "+two"]);
    }

    #[tokio::test]
    async fn a_branch_s_log_tells_what_the_branch_it_left_holds() {
        let dir = repo("landed-log");
        git(&dir, &["checkout", "-q", "-B", "main"]);
        git(&dir, &["commit", "-q", "--allow-empty", "-m", "base"]);
        git(&dir, &["switch", "-q", "-c", "work"]);
        git(&dir, &["commit", "-q", "--allow-empty", "-m", "mine"]);

        let told: Vec<_> = history(&dir, 10)
            .await
            .unwrap()
            .into_iter()
            .map(|c| (c.subject, c.landed))
            .collect();

        assert_eq!(
            told,
            [("mine".to_string(), false), ("base".to_string(), true)]
        );
    }

    #[tokio::test]
    async fn a_branch_s_log_comes_children_first_with_a_merge_s_parents_in_order() {
        let dir = repo("merge-log");
        git(&dir, &["commit", "-q", "--allow-empty", "-m", "base"]);
        git(&dir, &["branch", "side"]);
        git(&dir, &["commit", "-q", "--allow-empty", "-m", "main"]);
        git(&dir, &["switch", "-q", "side"]);
        git(&dir, &["commit", "-q", "--allow-empty", "-m", "side"]);
        git(&dir, &["switch", "-q", "-"]);
        git(&dir, &["merge", "-q", "--no-ff", "-m", "merge", "side"]);

        let log = history(&dir, 10).await.unwrap();
        let subjects: Vec<_> = log.iter().map(|c| c.subject.as_str()).collect();
        let at = |s: &str| subjects.iter().position(|x| *x == s).unwrap();
        let node = |s: &str| log[at(s)].node.clone();
        assert_eq!(log[at("merge")].parents, [node("main"), node("side")]);
        assert_eq!(at("merge"), 0);
        assert!(at("main") < at("base") && at("side") < at("base"));
        assert!(log[at("base")].parents.is_empty());
    }

    #[tokio::test]
    async fn a_merge_lists_and_diffs_what_it_brought_to_the_branch_it_landed_on() {
        let dir = repo("merge-files");
        git(&dir, &["commit", "-q", "--allow-empty", "-m", "base"]);
        git(&dir, &["branch", "side"]);
        std::fs::write(dir.join("main.txt"), "main\n").unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-q", "-m", "main"]);
        git(&dir, &["switch", "-q", "side"]);
        std::fs::write(dir.join("side.txt"), "side\n").unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-q", "-m", "side"]);
        git(&dir, &["switch", "-q", "-"]);
        git(&dir, &["merge", "-q", "--no-ff", "-m", "merge", "side"]);

        let merge = &history(&dir, 10).await.unwrap()[0];
        let files = commit_files(&dir, &merge.id).await.unwrap();
        assert_eq!(files, vec![change("A", "side.txt", None)]);
        let diff = file_diff(&dir, Some(&merge.id), &files[0], DIFF_LINES)
            .await
            .unwrap();
        let texts: Vec<_> = diff.into_iter().map(|d| d.text).collect();
        assert_eq!(texts, ["side.txt", "@@ -0,0 +1 @@", "+side"]);
    }

    #[tokio::test]
    async fn a_revision_shaped_as_an_option_is_refused_and_writes_nothing() {
        let dir = repo("option-revision");
        std::fs::write(dir.join("a.txt"), "one\n").unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-q", "-m", "first"]);
        let written = dir.join("written");
        let rev = format!("--output={}", written.display());

        assert!(commit_files(&dir, &rev).await.is_err());
        let diff = file_diff(&dir, Some(&rev), &change("A", "a.txt", None), DIFF_LINES).await;
        assert!(diff.is_err());
        assert!(!written.exists());
    }

    #[tokio::test]
    async fn a_file_staged_before_the_first_commit_diffs_as_wholly_added() {
        let dir = repo("unborn");
        std::fs::write(dir.join("a.txt"), "first\n").unwrap();
        git(&dir, &["add", "a.txt"]);

        let listed = changes(&dir).await.unwrap();
        assert_eq!(listed, vec![change("A ", "a.txt", None)]);
        let diff = file_diff(&dir, None, &listed[0], DIFF_LINES).await.unwrap();

        let texts: Vec<_> = diff.into_iter().map(|d| d.text).collect();
        assert_eq!(texts, ["a.txt", "@@ -0,0 +1 @@", "+first"]);
    }

    #[tokio::test]
    #[cfg_attr(windows, ignore = "names a file as Windows cannot")]
    async fn a_file_named_like_a_wildcard_diffs_only_itself() {
        let dir = repo("wildcard");
        std::fs::write(dir.join("*.txt"), "star\n").unwrap();
        std::fs::write(dir.join("a.txt"), "a\n").unwrap();
        git(&dir, &["add", "."]);
        git(&dir, &["commit", "-q", "-m", "first"]);
        std::fs::write(dir.join("*.txt"), "star 2\n").unwrap();
        std::fs::write(dir.join("a.txt"), "a 2\n").unwrap();

        let diff = file_diff(&dir, None, &change(" M", "*.txt", None), DIFF_LINES)
            .await
            .unwrap();

        let files: Vec<_> = diff
            .iter()
            .filter(|d| d.kind == DiffKind::File)
            .map(|d| d.text.as_str())
            .collect();
        assert_eq!(files, ["*.txt"]);
    }

    #[tokio::test]
    async fn an_untracked_path_that_leaves_the_worktree_is_not_read() {
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join("secret");
        std::fs::write(&secret, "do not show\n").unwrap();
        let dir = repo("leaving");
        let relative = format!(
            "../{}/secret",
            outside.path().file_name().unwrap().to_string_lossy()
        );
        std::fs::create_dir_all(dir.join("sub")).unwrap();

        for path in [
            secret.to_string_lossy().into_owned(),
            relative,
            "sub/../../x".into(),
        ] {
            let read = file_diff(&dir, None, &change("??", &path, None), DIFF_LINES).await;
            assert!(read.is_err(), "{path}: {read:?}");
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_untracked_symlink_shows_where_it_points_not_what_it_points_to() {
        let outside = tempfile::tempdir().unwrap();
        let secret = outside.path().join("secret");
        std::fs::write(&secret, "do not show\n").unwrap();
        let dir = repo("symlink");
        std::os::unix::fs::symlink(&secret, dir.join("link")).unwrap();
        std::os::unix::fs::symlink(outside.path(), dir.join("away")).unwrap();

        let texts = |d: Vec<DiffLine>| d.into_iter().map(|d| d.text).collect::<Vec<_>>();
        let link = file_diff(&dir, None, &change("??", "link", None), DIFF_LINES)
            .await
            .unwrap();
        assert_eq!(
            texts(link),
            ["link", "@@ -0,0 +1 @@", &format!("+{}", secret.display())]
        );
        let through = file_diff(&dir, None, &change("??", "away/secret", None), DIFF_LINES).await;
        assert!(through.is_err(), "{through:?}");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn an_untracked_fifo_is_refused_without_waiting_for_a_writer() {
        let dir = repo("fifo");
        let fifo = dir.join("pipe");
        let made = std::process::Command::new("mkfifo")
            .arg(&fifo)
            .status()
            .unwrap();
        assert!(made.success());

        let read = tokio::time::timeout(
            std::time::Duration::from_secs(5),
            file_diff(&dir, None, &change("??", "pipe", None), DIFF_LINES),
        )
        .await
        .expect("a fifo is not waited on");
        assert!(read.is_err(), "{read:?}");
    }

    #[test]
    fn a_diff_names_each_file_once_and_marks_what_changed() {
        let out = "diff --git a/src/a.rs b/src/a.rs\nindex 1..2 100644\n--- a/src/a.rs\n+++ b/src/a.rs\n@@ -1,2 +1,2 @@\n keep\n-old\n+new\n";
        let kinds: Vec<_> = parse_diff(out, 100)
            .into_iter()
            .map(|d| (d.kind, d.text))
            .collect();
        assert_eq!(
            kinds,
            vec![
                (DiffKind::File, "src/a.rs".into()),
                (DiffKind::Hunk, "@@ -1,2 +1,2 @@".into()),
                (DiffKind::Context, " keep".into()),
                (DiffKind::Removed, "-old".into()),
                (DiffKind::Added, "+new".into()),
            ]
        );
    }

    #[test]
    fn a_long_diff_is_cut() {
        let out = "+a\n".repeat(10);
        assert_eq!(parse_diff(&out, 3).len(), 3);
    }
    #[test]
    fn a_removed_line_that_looks_like_a_header_is_kept() {
        let out = "diff --git a/x.lua b/x.lua\n--- a/x.lua\n+++ b/x.lua\n@@ -1 +1 @@\n--- old note\n+++i;\n";
        let kinds: Vec<_> = parse_diff(out, 100).into_iter().map(|d| d.kind).collect();
        assert_eq!(
            kinds,
            [
                DiffKind::File,
                DiffKind::Hunk,
                DiffKind::Removed,
                DiffKind::Added
            ]
        );
    }
}
