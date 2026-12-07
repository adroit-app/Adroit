//! A thread written as Markdown, for a window's viewer to draw.

use crate::{Check, Did, FileChange, Image, Outcome, Post, Thread};

/// `thread` as Markdown of at most `bound` bytes: one too large is written
/// without its images, then without its files' patches too, before it is
/// given up.
pub fn written(thread: &Thread, bound: usize) -> Result<String, String> {
    // Measured as it is sent, in JSON, where some characters take more.
    let fits =
        |text: &str| serde_json::to_string(text).map_or(usize::MAX, |sent| sent.len()) <= bound;
    let mut thread = thread.clone();
    let whole = markdown(&thread);
    if fits(&whole) {
        return Ok(whole);
    }
    thread.images.clear();
    let bare = markdown(&thread);
    if fits(&bare) {
        return Ok(bare);
    }
    for file in &mut thread.files {
        file.patch = None;
    }
    let barest = markdown(&thread);
    if fits(&barest) {
        return Ok(barest);
    }
    Err("the thread is too large to show".into())
}

fn markdown(thread: &Thread) -> String {
    let item = &thread.item;
    let mut about = vec![format!("**{}**", thread.state)];
    if let Some(pull) = &item.pull {
        about.push(format!("`{}` → `{}`", pull.head, pull.base));
    }
    about.push(format!("[Open on GitHub]({})", item.url));
    let mut out = about.join(" · ");
    for said in std::iter::once(&thread.body).chain(&thread.said) {
        out.push_str("\n\n---\n\n");
        out.push_str(&post(said, &thread.images));
    }
    if !thread.checks.is_empty() {
        out.push_str("\n\n## Checks\n");
        for one in &thread.checks {
            out.push('\n');
            out.push_str(&check(one));
        }
    }
    if !thread.files.is_empty() {
        out.push_str("\n\n## Files");
        for one in &thread.files {
            out.push_str("\n\n");
            out.push_str(&file(one));
        }
    }
    out
}

fn post(said: &Post, images: &[Image]) -> String {
    let did = match said.did {
        Did::Opened => "opened this",
        Did::Commented => "commented",
        Did::Approved => "approved",
        Did::ChangesRequested => "requested changes",
        Did::Reviewed => "reviewed",
        Did::Dismissed => "dismissed a review",
    };
    let on = said.on.as_ref().map_or(String::new(), |on| match on.line {
        Some(line) => format!(" on `{}:{line}`", on.path),
        None => format!(" on `{}`", on.path),
    });
    let mut out = format!("**{}** {did}{on} · {}", said.author, when(&said.at));
    if !said.body.trim().is_empty() {
        out.push_str("\n\n");
        out.push_str(&closed(&shown(&said.body, images)));
    }
    out
}

/// `body` with a code fence it leaves open closed, so that what follows it
/// is not read as code.
fn closed(body: &str) -> String {
    let mut open: Option<(char, usize)> = None;
    for line in body.lines() {
        // Four spaces in make a line code, not a fence.
        let indent = line.len() - line.trim_start_matches(' ').len();
        if indent > 3 {
            continue;
        }
        let line = &line[indent..];
        let Some(mark) = line.chars().next().filter(|c| *c == '`' || *c == '~') else {
            continue;
        };
        let run = line.chars().take_while(|c| *c == mark).count();
        if run < 3 {
            continue;
        }
        match open {
            None => open = Some((mark, run)),
            Some((opened, length))
                if opened == mark && run >= length && line[run..].trim().is_empty() =>
            {
                open = None;
            }
            Some(_) => {}
        }
    }
    match open {
        Some((mark, length)) => format!("{body}\n{}", mark.to_string().repeat(length)),
        None => body.into(),
    }
}

fn check(check: &Check) -> String {
    let mark = match check.outcome {
        Outcome::Failed => "✗",
        Outcome::Pending => "…",
        Outcome::Passed => "✓",
        Outcome::Skipped => "–",
    };
    let mut out = format!("- {mark} {}", check.name);
    if !check.by.is_empty() {
        out.push_str(&format!(" ({})", check.by));
    }
    if !check.said.is_empty() {
        out.push_str(&format!(": {}", check.said));
    }
    if !check.link.is_empty() {
        out.push_str(&format!(" [more]({})", check.link));
    }
    out
}

fn file(file: &FileChange) -> String {
    let name = match &file.previous {
        Some(previous) => format!("`{previous}` → `{}`", file.path),
        None => format!("`{}`", file.path),
    };
    let mut out = format!(
        "**{}** {name} +{} −{}",
        file.status, file.additions, file.deletions
    );
    match &file.patch {
        Some(patch) => {
            let fence = fence(patch);
            out.push_str(&format!("\n\n{fence}diff\n{patch}\n{fence}"));
        }
        None => out.push_str("\n\nNo diff to show"),
    }
    out
}

/// A fence longer than any run of backticks in `text`, so that none closes it.
fn fence(text: &str) -> String {
    let longest = text.split(|c| c != '`').map(str::len).max().unwrap_or(0);
    "`".repeat(longest.max(2) + 1)
}

/// A time as GitHub writes it, read more easily.
fn when(at: &str) -> String {
    match at.strip_suffix('Z') {
        Some(utc) => format!("{} UTC", utc.replacen('T', " ", 1)),
        None => at.into(),
    }
}

/// `markdown` with each image fetched shown from its bytes rather than its
/// address: one of a private repository is served only to its login.
fn shown(markdown: &str, images: &[Image]) -> String {
    let mut images: Vec<&Image> = images.iter().collect();
    // Longest first, and only where the address ends: one address may begin
    // another.
    images.sort_by_key(|image| std::cmp::Reverse(image.address.len()));
    let mut out = markdown.to_string();
    for image in images {
        if image.address.is_empty() {
            continue;
        }
        let data = format!("data:{};base64,{}", image.mime_type, image.data);
        let mut replaced = String::with_capacity(out.len());
        let mut rest = out.as_str();
        while let Some(at) = rest.find(&image.address) {
            let after = &rest[at + image.address.len()..];
            let ends = after
                .chars()
                .next()
                .is_none_or(|c| c.is_whitespace() || ")\"'<>]".contains(c));
            replaced.push_str(&rest[..at]);
            replaced.push_str(if ends { &data } else { &image.address });
            rest = after;
        }
        replaced.push_str(rest);
        out = replaced;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Item, Place, Pull};

    fn thread() -> Thread {
        Thread {
            item: Item {
                number: 12,
                title: "Fix the login".into(),
                url: "https://github.com/o/r/pull/12".into(),
                pull: Some(Pull {
                    head: "fix".into(),
                    base: "main".into(),
                    ..Pull::default()
                }),
                ..Item::default()
            },
            state: "open".into(),
            body: Post {
                author: "alice".into(),
                did: Did::Opened,
                at: "2026-12-01T09:30:00Z".into(),
                body: "It fails: ![shot](https://x/a.png)".into(),
                on: None,
            },
            said: vec![Post {
                author: "bob".into(),
                did: Did::ChangesRequested,
                at: "2026-12-02T10:00:00Z".into(),
                body: "Not here.".into(),
                on: Some(Place {
                    path: "src/a.rs".into(),
                    line: Some(3),
                }),
            }],
            images: vec![Image {
                address: "https://x/a.png".into(),
                mime_type: "image/png".into(),
                data: "AAAA".into(),
            }],
            files: vec![FileChange {
                path: "src/a.rs".into(),
                status: "modified".into(),
                previous: None,
                additions: 1,
                deletions: 1,
                patch: Some("@@ -1 +1 @@\n-a\n+b".into()),
            }],
            checks: vec![Check {
                name: "test".into(),
                by: "CI".into(),
                outcome: Outcome::Failed,
                link: "https://ci/1".into(),
                said: "2 failed".into(),
            }],
        }
    }

    #[test]
    fn a_thread_reads_as_its_posts_oldest_first_its_checks_and_its_files() {
        let written = written(&thread(), usize::MAX).unwrap();

        assert_eq!(
            written,
            "**open** · `fix` → `main` · [Open on GitHub](https://github.com/o/r/pull/12)\n\n---\n\n\
             **alice** opened this · 2026-12-01 09:30:00 UTC\n\nIt fails: ![shot](data:image/png;base64,AAAA)\n\n---\n\n\
             **bob** requested changes on `src/a.rs:3` · 2026-12-02 10:00:00 UTC\n\nNot here.\n\n\
             ## Checks\n\n- ✗ test (CI): 2 failed [more](https://ci/1)\n\n\
             ## Files\n\n**modified** `src/a.rs` +1 −1\n\n```diff\n@@ -1 +1 @@\n-a\n+b\n```"
        );
    }

    #[test]
    fn an_image_is_shown_from_its_bytes_only_where_its_address_ends() {
        let images = [
            Image {
                address: "https://x/a".into(),
                mime_type: "image/png".into(),
                data: "S".into(),
            },
            Image {
                address: "https://x/a.png".into(),
                mime_type: "image/png".into(),
                data: "L".into(),
            },
        ];

        assert_eq!(
            shown(
                "![](https://x/a.png) ![](https://x/a) https://x/ab",
                &images
            ),
            "![](data:image/png;base64,L) ![](data:image/png;base64,S) https://x/ab"
        );
    }

    #[test]
    fn a_post_that_leaves_a_fence_open_has_it_closed() {
        assert_eq!(
            closed("see\n````rust\nfn a() {}"),
            "see\n````rust\nfn a() {}\n````"
        );
        assert_eq!(closed("~~~\nx\n~~~"), "~~~\nx\n~~~");
        assert_eq!(closed("```\n~~~\n```"), "```\n~~~\n```");
        assert_eq!(closed("``` not\n```` closed"), "``` not\n```` closed\n```");
        assert_eq!(closed("```text\n    ```"), "```text\n    ```\n```");
    }

    #[test]
    fn a_patch_holding_a_fence_is_fenced_longer() {
        assert_eq!(fence("a ```` b"), "`````");
        assert_eq!(fence("plain"), "```");
    }

    #[test]
    fn a_thread_too_large_loses_its_images_then_its_patches_then_is_given_up() {
        let whole = written(&thread(), usize::MAX).unwrap();
        let mut large = thread();
        large.images[0].data = "A".repeat(10_000);
        large.files[0].patch = Some("p".repeat(10_000));

        let no_images = written(&large, 12_000).unwrap();
        let no_patches = written(&large, whole.len()).unwrap();
        let escaped = Thread {
            said: vec![Post {
                body: "\\".repeat(100),
                ..Post::default()
            }],
            ..Thread::default()
        };
        let none = written(&large, 100);
        let too_large_once_sent = written(&escaped, 150);

        assert!(no_images.contains("](https://x/a.png)") && no_images.contains("ppp"));
        assert!(no_patches.contains("No diff to show") && !no_patches.contains("base64"));
        assert!(none.is_err());
        assert!(too_large_once_sent.is_err());
    }
}
