//! The `github` stream: what GitHub holds open of the repository a folder
//! lies in, asked of the machine, which asks `gh` and keeps its login.
//!
//! The window sends a [`GithubRequest`] and the machine answers each with
//! one [`GithubReply`], in the order asked. GitHub is read only when asked,
//! not kept current: it answers slowly and counts every call. The stream
//! lasts until the window ends it.

use serde::{Deserialize, Serialize};

/// What a window asks.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum GithubRequest {
    /// What is open of `listing` in the repository holding `path`.
    List { path: String, listing: Listing },
    /// The pull request or issue `number` read whole.
    Thread {
        path: String,
        listing: Listing,
        number: u64,
    },
}

/// What the machine answers.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum GithubReply {
    /// What is open, newest first, as many as GitHub lists at once.
    Listed {
        /// The repository on GitHub, as `owner/name`.
        slug: String,
        items: Vec<Item>,
    },
    Thread {
        thread: Box<Thread>,
    },
    /// Why it could not be read: no remote on GitHub, no `gh`, no login.
    Failed {
        reason: String,
    },
}

/// Which of a repository's open items on GitHub is read.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Listing {
    Pulls,
    Issues,
}

/// An open pull request or issue.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Item {
    pub number: u64,
    pub title: String,
    /// Its page on GitHub.
    pub url: String,
    /// The login of whoever opened it.
    pub author: String,
    /// Whether it is a pull request marked as a draft.
    #[serde(default)]
    pub draft: bool,
    /// When it was opened and last updated, as GitHub writes a time.
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub labels: Vec<Label>,
    /// The logins it is assigned to.
    #[serde(default)]
    pub assignees: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub milestone: Option<String>,
    /// What only a pull request has.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pull: Option<Pull>,
}

/// A label, with its colour as GitHub gives it: six hex digits.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Label {
    pub name: String,
    #[serde(default)]
    pub color: String,
}

/// What a pull request has beside what an issue has.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Pull {
    /// The branch it merges, and the one it merges into.
    pub head: String,
    pub base: String,
    pub additions: u64,
    pub deletions: u64,
    pub changed_files: u64,
    /// How its review stands, when one is required.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub review: Option<Review>,
    /// Who it awaits a review from: logins, and teams by name.
    #[serde(default)]
    pub requested: Vec<String>,
    pub checks: Checks,
}

/// How a pull request's review stands.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Review {
    Required,
    ChangesRequested,
    Approved,
}

/// The checks run on a pull request's head, counted by how they ended.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Checks {
    pub passed: u32,
    pub failed: u32,
    pub pending: u32,
    /// The names of those that failed.
    #[serde(default)]
    pub failing: Vec<String>,
}

/// A pull request or an issue read whole: what its listing tells, how it
/// stands, its body and everything said on it, oldest first, and the images
/// they show.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Thread {
    pub item: Item,
    /// `open`, `closed`, `merged` or `draft`.
    pub state: String,
    pub body: Post,
    #[serde(default)]
    pub said: Vec<Post>,
    /// The images the posts show, each by the address a post writes it with:
    /// one of a private repository is served only to its login, so the page
    /// could not fetch it.
    #[serde(default)]
    pub images: Vec<Image>,
    /// Of a pull request, the files it changes.
    #[serde(default)]
    pub files: Vec<FileChange>,
    /// Of a pull request, the checks on its head, those that failed first.
    #[serde(default)]
    pub checks: Vec<Check>,
}

/// Something written on a pull request or an issue: its body, a comment or
/// a review.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Post {
    pub author: String,
    pub did: Did,
    /// When, as GitHub writes a time.
    pub at: String,
    /// Its Markdown, as written.
    pub body: String,
    /// Of a comment on a pull request's lines, where it points.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub on: Option<Place>,
}

/// Where a comment on a pull request's lines points: a file, and the line
/// it was written on, or none for a comment on the whole file.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Place {
    pub path: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u64>,
}

/// What a post did.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Did {
    #[default]
    Opened,
    Commented,
    Approved,
    ChangesRequested,
    Reviewed,
    Dismissed,
}

/// An image a post shows: the address the post writes it with, the type it
/// was served as, and its bytes in base64.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Image {
    pub address: String,
    pub mime_type: String,
    pub data: String,
}

/// A file a pull request changes.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct FileChange {
    pub path: String,
    /// `added`, `removed`, `modified`, `renamed` or another word GitHub uses.
    pub status: String,
    /// The path it had, when it was renamed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub previous: Option<String>,
    pub additions: u64,
    pub deletions: u64,
    /// Its unified diff's hunks, none when GitHub gives none, a binary file
    /// or one too large, or when the thread would not fit a message with it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub patch: Option<String>,
}

/// A check run on a pull request's head, or a status set on it.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Check {
    pub name: String,
    /// What ran it: an app's name, or empty for a status.
    pub by: String,
    pub outcome: Outcome,
    /// Where it tells more, on GitHub or elsewhere.
    pub link: String,
    /// What it said of itself, in a line.
    pub said: String,
}

/// How a check ended, or that it has not; ordered as checks are listed.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Outcome {
    Failed,
    #[default]
    Pending,
    Passed,
    Skipped,
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    #[test]
    fn a_window_asks_for_a_listing_or_a_thread_by_the_folder_it_looks_at() {
        assert_eq!(
            serde_json::from_value::<GithubRequest>(
                json!({"op": "list", "path": "/src/api", "listing": "pulls"})
            )
            .unwrap(),
            GithubRequest::List {
                path: "/src/api".into(),
                listing: Listing::Pulls,
            }
        );
        assert_eq!(
            serde_json::from_value::<GithubRequest>(
                json!({"op": "thread", "path": "/src/api", "listing": "issues", "number": 7})
            )
            .unwrap(),
            GithubRequest::Thread {
                path: "/src/api".into(),
                listing: Listing::Issues,
                number: 7,
            }
        );
    }

    #[test]
    fn a_listing_names_its_repository_and_leaves_out_what_an_item_lacks() {
        let reply = GithubReply::Listed {
            slug: "octo/api".into(),
            items: vec![Item {
                number: 7,
                title: "Fix".into(),
                url: "https://github.com/octo/api/issues/7".into(),
                author: "octo".into(),
                created_at: "2026-12-01T00:00:00Z".into(),
                updated_at: "2026-12-02T00:00:00Z".into(),
                ..Item::default()
            }],
        };

        assert_eq!(
            serde_json::to_value(&reply).unwrap(),
            json!({"op": "listed", "slug": "octo/api", "items": [{
                "number": 7, "title": "Fix", "url": "https://github.com/octo/api/issues/7",
                "author": "octo", "draft": false,
                "created_at": "2026-12-01T00:00:00Z", "updated_at": "2026-12-02T00:00:00Z",
                "labels": [], "assignees": []
            }]})
        );
    }

    #[test]
    fn a_pull_s_review_a_post_s_deed_and_a_check_s_outcome_are_words() {
        assert_eq!(
            serde_json::to_value(Review::ChangesRequested).unwrap(),
            json!("changes_requested")
        );
        assert_eq!(
            serde_json::to_value(Did::ChangesRequested).unwrap(),
            json!("changes_requested")
        );
        assert_eq!(
            serde_json::to_value(Outcome::Failed).unwrap(),
            json!("failed")
        );
    }
}
