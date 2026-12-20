//! adroit.github: the pull requests and issues open on GitHub of the
//! repository a worktree belongs to, read with `gh`, and one of them read
//! whole when the user opens it.

use std::collections::HashMap;
use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use adroit_extension::{Commanded, Event, Link, Replier, RpcError};
use adroit_protocol::extension::{
    Badge, Contribution, ItemCommand, Mark, StartOffer, Subject, Tone, TreeItem, View,
};
use adroit_protocol::sessions::Fetched;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use tokio::sync::mpsc;
use tokio::task::JoinHandle;

use crate::view::viewed;
use crate::{
    Checks, Counts, Item, Listing, Pull, Read, Remote, choose, count, list, on_branch, slugs,
    thread,
};

/// Its manifest. The host replaces the program it names with the one it
/// runs from.
pub const MANIFEST: &str = r#"
id = "adroit.github"
version = "0.1.0"
name = "GitHub"
about = "Pull requests and issues of a worktree's repository, read with gh."
runs = "machine"
permissions = ["vcs"]

[engines]
adroit = "^0.1"

[entry]
command = ["adroit-next", "extension", "github"]

[[contributes.status]]
id = "open"
title = "GitHub"
subjects = ["worktree"]

[[contributes.providers]]
kind = "repository-search"
rank = 0

[[contributes.details]]
id = "branch"
title = "This branch"
subjects = ["worktree"]

[[contributes.details]]
id = "pulls"
title = "Pull requests"
subjects = ["worktree"]

[[contributes.details]]
id = "issues"
title = "Issues"
subjects = ["worktree"]

[[contributes.commands]]
id = "refresh"
title = "Ask GitHub again"
subjects = ["worktree"]

[[contributes.commands]]
id = "open"
title = "Open"
subjects = ["worktree"]

[[contributes.settings]]
key = "every"
title = "Minutes between readings"
type = "number"
default = 5
"#;

/// The fewest and the most minutes between readings: GitHub counts every
/// call.
const SHORTEST: f64 = 1.0;
const LONGEST: f64 = 1440.0;

/// The most a thread's Markdown holds, leaving room in a link's message for
/// the rest of the answer.
const THREAD_BOUND: usize = 12 << 20;

/// What the command `open` is run with: the item chosen.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Chosen {
    listing: Listing,
    number: u64,
}

/// A worktree a window looks at.
struct Reading {
    task: JoinHandle<()>,
    /// Which of the tasks started it is; one let go of may have told already.
    turn: u64,
    /// The requests to read it again, answered once it is read.
    asked: Vec<Value>,
}

/// Serves its host on standard input and output until the host is done.
pub async fn run() -> io::Result<()> {
    let (mut link, settings) = Link::stdio().await?;
    let search = std::sync::Arc::new(crate::search::Search::default());
    let every = settings
        .get("every")
        .and_then(Value::as_f64)
        .filter(|every| every.is_finite())
        .map_or(5.0, |every| every.clamp(SHORTEST, LONGEST));
    let every = Duration::from_secs_f64(every * 60.0);
    let (told, mut read) = mpsc::unbounded_channel();
    let mut reading: HashMap<Subject, Reading> = HashMap::new();
    let mut turn = 0;
    let mut start = |subject: &Subject, path: &str, link: &Link<_>, asked: Vec<Value>| {
        turn += 1;
        let turn = turn;
        let (replier, path, subject, told) = (
            link.replier(),
            path.to_string(),
            subject.clone(),
            told.clone(),
        );
        let task = tokio::spawn(async move {
            loop {
                let contributions = added(&replier, &path).await;
                if told.send((subject.clone(), turn, contributions)).is_err() {
                    return;
                }
                tokio::time::sleep(every).await;
            }
        });
        Reading { task, turn, asked }
    };
    loop {
        tokio::select! {
            event = link.next() => match event {
                Event::Watch(subject) => {
                    if let Subject::Worktree { path } = &subject {
                        let asked = match reading.remove(&subject) {
                            Some(old) => {
                                old.task.abort();
                                old.asked
                            }
                            None => Vec::new(),
                        };
                        let started = start(&subject, path, &link, asked);
                        reading.insert(subject, started);
                    }
                }
                Event::Unwatch(subject) => {
                    if let Some(old) = reading.remove(&subject) {
                        old.task.abort();
                        for request in &old.asked {
                            link.answer(request, Ok(Commanded::default())).await?;
                        }
                    }
                }
                Event::Command { request, id, subject, argument } => {
                    let Subject::Worktree { path } = &subject else {
                        link.answer(&request, Err(refused("only a worktree is read"))).await?;
                        continue;
                    };
                    match id.as_str() {
                        "refresh" => {
                            let Some(old) = reading.remove(&subject) else {
                                link.answer(&request, Ok(Commanded::default())).await?;
                                continue;
                            };
                            old.task.abort();
                            let mut asked = old.asked;
                            asked.push(request);
                            let started = start(&subject, path, &link, asked);
                            reading.insert(subject, started);
                        }
                        "open" => {
                            let replier = link.replier();
                            let path = path.clone();
                            tokio::spawn(async move {
                                let opened = open(&replier, &path, argument).await;
                                let _ = replier.answer(&request, opened.map_err(|e| refused(&e))).await;
                            });
                        }
                        _ => link.answer(&request, Err(refused("no such command"))).await?,
                    }
                }
                Event::Provide { request, provider, asked } => {
                    let search = search.clone();
                    let replier = link.replier();
                    tokio::spawn(async move {
                        let answer = if provider == adroit_extension::repositories::KIND {
                            search.answer(asked).await
                        } else { Err(RpcError { code: RpcError::METHOD_NOT_FOUND, message: format!("it provides no {provider}") }) };
                        let _ = replier.provided(&request, answer).await;
                    });
                }
                Event::Shutdown { request } => {
                    for (_, old) in reading.drain() {
                        old.task.abort();
                    }
                    link.let_go(&request).await?;
                }
                Event::End => return Ok(()),
            },
            Some((subject, turn, contributions)) = read.recv() => {
                if let Some(now) = reading.get_mut(&subject)
                    && now.turn == turn
                {
                    let asked = std::mem::take(&mut now.asked);
                    link.update(subject, contributions).await?;
                    for request in &asked {
                        link.answer(request, Ok(Commanded::default())).await?;
                    }
                }
            }
        }
    }
}

fn refused(why: &str) -> RpcError {
    RpcError {
        code: -32000,
        message: why.into(),
    }
}

/// Where a worktree is on GitHub.
struct Located {
    /// The root of the worktree, where `gh` is run.
    root: PathBuf,
    /// The remote pull requests and issues are read of.
    remote: Remote,
    /// Every repository on GitHub it has as a remote, a fork of its own too.
    own: Vec<String>,
    /// The branches the worktree is on.
    branches: Vec<String>,
}

/// Where the worktree holding `path` is on GitHub; `None` when it is on no
/// GitHub.
async fn located<W>(replier: &Replier<W>, path: &str) -> Result<Option<Located>, String>
where
    W: tokio::io::AsyncWrite + Unpin,
{
    let Some(repository) = replier.repository(path).await.map_err(|e| e.message)? else {
        return Ok(None);
    };
    let remotes: Vec<(String, String)> = repository
        .remotes
        .into_iter()
        .map(|remote| (remote.name, remote.url))
        .collect();
    Ok(choose(&remotes).map(|remote| Located {
        root: PathBuf::from(repository.root),
        remote,
        own: slugs(&remotes),
        branches: repository.branches,
    }))
}

/// Of `found`, the pull requests from one of `branches` of a repository in
/// `own`: a stranger's fork's branch of the same name is another branch.
fn branch_pulls(found: Vec<Item>, branches: &[String], own: &[String]) -> Vec<Item> {
    let mut kept: Vec<Item> = Vec::new();
    for item in found {
        let ours = item.pull.as_ref().is_some_and(|pull| {
            branches.contains(&pull.head)
                && pull
                    .head_repository
                    .as_ref()
                    .is_some_and(|repository| own.contains(repository))
        });
        if ours && !kept.iter().any(|one| one.number == item.number) {
            kept.push(item);
        }
    }
    kept
}

/// What it adds about the worktree holding `path`: nothing when it is on no
/// GitHub, what is open there, or why that could not be read.
async fn added<W>(replier: &Replier<W>, path: &str) -> Vec<Contribution>
where
    W: tokio::io::AsyncWrite + Unpin,
{
    let failed = |reason: String| {
        vec![
            Contribution::Status {
                id: "open".into(),
                title: None,
                text: reason,
                level: None,
                tone: Some(Tone::Warn),
                note: None,
                icon: None,
            },
            refresh(),
        ]
    };
    let located = match located(replier, path).await {
        Ok(Some(located)) => located,
        Ok(None) => return Vec::new(),
        Err(reason) => return failed(reason),
    };
    let (root, slug) = (&located.root, &located.remote.slug);
    // Asked by branch, as the listing reads only the most recent ones.
    let on_branches = async {
        let mut found = Vec::new();
        for branch in &located.branches {
            found.extend(on_branch(root, slug, branch).await.unwrap_or_default());
        }
        branch_pulls(found, &located.branches, &located.own)
    };
    let (counted, pulls, issues, ours) = tokio::join!(
        count(root, slug),
        list(root, slug, Listing::Pulls),
        list(root, slug, Listing::Issues),
        on_branches,
    );
    match counted {
        Ok(counted) => contributions(slug, counted, pulls, issues, &ours),
        Err(reason) => failed(reason),
    }
}

fn contributions(
    slug: &str,
    counted: Counts,
    pulls: Read,
    issues: Read,
    ours: &[Item],
) -> Vec<Contribution> {
    let plural = |n: u64, one: &str, many: &str| format!("{n} {}", if n == 1 { one } else { many });
    let status = Contribution::Status {
        id: "open".into(),
        title: None,
        text: format!(
            "{}, {} on {slug}",
            plural(counted.pulls, "pull request", "pull requests"),
            plural(counted.issues, "issue", "issues"),
        ),
        level: None,
        tone: None,
        note: None,
        icon: None,
    };
    let section = |id: &str, title: &str, listing: Listing, read: Read| Contribution::Details {
        id: id.into(),
        title: title.into(),
        view: match read {
            Ok(items) if items.is_empty() => View::Text {
                text: "None open".into(),
            },
            Ok(items) => View::Tree {
                items: items.iter().map(|item| tree_item(item, listing)).collect(),
            },
            Err(reason) => View::Text { text: reason },
        },
    };
    let mut added = vec![status, refresh()];
    if !ours.is_empty() {
        added.push(Contribution::Details {
            id: "branch".into(),
            title: "This branch".into(),
            view: View::Tree {
                items: ours
                    .iter()
                    .map(|item| tree_item(item, Listing::Pulls))
                    .collect(),
            },
        });
    }
    added.extend([
        section("pulls", "Pull requests", Listing::Pulls, pulls),
        section("issues", "Issues", Listing::Issues, issues),
    ]);
    added
}

fn refresh() -> Contribution {
    Contribution::Command {
        id: "refresh".into(),
        title: None,
        icon: Some("refresh".into()),
    }
}

fn tree_item(item: &Item, listing: Listing) -> TreeItem {
    let mut said = vec![item.author.clone()];
    if let Some(day) = item.updated_at.get(..10) {
        said.push(day.into());
    }
    if item.draft {
        said.push("draft".into());
    }
    let icon = match (&item.pull, item.draft) {
        (Some(_), true) => "pull-request-draft",
        (Some(_), false) => "pull-request",
        (None, _) => "issue",
    };
    let badges = item
        .labels
        .iter()
        .map(|label| Badge {
            text: label.name.clone(),
            color: (!label.color.is_empty()).then(|| format!("#{}", label.color)),
        })
        .collect();
    let chosen = Chosen {
        listing,
        number: item.number,
    };
    TreeItem {
        label: format!("#{} {}", item.number, item.title),
        text: Some(said.join(" · ")),
        command: Some(ItemCommand {
            id: "open".into(),
            argument: serde_json::to_value(chosen).expect("a choice serializes"),
        }),
        icon: Some(icon.into()),
        badges,
        mark: item.pull.as_ref().and_then(|pull| checked(&pull.checks)),
        muted: item.draft,
        ..TreeItem::default()
    }
}

/// How a pull request's checks stand, the worst first; none with no check.
fn checked(checks: &Checks) -> Option<Mark> {
    let (icon, tone) = if checks.failed > 0 {
        ("x", Tone::Fail)
    } else if checks.pending > 0 {
        ("running", Tone::Warn)
    } else if checks.passed > 0 {
        ("check", Tone::Ok)
    } else {
        return None;
    };
    let said: Vec<String> = [
        (checks.failed, "failed"),
        (checks.pending, "running"),
        (checks.passed, "passed"),
    ]
    .into_iter()
    .filter(|(n, _)| *n > 0)
    .map(|(n, said)| format!("{n} {said}"))
    .collect();
    Some(Mark {
        icon: icon.into(),
        tone: Some(tone),
        title: Some(said.join(", ")),
    })
}

/// The item `argument` chose, of the repository the worktree holding `path`
/// belongs to, read whole.
async fn open<W>(replier: &Replier<W>, path: &str, argument: Value) -> Result<Commanded, String>
where
    W: tokio::io::AsyncWrite + Unpin,
{
    let chosen: Chosen =
        serde_json::from_value(argument).map_err(|e| format!("no item chosen: {e}"))?;
    let Located { root, remote, .. } = located(replier, path)
        .await?
        .ok_or("the repository has no remote on GitHub")?;
    let read = thread(&root, &remote.slug, chosen.listing, chosen.number).await?;
    let start = match (chosen.listing, read.item.pull.as_ref()) {
        (_, Some(pull)) => Some(offered(&root, &remote, chosen.number, pull)),
        (Listing::Issues, None) => Some(issue_offered(
            &root,
            chosen.number,
            &read.item.title,
            &read.item.url,
        )),
        (Listing::Pulls, None) => None,
    };
    Ok(Commanded {
        message: None,
        view: Some(viewed(&read, THREAD_BOUND)?),
        start,
    })
}

/// A session on the pull request `number`, in a worktree of the repository
/// at `root` on its branch when it is in the repository itself, or else at
/// its head, which GitHub keeps for a fork's too.
fn offered(root: &Path, remote: &Remote, number: u64, pull: &Pull) -> StartOffer {
    let (worktree, from) = if pull.head_repository.as_deref() == Some(remote.slug.as_str()) {
        let from = Fetched::Branch {
            remote: remote.name.clone(),
            branch: pull.head.clone(),
        };
        (pull.head.clone(), from)
    } else {
        let from = Fetched::Reference {
            remote: remote.name.clone(),
            reference: format!("refs/pull/{number}/head"),
        };
        (format!("pr-{number}"), from)
    };
    StartOffer {
        cwd: root.display().to_string(),
        worktree,
        from: Some(from),
        prompt: None,
    }
}

/// A session on the issue `number`, in a new worktree of the repository at
/// `root` made on what it works on, its first prompt naming the issue.
fn issue_offered(root: &Path, number: u64, title: &str, url: &str) -> StartOffer {
    StartOffer {
        cwd: root.display().to_string(),
        worktree: format!("issue-{number}"),
        from: None,
        prompt: Some(format!("Resolve #{number}: {title}\n\n{url}")),
    }
}

#[cfg(test)]
mod tests {
    use adroit_extension::Manifest;

    use super::*;
    use crate::Label;

    #[test]
    fn its_manifest_reads_as_one_of_adroit_s_own() {
        let manifest = Manifest::parse(MANIFEST, true).unwrap();

        assert_eq!(manifest.id, "adroit.github");
        assert!(manifest.permissions.contains("vcs"));
    }

    #[test]
    fn a_pull_request_is_offered_on_its_branch_or_else_at_its_head() {
        let remote = Remote {
            name: "upstream".into(),
            slug: "o/r".into(),
        };
        let own = Pull {
            head: "fix-login".into(),
            head_repository: Some("o/r".into()),
            ..Pull::default()
        };
        let fork = Pull {
            head: "main".into(),
            head_repository: Some("someone/r".into()),
            ..Pull::default()
        };

        let on_branch = offered(Path::new("/src/r"), &remote, 12, &own);
        let at_head = offered(Path::new("/src/r"), &remote, 13, &fork);

        assert_eq!(
            on_branch,
            StartOffer {
                cwd: "/src/r".into(),
                worktree: "fix-login".into(),
                from: Some(Fetched::Branch {
                    remote: "upstream".into(),
                    branch: "fix-login".into()
                }),
                prompt: None,
            }
        );
        assert_eq!(
            at_head,
            StartOffer {
                cwd: "/src/r".into(),
                worktree: "pr-13".into(),
                from: Some(Fetched::Reference {
                    remote: "upstream".into(),
                    reference: "refs/pull/13/head".into()
                }),
                prompt: None,
            }
        );
    }

    #[test]
    fn an_issue_is_offered_in_a_worktree_of_its_own_with_a_prompt_naming_it() {
        let offer = issue_offered(
            Path::new("/src/r"),
            7,
            "Login token expires early",
            "https://github.com/o/r/issues/7",
        );

        assert_eq!(
            offer,
            StartOffer {
                cwd: "/src/r".into(),
                worktree: "issue-7".into(),
                from: None,
                prompt: Some(
                    "Resolve #7: Login token expires early\n\nhttps://github.com/o/r/issues/7"
                        .into()
                ),
            }
        );
    }

    #[test]
    fn the_pull_request_of_the_branch_the_worktree_is_on_is_shown_on_its_own() {
        let on = |number: u64, head: &str, repository: &str| Item {
            number,
            title: format!("Pull {number}"),
            pull: Some(Pull {
                head: head.into(),
                head_repository: Some(repository.into()),
                ..Pull::default()
            }),
            ..Item::default()
        };
        let found = vec![
            on(11, "other", "o/r"),
            on(12, "fix-login", "someone/r"),
            on(13, "fix-login", "o/r"),
            on(14, "fix-login", "me/r"),
            on(13, "fix-login", "o/r"),
        ];
        let own = ["o/r".to_string(), "me/r".to_string()];
        let counted = Counts {
            pulls: 3,
            issues: 0,
        };

        let ours = branch_pulls(found.clone(), &["fix-login".into()], &own);
        let added = contributions("o/r", counted, Ok(Vec::new()), Ok(Vec::new()), &ours);
        let elsewhere = contributions(
            "o/r",
            counted,
            Ok(Vec::new()),
            Ok(Vec::new()),
            &branch_pulls(found, &["main".into()], &own),
        );

        let branch = added.iter().find_map(|one| match one {
            Contribution::Details { id, view, .. } if id == "branch" => Some(view),
            _ => None,
        });
        let Some(View::Tree { items }) = branch else {
            panic!("{added:?}");
        };
        assert_eq!(
            items
                .iter()
                .map(|item| item.label.as_str())
                .collect::<Vec<_>>(),
            ["#13 Pull 13", "#14 Pull 14"]
        );
        assert!(
            !elsewhere
                .iter()
                .any(|one| matches!(one, Contribution::Details { id, .. } if id == "branch"))
        );
    }

    #[test]
    fn what_is_open_is_counted_and_each_item_opens_by_its_number() {
        let pull = Item {
            number: 12,
            title: "Fix the login".into(),
            author: "alice".into(),
            draft: true,
            updated_at: "2026-12-06T09:00:00Z".into(),
            labels: vec![
                Label {
                    name: "bug".into(),
                    color: "d73a4a".into(),
                },
                Label {
                    name: "plain".into(),
                    color: String::new(),
                },
            ],
            pull: Some(Pull {
                checks: Checks {
                    failed: 1,
                    passed: 3,
                    ..Checks::default()
                },
                ..Pull::default()
            }),
            ..Item::default()
        };
        let counted = Counts {
            pulls: 1,
            issues: 40,
        };

        let added = contributions(
            "o/r",
            counted,
            Ok(vec![pull]),
            Err("gh is not logged in".into()),
            &[],
        );

        let [
            Contribution::Status { text, .. },
            Contribution::Command {
                id: refresh, icon, ..
            },
            Contribution::Details { view: pulls, .. },
            Contribution::Details { view: issues, .. },
        ] = added.as_slice()
        else {
            panic!("{added:?}");
        };
        assert_eq!(text, "1 pull request, 40 issues on o/r");
        assert_eq!(refresh, "refresh");
        assert_eq!(icon.as_deref(), Some("refresh"));
        let View::Tree { items } = pulls else {
            panic!("{pulls:?}");
        };
        assert_eq!(items[0].label, "#12 Fix the login");
        assert_eq!(items[0].text.as_deref(), Some("alice · 2026-12-06 · draft"));
        assert_eq!(items[0].icon.as_deref(), Some("pull-request-draft"));
        assert!(items[0].muted);
        assert_eq!(
            items[0].badges,
            [
                Badge {
                    text: "bug".into(),
                    color: Some("#d73a4a".into())
                },
                Badge {
                    text: "plain".into(),
                    color: None
                },
            ]
        );
        assert_eq!(
            items[0].mark,
            Some(Mark {
                icon: "x".into(),
                tone: Some(Tone::Fail),
                title: Some("1 failed, 3 passed".into()),
            })
        );
        let command = items[0].command.as_ref().unwrap();
        assert_eq!(
            serde_json::from_value::<Chosen>(command.argument.clone()).unwrap(),
            Chosen {
                listing: Listing::Pulls,
                number: 12
            }
        );
        assert_eq!(
            issues,
            &View::Text {
                text: "gh is not logged in".into()
            }
        );
    }
}
