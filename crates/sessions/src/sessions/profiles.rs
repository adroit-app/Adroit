//! Account operations use a frozen, checked profile just as a new launch does.
use super::*;

impl Sessions {
    fn account_command(
        &self,
        profile: &str,
        revision: &str,
        mode: &str,
    ) -> Result<Vec<String>, String> {
        let configured = self.configured()?;
        let found = configured
            .agents
            .get(profile)
            .ok_or("the profile is not configured")?;
        crate::profiles::check(profile, found, Some(revision))
            .map_err(|_| "the profile changed; reload profiles before checking or signing in")?;
        if !matches!(found, Agent::Adapter(_)) {
            return Err("native account operations are unavailable for this profile".into());
        }
        if self.host.is_empty() {
            return Err("no program to inspect profiles with".into());
        }
        let mut command = self.host.clone();
        command.push(mode.into());
        command.extend(found.host_args());
        Ok(command)
    }

    pub fn account_login_command(
        &self,
        profile: &str,
        revision: &str,
    ) -> Result<Vec<String>, String> {
        self.account_command(profile, revision, "--account-login")
    }

    pub async fn account_status(
        &self,
        profile: &str,
        revision: &str,
    ) -> Result<serde_json::Value, String> {
        let command = self.account_command(profile, revision, "--account-status")?;
        let mut probe = Command::new(&command[0]);
        probe
            .args(&command[1..])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        #[cfg(unix)]
        probe.process_group(0);
        let child = probe
            .spawn()
            .map_err(|_| "the native account status could not be read")?;
        let _group = ProbeGroup(child.id());
        let output = tokio::time::timeout(LIST, child.wait_with_output())
            .await
            .map_err(|_| "the native account status did not arrive in time")?
            .map_err(|_| "the native account status could not be read")?;
        if !output.status.success() {
            return Err("the native account status could not be read".into());
        }
        serde_json::from_slice(&output.stdout)
            .map_err(|_| "the native account status could not be read".into())
    }
}
