//! A thread as a window's viewer draws it: its posts one by one, its checks
//! and its files, each in a section of its own.

use adroit_protocol::extension::{Mark, Section, Tone, TreeItem, View};

use crate::{Check, Did, FileChange, Image, Outcome, Post, Thread};

/// `thread` as a view of at most `bound` bytes once sent: one too large is
/// drawn without its images, then without its files' patches too, before it
/// is given up.
pub fn viewed(thread: &Thread, bound: usize) -> Result<View, String> {
    let fits =
        |view: &View| serde_json::to_string(view).map_or(usize::MAX, |sent| sent.len()) <= bound;
    let mut thread = thread.clone();
    let whole = view(&thread);
    if fits(&whole) {
        return Ok(whole);
    }
    thread.images.clear();
    let bare = view(&thread);
    if fits(&bare) {
        return Ok(bare);
    }
    for file in &mut thread.files {
        file.patch = None;
    }
    let barest = view(&thread);
    if fits(&barest) {
        return Ok(barest);
    }
    Err("the thread is too large to show".into())
}

fn view(thread: &Thread) -> View {
    let item = &thread.item;
    let mut about = vec![thread.state.clone()];
    if let Some(pull) = &item.pull {
        about.push(format!("{} → {}", pull.head, pull.base));
    }
    let mut sections = vec![Section {
        title: about.join(" · "),
        text: None,
        view: View::Markdown {
            markdown: format!("[Open on GitHub]({})", item.url),
        },
        folded: false,
    }];
    sections.extend(
        std::iter::once(&thread.body)
            .chain(&thread.said)
            .map(|said| post(said, &thread.images)),
    );
    if !thread.checks.is_empty() {
        sections.push(Section {
            title: "Checks".into(),
            text: Some(standing(&thread.checks)),
            view: View::Tree {
                items: thread.checks.iter().map(check).collect(),
            },
            folded: false,
        });
    }
    if !thread.files.is_empty() {
        let (added, removed) = thread.files.iter().fold((0, 0), |(a, d), file| {
            (a + file.additions, d + file.deletions)
        });
        let count = thread.files.len();
        sections.push(Section {
            title: "Files".into(),
            text: Some(format!(
                "{count} {}, +{added} −{removed}",
                if count == 1 { "file" } else { "files" }
            )),
            view: View::Sections {
                sections: thread.files.iter().map(file).collect(),
            },
            folded: false,
        });
    }
    View::Sections { sections }
}

fn post(said: &Post, images: &[Image]) -> Section {
    let did = match said.did {
        Did::Opened => "opened this",
        Did::Commented => "commented",
        Did::Approved => "approved",
        Did::ChangesRequested => "requested changes",
        Did::Reviewed => "reviewed",
        Did::Dismissed => "dismissed a review",
    };
    let on = said.on.as_ref().map_or(String::new(), |on| match on.line {
        Some(line) => format!(" on {}:{line}", on.path),
        None => format!(" on {}", on.path),
    });
    Section {
        title: format!("{} {did}{on}", said.author),
        text: Some(when(&said.at)),
        view: View::Markdown {
            markdown: shown(&said.body, images),
        },
        folded: false,
    }
}

/// How many checks ended which way, those that failed first.
fn standing(checks: &[Check]) -> String {
    [
        (Outcome::Failed, "failed"),
        (Outcome::Pending, "running"),
        (Outcome::Passed, "passed"),
        (Outcome::Skipped, "skipped"),
    ]
    .iter()
    .filter_map(|(outcome, said)| {
        let n = checks
            .iter()
            .filter(|check| check.outcome == *outcome)
            .count();
        (n > 0).then(|| format!("{n} {said}"))
    })
    .collect::<Vec<_>>()
    .join(", ")
}

fn check(check: &Check) -> TreeItem {
    let (icon, tone, title) = match check.outcome {
        Outcome::Failed => ("x", Some(Tone::Fail), "failed"),
        Outcome::Pending => ("running", Some(Tone::Warn), "running"),
        Outcome::Passed => ("check", Some(Tone::Ok), "passed"),
        Outcome::Skipped => ("skipped", None, "skipped"),
    };
    let said: Vec<&str> = [check.by.as_str(), check.said.as_str()]
        .into_iter()
        .filter(|said| !said.is_empty())
        .collect();
    TreeItem {
        label: check.name.clone(),
        text: (!said.is_empty()).then(|| said.join(" · ")),
        mark: Some(Mark {
            icon: icon.into(),
            tone,
            title: Some(title.into()),
        }),
        link: (!check.link.is_empty()).then(|| check.link.clone()),
        ..TreeItem::default()
    }
}

fn file(file: &FileChange) -> Section {
    let name = match &file.previous {
        Some(previous) => format!("{previous} → {}", file.path),
        None => file.path.clone(),
    };
    Section {
        title: format!("{} {name}", file.status),
        text: Some(format!("+{} −{}", file.additions, file.deletions)),
        view: match &file.patch {
            Some(patch) => View::Diff {
                patch: patch.clone(),
            },
            None => View::Text {
                text: "No diff to show".into(),
            },
        },
        folded: true,
    }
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
            checks: vec![
                Check {
                    name: "test".into(),
                    by: "CI".into(),
                    outcome: Outcome::Failed,
                    link: "https://ci/1".into(),
                    said: "2 failed".into(),
                },
                Check {
                    name: "lint".into(),
                    outcome: Outcome::Passed,
                    ..Check::default()
                },
            ],
        }
    }

    fn sections(view: View) -> Vec<Section> {
        let View::Sections { sections } = view else {
            panic!("{view:?}");
        };
        sections
    }

    #[test]
    fn a_thread_is_its_state_its_posts_oldest_first_its_checks_and_its_files() {
        let shown = sections(viewed(&thread(), usize::MAX).unwrap());

        let titles: Vec<(&str, Option<&str>)> = shown
            .iter()
            .map(|section| (section.title.as_str(), section.text.as_deref()))
            .collect();
        assert_eq!(
            titles,
            [
                ("open · fix → main", None),
                ("alice opened this", Some("2026-12-01 09:30:00 UTC")),
                (
                    "bob requested changes on src/a.rs:3",
                    Some("2026-12-02 10:00:00 UTC")
                ),
                ("Checks", Some("1 failed, 1 passed")),
                ("Files", Some("1 file, +1 −1")),
            ]
        );
        assert_eq!(
            shown[1].view,
            View::Markdown {
                markdown: "It fails: ![shot](data:image/png;base64,AAAA)".into()
            }
        );
        let View::Tree { items } = &shown[3].view else {
            panic!("{:?}", shown[3].view);
        };
        assert_eq!(items[0].text.as_deref(), Some("CI · 2 failed"));
        assert_eq!(
            items[0]
                .mark
                .as_ref()
                .map(|mark| (mark.icon.as_str(), mark.tone)),
            Some(("x", Some(Tone::Fail)))
        );
        assert_eq!(items[0].link.as_deref(), Some("https://ci/1"));
        assert_eq!(items[1].text, None);
        assert_eq!(items[1].link, None);
        let files = sections(shown[4].view.clone());
        assert_eq!(files[0].title, "modified src/a.rs");
        assert!(files[0].folded);
        assert_eq!(
            files[0].view,
            View::Diff {
                patch: "@@ -1 +1 @@\n-a\n+b".into()
            }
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
    fn a_thread_too_large_loses_its_images_then_its_patches_then_is_given_up() {
        let sent = |view: &View| serde_json::to_string(view).unwrap();
        let whole = sent(&viewed(&thread(), usize::MAX).unwrap());
        let mut large = thread();
        large.images[0].data = "A".repeat(10_000);
        large.files[0].patch = Some("p".repeat(10_000));
        let escaped = Thread {
            said: vec![Post {
                body: "\\".repeat(1_000),
                ..Post::default()
            }],
            ..Thread::default()
        };

        let no_images = sent(&viewed(&large, whole.len() + 10_100).unwrap());
        let no_patches = sent(&viewed(&large, whole.len()).unwrap());
        let none = viewed(&large, 100);
        let too_large_once_sent = viewed(&escaped, 1_500);

        assert!(no_images.contains("](https://x/a.png)") && no_images.contains("ppp"));
        assert!(no_patches.contains("No diff to show") && !no_patches.contains("base64"));
        assert!(none.is_err());
        assert!(too_large_once_sent.is_err());
    }
}
