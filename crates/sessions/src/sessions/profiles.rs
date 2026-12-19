//! Account operations use a frozen, checked profile just as a new launch does.
use super::*;

/// The variable naming the state folder to a sign-in started from a terminal.
pub const SIGN_IN_STATE: &str = "ADROIT_STATE";

impl Sessions {
    fn account_agent(&self, profile: &str, revision: &str) -> Result<Agent, String> {
        let configured = self.configured()?;
        let found = configured
            .agents
            .get(profile)
            .ok_or("the profile is not configured")?;
        crate::profiles::check(profile, found, Some(revision))
            .map_err(|_| "the profile changed; reload profiles before checking or signing in")?;
        Ok(found.clone())
    }

    /// The command that signs the profile's agent in from a terminal, as
    /// adroit-chat starts it: this program again, naming the agent by its
    /// id alone and the machine's state folder, where it finds the settings
    /// the server runs with, so nothing it is set up with is on the command
    /// line.
    pub fn account_login_command(
        &self,
        profile: &str,
        revision: &str,
    ) -> Result<Vec<String>, String> {
        let agent = self.account_agent(profile, revision)?;
        let line = adroit_chat::AgentSpec::new(agent)
            .terminal_sign_in()
            .map_err(|_| "the sign-in command could not be named")?
            .ok_or("native sign-in is unavailable for this profile")?;
        let state = self.dir.parent().ok_or("no state folder to sign in from")?;
        Ok(vec![
            "/usr/bin/env".into(),
            format!("{SIGN_IN_STATE}={}", state.display()),
            "/bin/sh".into(),
            "-c".into(),
            line,
        ])
    }

    /// Whether the profile's account is signed in, as adroit-chat reads it
    /// from the agent's own program, without opening a conversation.
    pub async fn account_status(
        &self,
        profile: &str,
        revision: &str,
    ) -> Result<adroit_chat::SignIn, String> {
        let mut agent = self.account_agent(profile, revision)?;
        // Asked from the server's own process, which has none of them.
        if let Some(around) = &self.surroundings {
            for (name, value) in around.variables()? {
                agent.env.entry(name).or_insert(value);
            }
        }
        tokio::time::timeout(LIST, adroit_chat::AgentSpec::new(agent).sign_in())
            .await
            .map_err(|_| "the native account status did not arrive in time")?
            .ok_or_else(|| "this profile has no native account status".into())
    }
}
