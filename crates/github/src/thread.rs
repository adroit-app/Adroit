//! A pull request or an issue read whole, with the images it shows.

use std::future::Future;
use std::path::Path;
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use serde::Deserialize;
use tokio::io::{AsyncRead, AsyncReadExt};

use super::{
    Check, Did, FileChange, Image, Item, Label, Listing, Outcome, Place, Post, Pull, Thread, reason,
};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;

use crate::command::{Error, run};

/// An image fetched: the address a post writes it with, the type it was
/// served as, and its bytes.
#[derive(Debug)]
struct Fetched {
    address: String,
    mime: String,
    bytes: Vec<u8>,
}

/// How far a thread's images are fetched.
#[derive(Debug, Clone, Copy)]
struct Bounds {
    /// The most images fetched; those past them are not.
    images: usize,
    /// The most fetched at once.
    at_once: usize,
    /// The most bytes one image may hold.
    each: usize,
    /// The most bytes all of them may hold, so that a thread sent whole still
    /// leaves room for its text.
    total: usize,
}

const BOUNDS: Bounds = Bounds {
    images: 32,
    at_once: 4,
    each: 8 * 1024 * 1024,
    total: 8 * 1024 * 1024,
};

/// The pull request or the issue `number` of the repository at `root`, with
/// its comments, its reviews and the comments on its lines, and the images
/// they show as far as [`BOUNDS`]
/// holds them. An image of a private repository is served
/// only to its login, at an address GitHub signs for a few minutes, so it is
/// fetched here rather than handed on as an address that soon stops
/// working.
pub async fn thread(
    root: impl AsRef<Path>,
    slug: impl AsRef<str>,
    listing: Listing,
    number: u64,
) -> Result<Thread, String> {
    let (root, slug) = (root.as_ref(), slug.as_ref());
    let issue = api(root, &format!("repos/{slug}/issues/{number}"), None).await?;
    let comments = api(
        root,
        &format!("repos/{slug}/issues/{number}/comments?per_page=100"),
        Some(".[]"),
    )
    .await?;
    let (pull, reviews, on_lines) = match listing {
        Listing::Pulls => (
            Some(api(root, &format!("repos/{slug}/pulls/{number}"), None).await?),
            api(
                root,
                &format!("repos/{slug}/pulls/{number}/reviews?per_page=100"),
                Some(".[]"),
            )
            .await?,
            api(
                root,
                &format!("repos/{slug}/pulls/{number}/comments?per_page=100"),
                Some(".[]"),
            )
            .await?,
        ),
        Listing::Issues => (None, String::new(), String::new()),
    };
    let (mut thread, texts) = read(&issue, pull.as_deref(), &comments, &reviews, &on_lines)?;
    if let Some(sha) = pull.as_deref().and_then(head_of) {
        // What cannot be read of them leaves them unlisted, not the thread
        // unread.
        let files_path = format!("repos/{slug}/pulls/{number}/files?per_page=100");
        let runs_path = format!("repos/{slug}/commits/{sha}/check-runs?per_page=100");
        let statuses_path = format!("repos/{slug}/commits/{sha}/status");
        let (files_read, runs, statuses) = tokio::join!(
            api(root, &files_path, Some(".[]")),
            api(root, &runs_path, Some(".check_runs[]")),
            api(root, &statuses_path, Some(".statuses[]")),
        );
        thread.files = files(&files_read.unwrap_or_default());
        thread.checks = checks(&runs.unwrap_or_default(), &statuses.unwrap_or_default());
    }
    let mut wanted: Vec<(String, String)> = Vec::new();
    for (written, fetched) in texts.iter().flat_map(images) {
        if !wanted.iter().any(|(w, _)| *w == written) {
            wanted.push((written, fetched));
        }
    }
    thread.images = fetch_all(wanted, BOUNDS, download)
        .await
        .into_iter()
        .map(|fetched| Image {
            address: fetched.address,
            mime_type: fetched.mime,
            data: STANDARD.encode(fetched.bytes),
        })
        .collect();
    Ok(thread)
}

/// What GitHub's API answers at `path`, the body of each text rendered as
/// HTML beside its Markdown; with `items`, what that jq expression picks of
/// every page, one JSON value after another.
async fn api(root: &Path, path: &str, items: Option<&str>) -> Result<String, String> {
    let mut args = vec![
        "api",
        "-H",
        "Accept: application/vnd.github.full+json",
        path,
    ];
    if let Some(items) = items {
        args.extend(["--paginate", "--jq", items]);
    }
    match run("gh", &args, Some(root)).await {
        Ok(out) => Ok(out),
        Err(Error::Failed { stderr, .. }) => Err(reason(&stderr)),
        Err(e) => Err(e.to_string()),
    }
}

/// A text written on GitHub: its Markdown and, where GitHub gave it, the
/// HTML it renders to, whose images are addresses that can be fetched.
#[derive(Debug, Clone, Default, PartialEq)]
struct Text {
    markdown: String,
    html: String,
}

#[derive(Deserialize)]
struct User {
    login: String,
}

fn login(user: &Option<User>) -> String {
    user.as_ref()
        .map_or_else(|| "ghost".to_string(), |u| u.login.clone())
}

/// A pull request or an issue from what GitHub's API answered: the issue,
/// the pull request when it is one, and the comments, the reviews and the
/// comments on its lines, each a JSON value after another; with every text it
/// holds, the body first, for the images they show.
fn read(
    issue: &str,
    pull: Option<&str>,
    comments: &str,
    reviews: &str,
    on_lines: &str,
) -> Result<(Thread, Vec<Text>), String> {
    #[derive(Deserialize)]
    struct Titled {
        title: String,
    }
    #[derive(Deserialize)]
    struct Issue {
        number: u64,
        title: String,
        html_url: String,
        user: Option<User>,
        body: Option<String>,
        body_html: Option<String>,
        #[serde(default)]
        state: String,
        #[serde(default)]
        created_at: String,
        #[serde(default)]
        updated_at: String,
        #[serde(default)]
        labels: Vec<Label>,
        #[serde(default)]
        assignees: Vec<User>,
        milestone: Option<Titled>,
    }
    #[derive(Deserialize)]
    struct Repo {
        full_name: String,
    }
    #[derive(Deserialize)]
    struct Ref {
        #[serde(rename = "ref")]
        name: String,
        repo: Option<Repo>,
    }
    #[derive(Deserialize)]
    struct PullRead {
        #[serde(default)]
        draft: bool,
        #[serde(default)]
        merged: bool,
        head: Ref,
        base: Ref,
        #[serde(default)]
        additions: u64,
        #[serde(default)]
        deletions: u64,
        #[serde(default)]
        changed_files: u64,
        #[serde(default)]
        requested_reviewers: Vec<User>,
    }
    #[derive(Deserialize)]
    struct Written {
        user: Option<User>,
        body: Option<String>,
        body_html: Option<String>,
        #[serde(default)]
        state: String,
        created_at: Option<String>,
        submitted_at: Option<String>,
        path: Option<String>,
        line: Option<u64>,
        original_line: Option<u64>,
    }
    let unread = |e: serde_json::Error| format!("GitHub answered what cannot be read: {e}");
    let text = |markdown: Option<String>, html: Option<String>| Text {
        markdown: markdown.unwrap_or_default().trim().replace("\r\n", "\n"),
        html: html.unwrap_or_default(),
    };
    let each = |out: &str| -> Result<Vec<Written>, String> {
        serde_json::Deserializer::from_str(out)
            .into_iter::<Written>()
            .collect::<Result<_, _>>()
            .map_err(unread)
    };
    let issue: Issue = serde_json::from_str(issue).map_err(unread)?;
    let pull: Option<PullRead> = pull.map(serde_json::from_str).transpose().map_err(unread)?;
    let state = match &pull {
        Some(p) if p.merged => "merged".to_string(),
        Some(p) if p.draft && issue.state == "open" => "draft".to_string(),
        _ => issue.state.to_lowercase(),
    };
    let comments = each(comments)?.into_iter().map(|c| {
        let at = c.created_at.clone().unwrap_or_default();
        (
            login(&c.user),
            Did::Commented,
            at,
            text(c.body, c.body_html),
            None,
        )
    });
    // A line comment's line is gone once the lines change under it; the line
    // it was written on still tells where it was.
    let on_lines = each(on_lines)?.into_iter().map(|c| {
        let at = c.created_at.clone().unwrap_or_default();
        let on = c.path.map(|path| Place {
            path,
            line: c.line.or(c.original_line),
        });
        (
            login(&c.user),
            Did::Commented,
            at,
            text(c.body, c.body_html),
            on,
        )
    });
    let reviews = each(reviews)?.into_iter().filter_map(|r| {
        let did = match r.state.as_str() {
            "APPROVED" => Did::Approved,
            "CHANGES_REQUESTED" => Did::ChangesRequested,
            "DISMISSED" => Did::Dismissed,
            "PENDING" => return None,
            _ if r.body.as_deref().unwrap_or_default().trim().is_empty() => return None,
            _ => Did::Reviewed,
        };
        let at = r.submitted_at.clone().unwrap_or_default();
        Some((login(&r.user), did, at, text(r.body, r.body_html), None))
    });
    let mut said: Vec<_> = comments.chain(on_lines).chain(reviews).collect();
    said.sort_by(|a, b| a.2.cmp(&b.2));
    let body = text(issue.body, issue.body_html);
    let author = login(&issue.user);
    let texts = std::iter::once(body.clone())
        .chain(said.iter().map(|s| s.3.clone()))
        .collect();
    let thread = Thread {
        item: Item {
            number: issue.number,
            title: issue.title,
            url: issue.html_url,
            author: author.clone(),
            draft: pull.as_ref().is_some_and(|p| p.draft),
            created_at: issue.created_at.clone(),
            updated_at: issue.updated_at,
            labels: issue.labels,
            assignees: issue.assignees.into_iter().map(|a| a.login).collect(),
            milestone: issue.milestone.map(|m| m.title),
            pull: pull.map(|p| Pull {
                head_repository: p.head.repo.map(|repo| repo.full_name),
                head: p.head.name,
                base: p.base.name,
                additions: p.additions,
                deletions: p.deletions,
                changed_files: p.changed_files,
                requested: p.requested_reviewers.into_iter().map(|r| r.login).collect(),
                ..Default::default()
            }),
        },
        state,
        body: Post {
            author,
            did: Did::Opened,
            at: issue.created_at,
            body: body.markdown,
            on: None,
        },
        said: said
            .into_iter()
            .map(|(author, did, at, text, on)| Post {
                author,
                did,
                at,
                body: text.markdown,
                on,
            })
            .collect(),
        images: Vec::new(),
        files: Vec::new(),
        checks: Vec::new(),
    };
    Ok((thread, texts))
}

/// The commit a pull request GitHub's API answered ends at.
fn head_of(pull: &str) -> Option<String> {
    #[derive(Deserialize)]
    struct Head {
        sha: String,
    }
    #[derive(Deserialize)]
    struct Pull {
        head: Head,
    }
    serde_json::from_str::<Pull>(pull).ok().map(|p| p.head.sha)
}

/// The files a pull request changes, as GitHub's API lists them, one JSON
/// value after another.
fn files(out: &str) -> Vec<FileChange> {
    #[derive(Deserialize)]
    struct Listed {
        filename: String,
        #[serde(default)]
        status: String,
        previous_filename: Option<String>,
        #[serde(default)]
        additions: u64,
        #[serde(default)]
        deletions: u64,
        patch: Option<String>,
    }
    serde_json::Deserializer::from_str(out)
        .into_iter::<Listed>()
        .map_while(Result::ok)
        .map(|f| FileChange {
            path: f.filename,
            status: f.status,
            previous: f.previous_filename,
            additions: f.additions,
            deletions: f.deletions,
            patch: f.patch,
        })
        .collect()
}

/// The checks on a pull request's head: its check runs and the statuses
/// set on it, as GitHub's API lists them, each one JSON value after
/// another; those that failed first, then those still running, then the
/// rest, each by name.
fn checks(runs: &str, statuses: &str) -> Vec<Check> {
    #[derive(Deserialize)]
    struct App {
        name: String,
    }
    #[derive(Deserialize)]
    struct Output {
        title: Option<String>,
    }
    #[derive(Deserialize)]
    struct Run {
        name: String,
        #[serde(default)]
        status: String,
        conclusion: Option<String>,
        html_url: Option<String>,
        details_url: Option<String>,
        app: Option<App>,
        output: Option<Output>,
    }
    #[derive(Deserialize)]
    struct Status {
        context: String,
        #[serde(default)]
        state: String,
        target_url: Option<String>,
        description: Option<String>,
    }
    let ran = serde_json::Deserializer::from_str(runs)
        .into_iter::<Run>()
        .map_while(Result::ok)
        .map(|r| Check {
            outcome: match (r.status.as_str(), r.conclusion.as_deref()) {
                ("completed", Some("success" | "neutral")) => Outcome::Passed,
                ("completed", Some("skipped")) => Outcome::Skipped,
                ("completed", _) => Outcome::Failed,
                _ => Outcome::Pending,
            },
            name: r.name,
            by: r.app.map(|a| a.name).unwrap_or_default(),
            link: r.html_url.or(r.details_url).unwrap_or_default(),
            said: r.output.and_then(|o| o.title).unwrap_or_default(),
        });
    let set = serde_json::Deserializer::from_str(statuses)
        .into_iter::<Status>()
        .map_while(Result::ok)
        .map(|s| Check {
            outcome: match s.state.as_str() {
                "success" => Outcome::Passed,
                "pending" => Outcome::Pending,
                _ => Outcome::Failed,
            },
            name: s.context,
            by: String::new(),
            link: s.target_url.unwrap_or_default(),
            said: s.description.unwrap_or_default(),
        });
    let mut all: Vec<Check> = ran.chain(set).collect();
    all.sort_by(|a, b| a.outcome.cmp(&b.outcome).then_with(|| a.name.cmp(&b.name)));
    all
}

/// The images `text` shows, each by the address its Markdown names and the
/// one to fetch it at. GitHub renders an image of a private repository at
/// an address signed for a few minutes, which its HTML holds: the HTML's
/// images stand for the Markdown's in their order when they are as many,
/// and otherwise only by the address an image says it was written as.
fn images(text: &Text) -> Vec<(String, String)> {
    let written: Vec<String> = written_images(&text.markdown)
        .into_iter()
        .filter(|w| w.starts_with("https://") || w.starts_with("http://"))
        .collect();
    let rendered = rendered_images(&text.html);
    if written.len() == rendered.len() {
        return written
            .into_iter()
            .zip(rendered.into_iter().map(|(src, _)| src))
            .collect();
    }
    written
        .into_iter()
        .map(|w| {
            let fetched = rendered
                .iter()
                .find(|(_, canonical)| canonical.as_deref() == Some(w.as_str()))
                .map_or_else(|| w.clone(), |(src, _)| src.clone());
            (w, fetched)
        })
        .collect()
}

/// The addresses of the images Markdown shows, as `![…](…)` or as an
/// `<img>` tag, in the order written; one written inside code is shown as
/// text, not as an image.
fn written_images(markdown: &str) -> Vec<String> {
    let markdown = &without_code(markdown);
    let mut found: Vec<(usize, String)> = Vec::new();
    for (at, _) in markdown.match_indices("![") {
        let rest = &markdown[at..];
        let Some(open) = rest.find("](") else {
            continue;
        };
        let target = rest[open + 2..].trim_start();
        let address = match target.strip_prefix('<') {
            Some(inside) => inside.split('>').next(),
            None => target.split([')', ' ', '\n', '\t']).next(),
        };
        if let Some(address) = address.filter(|a| !a.is_empty()) {
            found.push((at, address.to_string()));
        }
    }
    for (at, tag) in tags(markdown, "img") {
        if let Some(src) = attribute(tag, "src") {
            found.push((at, src));
        }
    }
    found.sort_by_key(|(at, _)| *at);
    found.into_iter().map(|(_, a)| a).collect()
}

/// The images HTML shows, but emoji: each by its `src` and the address it
/// says it was written as, when it says.
fn rendered_images(html: &str) -> Vec<(String, Option<String>)> {
    tags(html, "img")
        .into_iter()
        .filter(|(_, tag)| !attribute(tag, "class").is_some_and(|c| c.contains("emoji")))
        .filter_map(|(_, tag)| Some((attribute(tag, "src")?, attribute(tag, "data-canonical-src"))))
        .collect()
}

/// Every `<name …>` tag of `text`, where it starts and what it holds up to
/// its `>`.
fn tags<'a>(text: &'a str, name: &str) -> Vec<(usize, &'a str)> {
    let open = format!("<{name}");
    text.match_indices(&open)
        .filter_map(|(at, _)| {
            let rest = &text[at + open.len()..];
            rest.starts_with(|c: char| c.is_whitespace())
                .then(|| rest.find('>').map(|end| (at, &rest[..end])))
                .flatten()
        })
        .collect()
}

/// The value of the attribute `name` of a tag's insides, quoted or not,
/// its character references read.
fn attribute(tag: &str, name: &str) -> Option<String> {
    let mut rest = tag;
    loop {
        let at = rest.find(name)?;
        let before = rest[..at].chars().next_back();
        let after = rest[at + name.len()..].trim_start();
        rest = &rest[at + name.len()..];
        if !before.is_some_and(char::is_whitespace) {
            continue;
        }
        let Some(value) = after.strip_prefix('=') else {
            continue;
        };
        let value = value.trim_start();
        let raw = match value.chars().next() {
            Some(q @ ('"' | '\'')) => value[1..].split(q).next()?,
            _ => value
                .split(|c: char| c.is_whitespace() || c == '/')
                .next()?,
        };
        return Some(
            raw.replace("&quot;", "\"")
                .replace("&#39;", "'")
                .replace("&lt;", "<")
                .replace("&gt;", ">")
                .replace("&amp;", "&"),
        );
    }
}

/// `markdown` with what it writes as code, in spans, fenced blocks and
/// indented blocks, blanked out, so that an image or a tag written there is
/// not taken; every other byte stays where it was.
fn without_code(markdown: &str) -> String {
    let mut kept = markdown.as_bytes().to_vec();
    let mut blank = |from: usize, to: usize| {
        for byte in &mut kept[from..to] {
            if *byte != b'\n' {
                *byte = b' ';
            }
        }
    };
    let mut fence: Option<(char, usize)> = None;
    let mut after_blank = true;
    let mut in_indented = false;
    let mut at = 0;
    for line in markdown.split_inclusive('\n') {
        let (start, end) = (at, at + line.len());
        at = end;
        let body = line.trim_end_matches(['\n', '\r']);
        let trimmed = body.trim_start_matches(' ');
        let indent = body.len() - trimmed.len();
        let run = |c: char| trimmed.chars().take_while(|&t| t == c).count();
        if let Some((c, n)) = fence {
            blank(start, end);
            if indent < 4 && run(c) >= n && trimmed[run(c)..].trim().is_empty() {
                fence = None;
            }
            continue;
        }
        if indent < 4
            && let Some(c) = ['`', '~'].into_iter().find(|&c| run(c) >= 3)
        {
            fence = Some((c, run(c)));
            blank(start, end);
            continue;
        }
        let blank_line = trimmed.is_empty();
        in_indented = !blank_line && indent >= 4 && (after_blank || in_indented);
        if in_indented {
            blank(start, end);
        }
        after_blank = blank_line;
    }
    let mut spans = Vec::new();
    let text = String::from_utf8_lossy(&kept).into_owned();
    let ticks = |from: usize| text[from..].bytes().take_while(|&b| b == b'`').count();
    let mut at = 0;
    while let Some(found) = text[at..].find('`') {
        let open = at + found;
        let n = ticks(open);
        let mut search = open + n;
        let close = loop {
            let Some(next) = text[search..].find('`') else {
                break None;
            };
            let candidate = search + next;
            let m = ticks(candidate);
            if m == n {
                break Some(candidate + m);
            }
            search = candidate + m;
        };
        match close {
            Some(end) => {
                spans.push((open, end));
                at = end;
            }
            None => at = open + n,
        }
    }
    let mut kept = text.into_bytes();
    for (from, to) in spans {
        for byte in &mut kept[from..to] {
            if *byte != b'\n' {
                *byte = b' ';
            }
        }
    }
    String::from_utf8_lossy(&kept).into_owned()
}

/// The hosts an image is fetched from: those GitHub renders the images of
/// posts at, its camo proxy standing for any other host, and the one
/// github.com sends an attachment's address on to. Nothing else is asked, so
/// an address written in a post cannot reach a service on this machine or
/// its network.
const IMAGE_HOSTS: &[&str] = &[
    "github.com",
    "camo.githubusercontent.com",
    "private-user-images.githubusercontent.com",
    "user-images.githubusercontent.com",
    "github-production-user-asset-6210df.s3.amazonaws.com",
];

/// Whether an image may be fetched at `address`: over https from one of
/// [`IMAGE_HOSTS`], named exactly, with no user or port.
fn allowed(address: &str) -> bool {
    let Some(rest) = address.strip_prefix("https://") else {
        return false;
    };
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    IMAGE_HOSTS.iter().any(|h| host.eq_ignore_ascii_case(h))
}

/// The bytes images may still take, shared by every fetch of a thread.
#[derive(Debug)]
struct Budget(AtomicUsize);

impl Budget {
    fn new(total: usize) -> Self {
        Budget(AtomicUsize::new(total))
    }

    /// Takes `n` bytes, unless fewer are left.
    fn take(&self, n: usize) -> bool {
        self.0
            .try_update(Ordering::SeqCst, Ordering::SeqCst, |left| {
                left.checked_sub(n)
            })
            .is_ok()
    }

    /// Gives back `n` bytes taken for an image that was not kept.
    fn give(&self, n: usize) {
        self.0.fetch_add(n, Ordering::SeqCst);
    }

    #[cfg(test)]
    fn left(&self) -> usize {
        self.0.load(Ordering::SeqCst)
    }
}

/// What `from` serves, read only while it stays within `each` bytes and what
/// is left of `budget`; none once it goes past either, its bytes given back.
async fn read_capped(
    mut from: impl AsyncRead + Unpin,
    each: usize,
    budget: &Budget,
) -> Option<Vec<u8>> {
    let mut kept = Vec::new();
    let mut chunk = vec![0u8; 64 * 1024];
    loop {
        let read = match from.read(&mut chunk).await {
            Ok(read) => read,
            Err(_) => {
                budget.give(kept.len());
                return None;
            }
        };
        if read == 0 {
            return Some(kept);
        }
        if kept.len() + read > each || !budget.take(read) {
            budget.give(kept.len());
            return None;
        }
        kept.extend_from_slice(&chunk[..read]);
    }
}

/// Each image of `wanted`, by the address it was written with and the one to
/// fetch it at, fetched with `get` within `bounds`: the first
/// [`Bounds::images`] of them, so many at once, each given its own bound and
/// the budget all share. Those that cannot be fetched, are served as no
/// image or go past a bound are left out; the rest keep their order.
async fn fetch_all<G, F>(wanted: Vec<(String, String)>, bounds: Bounds, get: G) -> Vec<Fetched>
where
    G: Fn(String, usize, Arc<Budget>) -> F,
    F: Future<Output = Option<(Vec<u8>, &'static str)>> + Send + 'static,
{
    let budget = Arc::new(Budget::new(bounds.total));
    let gate = Arc::new(tokio::sync::Semaphore::new(bounds.at_once));
    let mut fetching = tokio::task::JoinSet::new();
    for (n, (written, address)) in wanted.into_iter().take(bounds.images).enumerate() {
        let fetched = get(address, bounds.each, budget.clone());
        let gate = gate.clone();
        fetching.spawn(async move {
            let _turn = gate.acquire_owned().await.ok()?;
            let (bytes, mime) = fetched.await?;
            Some((
                n,
                Fetched {
                    address: written,
                    mime: mime.to_string(),
                    bytes,
                },
            ))
        });
    }
    let mut fetched = Vec::new();
    while let Some(done) = fetching.join_next().await {
        if let Ok(Some(one)) = done {
            fetched.push(one);
        }
    }
    fetched.sort_by_key(|(n, _)| *n);
    fetched.into_iter().map(|(_, image)| image).collect()
}

/// The most redirects an image's address is followed through.
const REDIRECTS: usize = 3;

/// The image at `address` and the type it was served as, fetched with curl
/// within `each` bytes and what is left of `budget`. Every address asked,
/// the first and each one a redirect names, must be [`allowed`]: curl
/// follows none itself, so none leads elsewhere.
async fn download(
    mut address: String,
    each: usize,
    budget: Arc<Budget>,
) -> Option<(Vec<u8>, &'static str)> {
    let most = each.to_string();
    for _ in 0..=REDIRECTS {
        if !allowed(&address) {
            return None;
        }
        let mut child = tokio::process::Command::new("curl")
            .args([
                "--silent",
                "--fail",
                "--proto",
                "=https",
                "--max-time",
                "30",
                "--max-filesize",
                &most,
                "--write-out",
                "%{stderr}%{http_code}\n%{content_type}\n%{redirect_url}",
                "--url",
                &address,
            ])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .ok()?;
        let stdout = child.stdout.take()?;
        let mut errors = child.stderr.take()?.take(64 * 1024);
        let mut said = String::new();
        let (body, _) = tokio::join!(
            read_capped(stdout, each, &budget),
            errors.read_to_string(&mut said),
        );
        let body = body?;
        let given_back = |budget: &Budget| budget.give(body.len());
        if !child.wait().await.ok()?.success() {
            given_back(&budget);
            return None;
        }
        let mut lines = said.lines();
        let (code, kind, next) = (lines.next()?, lines.next()?, lines.next());
        if code.starts_with('3') {
            given_back(&budget);
            address = next.filter(|n| !n.is_empty())?.to_string();
            continue;
        }
        let Some(mime) = mime(kind).filter(|_| code == "200") else {
            given_back(&budget);
            return None;
        };
        return Some((body, mime));
    }
    None
}

/// The type of an image as it was served, or none when what was served is
/// no image a page shows.
fn mime(content_type: &str) -> Option<&'static str> {
    let kind = content_type.split(';').next()?.trim().to_ascii_lowercase();
    Some(match kind.as_str() {
        "image/png" => "image/png",
        "image/jpeg" | "image/jpg" => "image/jpeg",
        "image/gif" => "image/gif",
        "image/webp" => "image/webp",
        "image/svg+xml" => "image/svg+xml",
        "image/avif" => "image/avif",
        "image/bmp" => "image/bmp",
        _ => return None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const PULL_ISSUE: &str = r#"{
        "number": 7, "title": "Fix the parser", "html_url": "https://github.com/o/r/pull/7",
        "user": {"login": "alice"}, "body": "It broke on tabs.\r\n", "body_html": "<p>It broke on tabs.</p>",
        "state": "open", "created_at": "2026-11-01T09:00:00Z", "updated_at": "2026-11-05T00:00:00Z",
        "labels": [{"name": "bug", "color": "d73a4a"}], "assignees": [{"login": "you"}],
        "milestone": {"title": "v1"}
    }"#;
    const PULL: &str = r#"{"draft": false, "merged": false,
        "head": {"ref": "fix-parser", "repo": {"full_name": "o/r"}}, "base": {"ref": "main"},
        "additions": 10, "deletions": 2, "changed_files": 3,
        "requested_reviewers": [{"login": "rev"}]}"#;

    fn text(markdown: &str, html: &str) -> Text {
        Text {
            markdown: markdown.into(),
            html: html.into(),
        }
    }

    #[test]
    fn a_pull_request_reads_with_its_body_and_what_was_said_on_it_oldest_first() {
        let comments =
            r#"{"user": {"login": "bob"}, "body": "Later.", "created_at": "2026-11-03T00:00:00Z"}"#;
        let reviews = concat!(
            r#"{"user": {"login": "carol"}, "body": "", "state": "APPROVED", "submitted_at": "2026-11-04T00:00:00Z"}"#,
            "\n",
            r#"{"user": {"login": "dave"}, "body": "", "state": "COMMENTED", "submitted_at": "2026-11-02T00:00:00Z"}"#,
            "\n",
            r#"{"user": {"login": "erin"}, "body": "Looks fine.", "state": "COMMENTED", "submitted_at": "2026-11-02T00:00:00Z"}"#,
            "\n",
            r#"{"user": {"login": "fay"}, "body": "draft", "state": "PENDING", "submitted_at": null}"#,
        );
        let (thread, texts) = read(PULL_ISSUE, Some(PULL), comments, reviews, "").unwrap();
        assert_eq!(
            thread.body,
            Post {
                author: "alice".into(),
                did: Did::Opened,
                at: "2026-11-01T09:00:00Z".into(),
                body: "It broke on tabs.".into(),
                on: None,
            }
        );
        let said: Vec<_> = thread
            .said
            .iter()
            .map(|p| (p.author.as_str(), p.did, p.body.as_str()))
            .collect();
        assert_eq!(
            said,
            [
                ("erin", Did::Reviewed, "Looks fine."),
                ("bob", Did::Commented, "Later."),
                ("carol", Did::Approved, ""),
            ]
        );
        assert_eq!(texts.len(), 4);
        assert_eq!(thread.state, "open");
        let item = &thread.item;
        assert_eq!(item.labels[0].name, "bug");
        assert_eq!(item.assignees, ["you"]);
        assert_eq!(item.milestone.as_deref(), Some("v1"));
        let pull = item.pull.as_ref().unwrap();
        assert_eq!(
            (pull.head.as_str(), pull.base.as_str()),
            ("fix-parser", "main")
        );
        assert_eq!(
            (pull.additions, pull.deletions, pull.changed_files),
            (10, 2, 3)
        );
        assert_eq!(pull.requested, ["rev"]);
    }

    #[test]
    fn comments_on_a_pull_request_s_lines_are_said_in_time_order_where_they_point() {
        let reviews = r#"{"user": {"login": "carol"}, "body": "", "state": "COMMENTED", "submitted_at": "2026-11-02T00:00:00Z"}"#;
        let on_lines = concat!(
            r#"{"user": {"login": "carol"}, "body": "Off by one. ![shot](https://x/shot.png)", "path": "src/a.rs", "line": 12, "original_line": 10, "created_at": "2026-11-02T00:00:00Z"}"#,
            "\n",
            r#"{"user": {"login": "alice"}, "body": "Fixed.", "path": "src/a.rs", "line": null, "original_line": 10, "created_at": "2026-11-04T00:00:00Z"}"#,
            "\n",
            r#"{"user": null, "body": "On the file.", "path": "README.md", "line": null, "original_line": null, "created_at": "2026-11-03T00:00:00Z"}"#,
        );
        let comments =
            r#"{"user": {"login": "bob"}, "body": "Later.", "created_at": "2026-11-05T00:00:00Z"}"#;

        let (thread, texts) = read(PULL_ISSUE, Some(PULL), comments, reviews, on_lines).unwrap();

        let said: Vec<_> = thread
            .said
            .iter()
            .map(|p| (p.author.as_str(), p.body.as_str(), p.on.clone()))
            .collect();
        let on = |path: &str, line: Option<u64>| {
            Some(Place {
                path: path.into(),
                line,
            })
        };
        assert_eq!(
            said,
            [
                (
                    "carol",
                    "Off by one. ![shot](https://x/shot.png)",
                    on("src/a.rs", Some(12))
                ),
                ("ghost", "On the file.", on("README.md", None)),
                ("alice", "Fixed.", on("src/a.rs", Some(10))),
                ("bob", "Later.", None),
            ]
        );
        assert!(thread.said.iter().all(|p| p.did == Did::Commented));
        assert!(
            texts
                .iter()
                .any(|t| written_images(&t.markdown) == ["https://x/shot.png"])
        );
    }

    #[test]
    fn an_issue_with_no_body_and_no_author_reads_as_one_by_a_ghost_with_nothing_said() {
        let issue = r#"{
            "number": 3, "title": "Crash", "html_url": "https://github.com/o/r/issues/3",
            "user": null, "body": null, "state": "open", "created_at": "2026-11-01T09:00:00Z"
        }"#;
        let (thread, _) = read(issue, None, "", "", "").unwrap();
        assert_eq!(thread.body.author, "ghost");
        assert_eq!(thread.body.body, "");
        assert_eq!(thread.item.pull, None);
    }

    #[test]
    fn a_pull_request_stands_as_a_draft_while_open_and_as_merged_once_merged() {
        let stands = |pull: &str| read(PULL_ISSUE, Some(pull), "", "", "").unwrap().0.state;
        assert_eq!(
            stands(&PULL.replace(r#""draft": false"#, r#""draft": true"#)),
            "draft"
        );
        assert_eq!(
            stands(&PULL.replace(r#""merged": false"#, r#""merged": true"#)),
            "merged"
        );
    }

    fn wanted(n: usize) -> Vec<(String, String)> {
        (0..n)
            .map(|i| (format!("https://x/{i}"), format!("https://y/{i}")))
            .collect()
    }

    const BOUNDED: Bounds = Bounds {
        images: 3,
        at_once: 2,
        each: 8,
        total: 10,
    };

    #[tokio::test]
    async fn images_past_the_most_fetched_are_not_fetched_at_all() {
        let asked = std::sync::Mutex::new(Vec::new());
        let got = fetch_all(wanted(5), BOUNDED, |address, _, _| {
            asked.lock().unwrap().push(address);
            async { Some((vec![1], "image/png")) }
        })
        .await;
        assert_eq!(asked.into_inner().unwrap().len(), 3);
        let addresses: Vec<_> = got.iter().map(|i| i.address.as_str()).collect();
        assert_eq!(addresses, ["https://x/0", "https://x/1", "https://x/2"]);
        assert_eq!(got[0].bytes, [1]);
    }

    #[tokio::test]
    async fn no_more_images_are_fetched_at_once_than_allowed() {
        let running = Arc::new(AtomicUsize::new(0));
        let most = Arc::new(AtomicUsize::new(0));
        let bounds = Bounds {
            images: 6,
            ..BOUNDED
        };
        let got = fetch_all(wanted(6), bounds, |_, _, _| {
            let (running, most) = (running.clone(), most.clone());
            async move {
                let now = running.fetch_add(1, Ordering::SeqCst) + 1;
                most.fetch_max(now, Ordering::SeqCst);
                tokio::time::sleep(std::time::Duration::from_millis(20)).await;
                running.fetch_sub(1, Ordering::SeqCst);
                Some((vec![1], "image/png"))
            }
        })
        .await;
        assert_eq!(got.len(), 6);
        assert_eq!(most.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn images_are_read_only_as_far_as_the_bytes_allowed_in_all_hold_them() {
        let got = fetch_all(wanted(3), BOUNDED, |address, each, budget| async move {
            let size = if address.ends_with('2') { 3 } else { 6 };
            let served = vec![1u8; size];
            let bytes = read_capped(&served[..], each, &budget).await?;
            Some((bytes, "image/gif"))
        })
        .await;
        let sizes: Vec<_> = got.iter().map(|i| i.bytes.len()).collect();
        assert!(sizes.iter().sum::<usize>() <= 10, "{sizes:?}");
        assert!(sizes.contains(&3), "{sizes:?}");
        assert_eq!(sizes.len(), 2, "{sizes:?}");
    }

    #[tokio::test]
    async fn an_image_past_its_own_bound_is_dropped_while_read_and_gives_its_bytes_back() {
        let budget = Budget::new(100);
        let big = [0u8; 9];
        assert_eq!(read_capped(&big[..], 8, &budget).await, None);
        assert_eq!(budget.left(), 100);
        let small = vec![0u8; 8];
        assert_eq!(read_capped(&small[..], 8, &budget).await, Some(small));
        assert_eq!(budget.left(), 92);
    }

    #[tokio::test]
    async fn an_image_past_what_is_left_of_the_bytes_in_all_is_dropped() {
        let budget = Budget::new(5);
        let served = [0u8; 6];
        assert_eq!(read_capped(&served[..], 8, &budget).await, None);
        assert_eq!(budget.left(), 5);
    }

    #[test]
    fn an_image_is_fetched_only_over_https_from_the_hosts_github_serves_them_from() {
        for address in [
            "https://camo.githubusercontent.com/2",
            "https://private-user-images.githubusercontent.com/1.png?jwt=t",
            "https://user-images.githubusercontent.com/1/a.png",
            "https://github.com/user-attachments/assets/a",
            "https://github-production-user-asset-6210df.s3.amazonaws.com/1/a.png",
            "https://GitHub.com/user-attachments/assets/a",
        ] {
            assert!(allowed(address), "{address}");
        }
        for address in [
            "http://github.com/user-attachments/assets/a",
            "https://localhost/a.png",
            "https://127.0.0.1/a.png",
            "https://169.254.169.254/latest/meta-data",
            "https://github.com.evil.example/a.png",
            "https://github.com@evil.example/a.png",
            "https://evil.example/?github.com",
            "https://github.com:8443/a.png",
            "https://example.com/b.png",
            "file:///etc/passwd",
            "github.com/a.png",
        ] {
            assert!(!allowed(address), "{address}");
        }
    }

    #[test]
    fn an_image_written_inside_code_is_not_taken() {
        let markdown = concat!(
            "`![span](https://x/span.png)` and ``![two](https://x/two.png)``\n",
            "```md\n![fenced](https://x/fenced.png)\n<img src=\"https://x/tag.png\">\n```\n",
            "~~~~\n![tilde](https://x/tilde.png)\n~~~~\n",
            "\n    ![indented](https://x/indented.png)\n\n",
            "![kept](https://x/kept.png) ` not closed ![also](https://x/also.png)",
        );
        assert_eq!(
            written_images(markdown),
            ["https://x/kept.png", "https://x/also.png"]
        );
    }

    #[test]
    fn a_pull_request_s_files_read_with_their_diffs_and_where_a_renamed_one_was() {
        let out = concat!(
            r#"{"filename": "src/a.rs", "status": "modified", "additions": 2, "deletions": 1, "patch": "@@ -1 +1,2 @@\n-a\n+b\n+c"}"#,
            "\n",
            r#"{"filename": "img.png", "status": "added", "additions": 0, "deletions": 0}"#,
            "\n",
            r#"{"filename": "new.rs", "status": "renamed", "previous_filename": "old.rs", "additions": 0, "deletions": 0}"#,
        );
        let read = files(out);
        assert_eq!(read.len(), 3);
        assert_eq!(read[0].patch.as_deref(), Some("@@ -1 +1,2 @@\n-a\n+b\n+c"));
        assert_eq!((read[0].additions, read[0].deletions), (2, 1));
        assert_eq!(read[1].patch, None);
        assert_eq!(read[2].previous.as_deref(), Some("old.rs"));
    }

    #[test]
    fn checks_list_those_that_failed_then_those_running_then_the_rest() {
        let runs = concat!(
            r#"{"name": "lint", "status": "completed", "conclusion": "failure", "html_url": "https://x/1", "app": {"name": "GitHub Actions"}, "output": {"title": "2 errors"}}"#,
            "\n",
            r#"{"name": "build", "status": "completed", "conclusion": "success", "html_url": "https://x/2"}"#,
            "\n",
            r#"{"name": "docs", "status": "completed", "conclusion": "skipped"}"#,
            "\n",
            r#"{"name": "test", "status": "in_progress", "conclusion": null}"#,
        );
        let statuses = r#"{"context": "ci/old", "state": "error", "target_url": "https://y", "description": "broke"}"#;
        let read = checks(runs, statuses);
        let named: Vec<_> = read.iter().map(|c| (c.name.as_str(), c.outcome)).collect();
        assert_eq!(
            named,
            [
                ("ci/old", Outcome::Failed),
                ("lint", Outcome::Failed),
                ("test", Outcome::Pending),
                ("build", Outcome::Passed),
                ("docs", Outcome::Skipped),
            ]
        );
        assert_eq!(read[1].by, "GitHub Actions");
        assert_eq!(read[1].said, "2 errors");
        assert_eq!(read[1].link, "https://x/1");
        assert_eq!(read[0].said, "broke");
    }

    #[test]
    fn a_pull_request_ends_at_its_head() {
        assert_eq!(
            head_of(r#"{"head": {"sha": "abc"}}"#).as_deref(),
            Some("abc")
        );
        assert_eq!(head_of("{}"), None);
    }

    #[test]
    fn an_image_is_known_by_the_type_it_was_served_as() {
        assert_eq!(mime("image/png"), Some("image/png"));
        assert_eq!(mime("image/jpg; charset=binary"), Some("image/jpeg"));
        assert_eq!(mime("text/html; charset=utf-8"), None);
    }

    #[test]
    fn the_images_markdown_shows_are_found_in_the_order_written_however_written() {
        let markdown = concat!(
            "![a](https://x/a.png \"title\") then <img width=\"10\" src=\"https://x/b.png\">\n",
            "![c](<https://x/c d.png>) and ![d](d.png) <imgx src=\"no\">"
        );
        assert_eq!(
            written_images(markdown),
            [
                "https://x/a.png",
                "https://x/b.png",
                "https://x/c d.png",
                "d.png"
            ]
        );
    }

    #[test]
    fn a_private_image_is_fetched_at_the_signed_address_its_html_holds_in_its_place() {
        let shown = text(
            "![a](https://github.com/user-attachments/assets/a)\n![b](https://example.com/b.png)",
            concat!(
                r#"<p><a href="x"><img src="https://private-user-images.githubusercontent.com/1.png?jwt=t&amp;s=1" alt="a"></a>"#,
                r#"<img src="https://camo.githubusercontent.com/2" data-canonical-src="https://example.com/b.png"></p>"#,
            ),
        );
        assert_eq!(
            images(&shown),
            [
                (
                    "https://github.com/user-attachments/assets/a".to_string(),
                    "https://private-user-images.githubusercontent.com/1.png?jwt=t&s=1".to_string()
                ),
                (
                    "https://example.com/b.png".to_string(),
                    "https://camo.githubusercontent.com/2".to_string()
                ),
            ]
        );
    }

    #[test]
    fn images_the_html_does_not_match_one_for_one_are_fetched_by_what_they_say_or_as_written() {
        let shown = text(
            "`![no](https://x/code.png)` ![b](https://example.com/b.png) ![c](https://x/c.png)",
            concat!(
                r#"<img class="emoji" src="https://x/smile.png">"#,
                r#"<img src="https://camo/2" data-canonical-src="https://example.com/b.png">"#,
            ),
        );
        assert_eq!(
            images(&shown),
            [
                (
                    "https://example.com/b.png".to_string(),
                    "https://camo/2".to_string()
                ),
                ("https://x/c.png".to_string(), "https://x/c.png".to_string()),
            ]
        );
    }
}
