//! GitHub's repository choices for a command picker.

use adroit_extension::repositories::{QUERY_TIMEOUT, RepositoryChoice, RepositoryChoices};
use adroit_protocol::file::{CloneOffer, MAX_REPOSITORY_CHOICES};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::Mutex;

const LIST_LIMIT: usize = 1000;
// Leave time for the host to receive an address fallback when gh stalls.
const LOOKUP_TIMEOUT: Duration = QUERY_TIMEOUT.saturating_sub(Duration::from_secs(5));

struct Reading<T> {
    when: Instant,
    value: Result<T, String>,
}
type Entry<T> = Arc<Mutex<Option<Reading<T>>>>;
struct Cache<T> {
    entries: Mutex<HashMap<String, Entry<T>>>,
}
impl<T> Default for Cache<T> {
    fn default() -> Self {
        Self {
            entries: Mutex::new(HashMap::new()),
        }
    }
}
impl<T: Clone> Cache<T> {
    async fn get(
        &self,
        key: &str,
        fetch: impl std::future::Future<Output = Result<T, String>>,
    ) -> Result<T, String> {
        let entry = {
            let mut entries = self.entries.lock().await;
            if !entries.contains_key(key)
                && entries.len() >= 32
                && let Some(old) = entries.keys().next().cloned()
            {
                entries.remove(&old);
            }
            entries
                .entry(key.into())
                .or_insert_with(|| Arc::new(Mutex::new(None)))
                .clone()
        };
        let mut entry = entry.lock().await;
        if let Some(reading) = entry.as_ref() {
            let ttl = if reading.value.is_ok() {
                Duration::from_secs(300)
            } else {
                Duration::from_secs(15)
            };
            if reading.when.elapsed() < ttl {
                return reading.value.clone();
            }
        }
        let value = fetch.await;
        *entry = Some(Reading {
            when: Instant::now(),
            value: value.clone(),
        });
        value
    }
}

#[derive(Default)]
pub(crate) struct Search {
    accounts: Cache<Vec<String>>,
    repositories: Cache<Vec<RemoteRepository>>,
}

impl Search {
    pub(crate) async fn answer(
        &self,
        asked: serde_json::Value,
    ) -> Result<serde_json::Value, adroit_extension::RpcError> {
        use adroit_extension::repositories::Request;
        let invalid = |message: String| adroit_extension::RpcError {
            code: adroit_extension::RpcError::INVALID_PARAMS,
            message,
        };
        let Request::Search { query } = serde_json::from_value(asked)
            .map_err(|error: serde_json::Error| invalid(error.to_string()))?;
        if query.len() > 2048 {
            return Err(invalid("the repository query is too long".into()));
        }
        let found = match parse(&query) {
            None => RepositoryChoices::default(),
            Some(Typed::Hint) => RepositoryChoices {
                choices: vec![RepositoryChoice::Query {
                    title: "Find a GitHub repository".into(),
                    query: "github:".into(),
                }],
                ..Default::default()
            },
            Some(Typed::Invalid) => RepositoryChoices {
                handled: true,
                problem: Some("Use github:owner/repository to find a GitHub repository".into()),
                ..Default::default()
            },
            Some(Typed::Owners(needle)) => match self.accounts.get("current", accounts()).await {
                Ok(logins) => owners(&needle, &logins),
                Err(problem) => RepositoryChoices {
                    handled: true,
                    problem: Some(problem),
                    ..Default::default()
                },
            },
            Some(Typed::Repositories { owner, needle }) => {
                let read = self
                    .repositories
                    .get(&owner.to_ascii_lowercase(), read_repositories(&owner))
                    .await;
                repositories(&owner, &needle, read)
            }
        };
        serde_json::to_value(found).map_err(|error| adroit_extension::RpcError {
            code: adroit_extension::RpcError::INTERNAL_ERROR,
            message: error.to_string(),
        })
    }
}

async fn gh(args: &[&str]) -> Result<String, String> {
    tokio::time::timeout(LOOKUP_TIMEOUT, crate::command::github(args))
        .await
        .map_err(|_| "GitHub did not answer in time".to_string())?
        .map_err(|error| error.to_string())
}

async fn accounts() -> Result<Vec<String>, String> {
    let (user, organizations) = tokio::join!(
        gh(&["api", "user", "--jq", ".login", "--cache", "300s"]),
        gh(&[
            "api",
            "user/orgs",
            "--paginate",
            "--jq",
            ".[].login",
            "--cache",
            "300s"
        ]),
    );
    let user = user?;
    let organizations = organizations.unwrap_or_default();
    Ok(user
        .lines()
        .take(1)
        .chain(organizations.lines())
        .map(str::trim)
        .filter(|login| !login.is_empty())
        .map(String::from)
        .collect())
}

async fn read_repositories(owner: &str) -> Result<Vec<RemoteRepository>, String> {
    let limit = LIST_LIMIT.to_string();
    let output = gh(&[
        "repo",
        "list",
        owner,
        "--limit",
        &limit,
        "--json",
        "name,description",
    ])
    .await?;
    serde_json::from_str(&output)
        .map_err(|error| format!("GitHub's repository list cannot be read: {error}"))
}

#[derive(Debug, PartialEq, Eq)]
enum Typed {
    Hint,
    Owners(String),
    Repositories { owner: String, needle: String },
    Invalid,
}

fn parse(query: &str) -> Option<Typed> {
    let query = query.trim();
    let lower = query.to_ascii_lowercase();
    if "github:".starts_with(&lower) && !lower.contains(':') {
        return Some(Typed::Hint);
    }
    if !lower.starts_with("github:") {
        return None;
    }
    let rest = &query[7..];
    let owner = |name: &str| {
        name.len() <= 39
            && name
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || byte == b'-')
            && !name.starts_with('-')
    };
    match rest.split_once('/') {
        None if owner(rest) => Some(Typed::Owners(rest.into())),
        Some((name, needle))
            if !name.is_empty()
                && owner(name)
                && !name.ends_with('-')
                && !needle.contains('/')
                && !needle.chars().any(char::is_control) =>
        {
            Some(Typed::Repositories {
                owner: name.into(),
                needle: needle.into(),
            })
        }
        _ => Some(Typed::Invalid),
    }
}

fn matches(needle: &str, value: &str) -> bool {
    let value = value.to_ascii_lowercase();
    needle.to_ascii_lowercase().split_whitespace().all(|word| {
        let mut chars = value.chars();
        word.chars()
            .all(|wanted| chars.by_ref().any(|found| found == wanted))
    })
}

fn owners(needle: &str, logins: &[String]) -> RepositoryChoices {
    let mut seen = std::collections::HashSet::new();
    let mut choices: Vec<_> = logins
        .iter()
        .filter(|login| matches(needle, login) && seen.insert(login.to_ascii_lowercase()))
        .map(|login| RepositoryChoice::Query {
            title: login.clone(),
            query: format!("github:{login}/"),
        })
        .collect();
    let truncated = choices.len() > MAX_REPOSITORY_CHOICES;
    choices.truncate(MAX_REPOSITORY_CHOICES);
    RepositoryChoices {
        handled: true,
        choices,
        truncated,
        problem: None,
    }
}

#[derive(Clone, Deserialize)]
struct RemoteRepository {
    name: String,
    #[serde(default)]
    description: Option<String>,
}

fn name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 100
        && !matches!(name, "." | "..")
        && !name.starts_with('-')
        && name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-' | b'.'))
}

fn repository(owner: &str, name: &str, description: Option<String>) -> RepositoryChoice {
    let path = format!("github.com/{owner}/{name}");
    RepositoryChoice::Clone {
        repository: CloneOffer {
            target: path.clone(),
            path,
        },
        description,
    }
}

fn repositories(
    owner: &str,
    needle: &str,
    read: Result<Vec<RemoteRepository>, String>,
) -> RepositoryChoices {
    let mut found = RepositoryChoices {
        handled: true,
        ..Default::default()
    };
    match read {
        Ok(mut read) => {
            found.truncated = read.len() >= LIST_LIMIT;
            let exact = read
                .iter()
                .position(|repo| repo.name.eq_ignore_ascii_case(needle));
            if let Some(index) = exact {
                let repository = read.remove(index);
                read.insert(0, repository);
            }
            found.choices = read
                .into_iter()
                .filter(|repo| name(&repo.name) && matches(needle, &repo.name))
                .map(|repo| repository(owner, &repo.name, repo.description))
                .collect();
            if found.truncated && name(needle) && exact.is_none() {
                let index = usize::from(!found.choices.is_empty());
                found.choices.insert(
                    index,
                    repository(
                        owner,
                        needle,
                        Some("Clone the typed address; the repository list is incomplete".into()),
                    ),
                );
            }
        }
        Err(problem) => {
            found.problem = Some(problem);
            if name(needle) {
                found.choices.push(repository(owner, needle, None));
            }
        }
    }
    found.truncated |= found.choices.len() > MAX_REPOSITORY_CHOICES;
    found.choices.truncate(MAX_REPOSITORY_CHOICES);
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use adroit_extension::repositories::RepositoryChoice;

    #[test]
    fn a_complete_address_outside_a_limited_listing_stays_reachable_beside_fuzzy_matches() {
        let listing = || {
            (0..1000)
                .map(|index| RemoteRepository {
                    name: format!("api-server-{index}"),
                    description: None,
                })
                .collect()
        };
        let found = repositories("Team", "api", Ok(listing()));
        assert!(found.truncated);
        assert!(found.choices.iter().take(100).any(|choice| matches!(choice, RepositoryChoice::Clone { repository, .. } if repository.target == "github.com/Team/api")));
        let mut exact: Vec<_> = listing();
        exact[999].name = "api".into();
        let found = repositories("Team", "api", Ok(exact));
        assert_eq!(found.choices.iter().filter(|choice| matches!(choice, RepositoryChoice::Clone { repository, .. } if repository.target == "github.com/Team/api")).count(), 1);
    }

    #[tokio::test]
    async fn simultaneous_searches_share_one_read_but_another_owner_can_finish() {
        let cache = std::sync::Arc::new(Cache::<Vec<String>>::default());
        let (release, wait) = tokio::sync::oneshot::channel();
        let (entered, started) = tokio::sync::oneshot::channel();
        let one = cache.clone();
        let first = tokio::spawn(async move {
            one.get("slow", async {
                entered.send(()).unwrap();
                wait.await.unwrap();
                Ok(vec!["first".into()])
            })
            .await
        });
        started.await.unwrap();
        let other = tokio::time::timeout(
            std::time::Duration::from_secs(1),
            cache.get("other", async { Ok(vec!["other".into()]) }),
        )
        .await
        .unwrap()
        .unwrap();
        assert_eq!(other, ["other"]);
        let two = cache.clone();
        let second = tokio::spawn(async move {
            two.get("slow", async { panic!("the active read must be shared") })
                .await
        });
        release.send(()).unwrap();
        assert_eq!(first.await.unwrap().unwrap(), ["first"]);
        assert_eq!(second.await.unwrap().unwrap(), ["first"]);
    }

    #[test]
    fn only_the_github_prefix_takes_over_the_query() {
        assert_eq!(parse(""), Some(Typed::Hint));
        assert_eq!(parse("gith"), Some(Typed::Hint));
        assert_eq!(parse("github:"), Some(Typed::Owners(String::new())));
        assert_eq!(
            parse(" GitHub:Team/ "),
            Some(Typed::Repositories {
                owner: "Team".into(),
                needle: "".into()
            })
        );
        assert_eq!(
            parse("github:Team/api srv"),
            Some(Typed::Repositories {
                owner: "Team".into(),
                needle: "api srv".into()
            })
        );
        assert_eq!(parse("github.com/team/api"), None);
        assert_eq!(parse("@waiting"), None);
        assert_eq!(parse("github:team/api/extra"), Some(Typed::Invalid));
    }

    #[test]
    fn owners_narrow_to_a_query_and_keep_their_machine_login_spelling() {
        let choices = owners("tm", &["Alice".into(), "Team".into(), "team".into()]);
        assert!(choices.handled);
        assert_eq!(
            choices.choices,
            [RepositoryChoice::Query {
                title: "Team".into(),
                query: "github:Team/".into()
            }]
        );
    }

    #[test]
    fn an_unavailable_login_still_allows_a_complete_repository_address() {
        let error = Err("gh is not logged in".to_string());
        let found = repositories("Team", "api", error.clone());
        assert!(found.handled);
        assert_eq!(
            found.choices,
            [RepositoryChoice::Clone {
                repository: adroit_protocol::file::CloneOffer {
                    target: "github.com/Team/api".into(),
                    path: "github.com/Team/api".into()
                },
                description: None,
            }]
        );
        assert_eq!(found.problem.as_deref(), Some("gh is not logged in"));
        for needle in ["", "api extra", ".", "..", "-option"] {
            assert!(
                repositories("Team", needle, error.clone())
                    .choices
                    .is_empty()
            );
        }
    }

    #[test]
    fn repository_names_match_fuzzy_words_and_keep_their_descriptions() {
        let choices = repositories(
            "Team",
            "ap srv",
            Ok(vec![
                RemoteRepository {
                    name: "api-server".into(),
                    description: Some("The API".into()),
                },
                RemoteRepository {
                    name: "billing".into(),
                    description: None,
                },
            ]),
        );
        assert_eq!(
            choices.choices,
            [RepositoryChoice::Clone {
                repository: adroit_protocol::file::CloneOffer {
                    target: "github.com/Team/api-server".into(),
                    path: "github.com/Team/api-server".into()
                },
                description: Some("The API".into()),
            }]
        );
    }
}
