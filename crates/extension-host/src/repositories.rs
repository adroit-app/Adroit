//! Repository queries interpreted by the machine's enabled providers.

use adroit_extension::repositories::{KIND, QUERY_TIMEOUT, RepositoryChoices, Request};

use crate::Host;

impl Host {
    pub async fn repository_choices(&self, query: &str) -> RepositoryChoices {
        let mut found = RepositoryChoices::default();
        let asked = serde_json::to_value(Request::Search {
            query: query.into(),
        })
        .expect("a repository query is JSON");
        let deadline = tokio::time::Instant::now() + QUERY_TIMEOUT;
        for provider in self.providers(KIND) {
            let response =
                tokio::time::timeout_at(deadline, self.provide(&provider, KIND, asked.clone()))
                    .await;
            let answer = match response {
                Ok(Ok(value)) => serde_json::from_value::<RepositoryChoices>(value)
                    .map_err(|error| error.to_string()),
                Ok(Err(error)) => Err(error.to_string()),
                Err(_) => {
                    if found.problem.is_none() {
                        found.problem = Some(format!(
                            "{provider} did not answer the repository query in time"
                        ));
                    }
                    break;
                }
            };
            match answer {
                Ok(answer) if answer.handled => return answer,
                Ok(answer) => {
                    found.choices.extend(answer.choices);
                    found.truncated |= answer.truncated;
                    if found.problem.is_none() {
                        found.problem = answer.problem;
                    }
                }
                Err(problem) => {
                    if found.problem.is_none() {
                        found.problem = Some(problem);
                    }
                }
            }
        }
        found
    }
}
