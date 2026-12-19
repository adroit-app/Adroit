//! Resolve configured launch identities without borrowing the caller's account.

use adroit_chat::Agent;
use std::collections::BTreeMap;

pub trait Store: Send + Sync {
    fn read(&self) -> Result<adroit_protocol::profiles::Catalog, String>;
    fn edit(
        &self,
        revision: &str,
        change: adroit_protocol::profiles::Edit,
    ) -> Result<adroit_protocol::profiles::Catalog, String>;
}

pub(crate) async fn answer(
    asked: adroit_protocol::profiles::ProfilesRequest,
    store: Option<&dyn Store>,
    sessions: &adroit_sessions::sessions::Sessions,
    terminals: &crate::terminals::Terminals,
) -> adroit_protocol::profiles::ProfilesReply {
    use adroit_protocol::profiles::{ProfilesReply, ProfilesRequest};
    let result = async {
        let store = store.ok_or("this machine keeps no editable profiles")?;
        Ok::<_, String>(match asked {
            ProfilesRequest::List => ProfilesReply::Listed {
                catalog: store.read()?,
            },
            ProfilesRequest::Edit { revision, change } => ProfilesReply::Listed {
                catalog: store.edit(&revision, change)?,
            },
            ProfilesRequest::Status { profile, revision } => {
                let status = sessions.account_status(&profile, &revision).await?;
                let status = serde_json::to_value(status).map_err(|e| e.to_string())?;
                ProfilesReply::Status { profile, status }
            }
            ProfilesRequest::Login {
                profile,
                revision,
                cols,
                rows,
            } => {
                let command = sessions.account_login_command(&profile, &revision)?;
                let home = std::env::home_dir()
                    .ok_or("this machine names no home folder for signing in")?;
                let cwd = home.to_str().ok_or("the sign-in folder cannot be named")?;
                let name = format!("Sign in to {profile}");
                let terminal = terminals.start(cwd, command, cols, rows, &name).await?;
                ProfilesReply::Login { terminal }
            }
        })
    }
    .await;
    result.unwrap_or_else(|reason| ProfilesReply::Refused { reason })
}

/// The machine's agents as its extensions are told them: those `source`
/// reads now, or `fixed` for a server given no source.
pub(crate) struct Told {
    pub(crate) source: Option<std::sync::Arc<dyn adroit_sessions::profiles::Source>>,
    pub(crate) fixed: BTreeMap<String, Agent>,
}

impl adroit_extension_host::Agents for Told {
    fn agents(&self) -> Result<Vec<serde_json::Value>, String> {
        let read;
        let agents = match &self.source {
            Some(source) => {
                read = source.read()?.agents;
                &read
            }
            None => &self.fixed,
        };
        agents
            .values()
            .map(|agent| serde_json::to_value(agent).map_err(|e| e.to_string()))
            .collect()
    }
}

fn matches(id: &str, profile: &Agent, agent: &str) -> bool {
    id == agent
        || (!matches!(profile.kind, adroit_chat::Kind::Acp { .. }) && profile.kind.name() == agent)
}

pub(crate) fn select<'a>(
    profiles: &'a BTreeMap<String, Agent>,
    default: Option<&str>,
    profile: Option<&str>,
    agent: Option<&str>,
) -> Result<&'a str, String> {
    if let Some(id) = profile {
        let (id, found) = profiles
            .get_key_value(id)
            .ok_or("the requested profile is not configured")?;
        if agent.is_some_and(|agent| !matches(id, found, agent)) {
            return Err("the requested profile does not run that agent".into());
        }
        return Ok(id);
    }
    let default = match default {
        Some(id) => Some(
            profiles
                .get_key_value(id)
                .ok_or("the default profile is not configured")?,
        ),
        None => profiles
            .get_key_value("claude")
            .or_else(|| profiles.first_key_value()),
    };
    if let Some(agent) = agent {
        if let Some((id, _)) = profiles.get_key_value(agent) {
            return Ok(id);
        }
        if let Some((id, found)) = default
            && matches(id, found, agent)
        {
            return Ok(id);
        }
        return profiles
            .iter()
            .find(|(id, found)| matches(id, found, agent))
            .map(|(id, _)| id.as_str())
            .ok_or_else(|| "no configured profile runs the requested agent".into());
    }
    default
        .map(|(id, _)| id.as_str())
        .ok_or_else(|| "no agent profiles are configured".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn of_kind(id: &str, kind: &str) -> Agent {
        Agent {
            id: id.into(),
            ..Agent::by_itself(kind).unwrap()
        }
    }

    struct Reads(Result<BTreeMap<String, Agent>, String>);

    impl adroit_sessions::profiles::Source for Reads {
        fn read(&self) -> Result<adroit_sessions::profiles::Catalog, String> {
            Ok(adroit_sessions::profiles::Catalog {
                agents: self.0.clone()?,
                default_profile: None,
            })
        }
    }

    #[test]
    fn extensions_are_told_the_profiles_as_the_settings_read_now_or_the_fixed_ones_without_settings()
     {
        use adroit_extension_host::Agents;
        let work =
            serde_json::json!({"id": "work", "kind": "claude", "configDir": "/accounts/work"});
        let read = BTreeMap::from([("work".into(), serde_json::from_value(work.clone()).unwrap())]);
        let fixed = BTreeMap::from([("codex".into(), Agent::by_itself("codex").unwrap())]);
        let told = |source: Option<Reads>| Told {
            source: source.map(|source| std::sync::Arc::new(source) as _),
            fixed: fixed.clone(),
        };

        assert_eq!(told(Some(Reads(Ok(read)))).agents(), Ok(vec![work]));
        assert_eq!(
            told(None).agents(),
            Ok(vec![serde_json::json!({"id": "codex", "kind": "codex"})])
        );
        assert!(
            told(Some(Reads(Err("unreadable".into()))))
                .agents()
                .is_err()
        );
    }

    #[test]
    fn an_explicit_configured_agent_id_cannot_be_redirected_to_another_account() {
        let profiles = BTreeMap::from([
            (
                "claude".into(),
                serde_json::from_value(serde_json::json!({
                    "id": "claude", "kind": "acp", "command": ["private-account"]
                }))
                .unwrap(),
            ),
            ("work".into(), of_kind("x", "claude")),
        ]);
        assert_eq!(
            select(&profiles, Some("work"), None, Some("claude")).unwrap(),
            "claude"
        );
    }
    #[test]
    fn explicit_profiles_and_provider_defaults_never_choose_a_callers_identity() {
        let mut profiles = BTreeMap::from([
            ("claude".into(), of_kind("x", "claude")),
            ("private".into(), of_kind("x", "claude")),
            ("work".into(), of_kind("x", "claude")),
            ("codex-work".into(), of_kind("x", "codex")),
        ]);
        assert_eq!(select(&profiles, Some("work"), None, None).unwrap(), "work");
        assert_eq!(
            select(&profiles, Some("work"), None, Some("claude")).unwrap(),
            "claude"
        );
        profiles.remove("claude");
        assert_eq!(
            select(&profiles, Some("work"), None, Some("claude")).unwrap(),
            "work"
        );
        assert_eq!(
            select(&profiles, Some("work"), None, Some("codex")).unwrap(),
            "codex-work"
        );
        assert_eq!(
            select(&profiles, Some("work"), Some("private"), Some("claude")).unwrap(),
            "private"
        );
        assert!(select(&profiles, Some("work"), Some("private"), Some("codex")).is_err());
        assert!(select(&profiles, Some("work"), Some("missing"), None).is_err());
        assert!(select(&profiles, Some("missing"), None, None).is_err());
        assert!(select(&BTreeMap::new(), None, None, None).is_err());
    }
}
