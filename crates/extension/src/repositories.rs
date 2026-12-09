//! Remote repository choices, provided by machine extensions.

use serde::{Deserialize, Serialize};

pub use adroit_protocol::file::{RepositoryChoice, RepositoryChoices};

pub const KIND: &str = "repository-search";
pub const QUERY_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(15);

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "call", rename_all = "snake_case")]
pub enum Request {
    Search { query: String },
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn the_query_is_sent_unchanged_for_the_provider_to_interpret() {
        let wire = json!({"call":"search", "query":"service:owner/"});
        let request: Request = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(request).unwrap(), wire);
    }
}
