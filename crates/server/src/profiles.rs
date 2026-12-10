//! Resolve configured launch identities without borrowing the caller's account.

use adroit_sessions::sessions::Agent;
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
                let terminal = terminals.start(cwd, command, cols, rows).await?;
                ProfilesReply::Login { terminal }
            }
        })
    }
    .await;
    result.unwrap_or_else(|reason| ProfilesReply::Refused { reason })
}

fn matches(id: &str, profile: &Agent, agent: &str) -> bool {
    id == agent || matches!(profile, Agent::Adapter(config) if config.adapter.name() == agent)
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
    use adroit_sessions::sessions::{Adapter, AdapterAgent};
    #[test]
    fn an_explicit_configured_agent_id_cannot_be_redirected_to_another_account() {
        let profiles = BTreeMap::from([
            (
                "claude".into(),
                Agent::Command {
                    command: vec!["private-account".into()],
                    acp_sdk: "test".into(),
                },
            ),
            (
                "work".into(),
                Agent::Adapter(AdapterAgent::new(Adapter::Claude)),
            ),
        ]);
        assert_eq!(
            select(&profiles, Some("work"), None, Some("claude")).unwrap(),
            "claude"
        );
    }
    #[test]
    fn explicit_profiles_and_provider_defaults_never_choose_a_callers_identity() {
        let mut profiles = BTreeMap::from([
            (
                "claude".into(),
                Agent::Adapter(AdapterAgent::new(Adapter::Claude)),
            ),
            (
                "private".into(),
                Agent::Adapter(AdapterAgent::new(Adapter::Claude)),
            ),
            (
                "work".into(),
                Agent::Adapter(AdapterAgent::new(Adapter::Claude)),
            ),
            (
                "codex-work".into(),
                Agent::Adapter(AdapterAgent::new(Adapter::Codex)),
            ),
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
