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

    pub async fn account_status(
        &self,
        profile: &str,
        revision: &str,
    ) -> Result<serde_json::Value, String> {
        let agent = self.account_agent(profile, revision)?;
        let (program, args) = self
            .host
            .split_first()
            .ok_or("no program to inspect profiles with")?;
        let mut probe = Command::new(program);
        probe.args(args).arg("--account-status").kill_on_drop(true);
        let startup = startup_pipe(&mut probe, &agent, None)?;
        probe.stdout(Stdio::piped()).stderr(Stdio::null());
        #[cfg(unix)]
        probe.process_group(0);
        let unreadable = |_| "the native account status could not be read";
        let mut child = probe.spawn().map_err(unreadable)?;
        let _group = ProbeGroup(child.id());
        write_startup(&mut child, startup)
            .await
            .map_err(unreadable)?;
        let output = tokio::time::timeout(LIST, child.wait_with_output())
            .await
            .map_err(|_| "the native account status did not arrive in time")?
            .map_err(unreadable)?;
        if !output.status.success() {
            return Err("the native account status could not be read".into());
        }
        serde_json::from_slice(&output.stdout)
            .map_err(|_| "the native account status could not be read".into())
    }
}
