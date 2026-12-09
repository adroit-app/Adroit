//! The picker asks providers for remote choices; the core validates clones.

use crate::cloning::{Clones, Offers};
use crate::places::Source;
use adroit_extension_host::Host;
use adroit_protocol::file::{
    FileReply, MAX_REPOSITORY_CHOICES, RepositoryChoice, RepositoryChoices,
};
use std::sync::Arc;

pub(crate) async fn answer(
    host: &Host,
    clones: &Clones,
    source: Option<Arc<dyn Source>>,
    query: &str,
) -> FileReply {
    match choices(host, clones, source, query).await {
        Ok(found) => FileReply::RepositoryChoices { found },
        Err(reason) => FileReply::Refused { reason },
    }
}

async fn choices(
    host: &Host,
    clones: &Clones,
    source: Option<Arc<dyn Source>>,
    query: &str,
) -> Result<RepositoryChoices, String> {
    if query.len() > 2048 || query.contains('\0') {
        return Err("the repository query is too long or contains NUL".into());
    }
    if !crate::cloning::available(source).await? {
        return Ok(Default::default());
    }
    let mut found = host.repository_choices(query).await;
    let needs_paths = found
        .choices
        .iter()
        .any(|choice| matches!(choice, RepositoryChoice::Clone { .. }))
        || (!found.handled && adroit_vcs::CloneTarget::parse(query).is_some());
    let kept = if needs_paths {
        adroit_vcs::ghq::list().await
    } else {
        vec![]
    };
    let offers = clones.offers(kept)?;
    if !found.handled
        && let Some(repository) = offers.get(query)
    {
        found.choices.insert(
            0,
            RepositoryChoice::Clone {
                repository,
                description: None,
            },
        );
    }
    Ok(normalize(found, &offers))
}

fn normalize(mut found: RepositoryChoices, offers: &Offers) -> RepositoryChoices {
    found.truncated |= found.choices.len() > MAX_REPOSITORY_CHOICES;
    let mut seen = std::collections::HashSet::new();
    found.choices = found
        .choices
        .into_iter()
        .take(MAX_REPOSITORY_CHOICES)
        .filter_map(|choice| match choice {
            RepositoryChoice::Query { title, query } => {
                if title.trim().is_empty()
                    || query.len() > 2048
                    || query.chars().any(char::is_control)
                    || !seen.insert(format!("query:{query}"))
                {
                    return None;
                }
                Some(RepositoryChoice::Query {
                    title: title.chars().take(256).collect(),
                    query,
                })
            }
            RepositoryChoice::Clone {
                repository,
                description,
            } => {
                if repository.target.len() > 2048 {
                    return None;
                }
                let repository = offers.get(&repository.target)?;
                if !seen.insert(format!("clone:{}", repository.path.to_ascii_lowercase())) {
                    return None;
                }
                Some(RepositoryChoice::Clone {
                    repository,
                    description: description.map(|text| text.chars().take(512).collect()),
                })
            }
        })
        .collect();
    found.problem = found
        .problem
        .map(|problem| problem.chars().take(2048).collect());
    found
}

#[cfg(test)]
mod tests {
    use super::*;
    use adroit_protocol::file::{CloneOffer, RepositoryChoice, RepositoryChoices};

    #[test]
    fn choices_keep_the_first_transport_validate_addresses_and_leave_kept_repositories_out() {
        let dir = tempfile::tempdir().unwrap();
        let offers = crate::cloning::Clones::new(dir.path().join("clones"))
            .offers(vec!["/ghq/github.com/o/kept".into()])
            .unwrap();
        let found = normalize(
            RepositoryChoices {
                handled: true,
                choices: vec![
                    RepositoryChoice::Clone {
                        repository: CloneOffer {
                            target: "ssh://git@github.com/o/new.git".into(),
                            path: "a misleading name".into(),
                        },
                        description: None,
                    },
                    RepositoryChoice::Clone {
                        repository: CloneOffer {
                            target: "https://github.com/o/new".into(),
                            path: "github.com/o/new".into(),
                        },
                        description: None,
                    },
                    RepositoryChoice::Clone {
                        repository: CloneOffer {
                            target: "github.com/o/kept".into(),
                            path: "github.com/o/kept".into(),
                        },
                        description: None,
                    },
                    RepositoryChoice::Clone {
                        repository: CloneOffer {
                            target: "-option".into(),
                            path: "-option".into(),
                        },
                        description: None,
                    },
                ],
                ..Default::default()
            },
            &offers,
        );
        assert!(found.handled);
        assert_eq!(
            found.choices,
            [RepositoryChoice::Clone {
                repository: CloneOffer {
                    target: "ssh://git@github.com/o/new.git".into(),
                    path: "github.com/o/new".into()
                },
                description: None
            }]
        );
    }

    #[test]
    fn remote_choice_counts_are_bounded() {
        let dir = tempfile::tempdir().unwrap();
        let offers = crate::cloning::Clones::new(dir.path().join("clones"))
            .offers(vec![])
            .unwrap();
        let choices = (0..201)
            .map(|index| RepositoryChoice::Query {
                title: format!("owner-{index}"),
                query: format!("service:owner-{index}/"),
            })
            .collect();
        let found = normalize(
            RepositoryChoices {
                handled: true,
                choices,
                ..Default::default()
            },
            &offers,
        );
        assert!(found.handled);
        assert!(found.truncated);
        assert_eq!(found.choices.len(), 200);
    }
}
