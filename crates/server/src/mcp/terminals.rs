//! MCP terminal operations are headless; they never report a user's window input.
use super::Machine;
use crate::watches::Watch;
use adroit_mcp::TerminalTools;
use adroit_protocol::terminals::Terminal;
use serde_json::{Value, json};
use std::time::Duration;

/// Whether `value` names one whole, as a part of one names none here.
fn whole(value: &str) -> Result<(), String> {
    adroit_term::id_of(value)
        .map(drop)
        .ok_or_else(|| "a full terminal id is needed".into())
}

impl TerminalTools for Machine {
    async fn terminals(&self) -> Result<Vec<Terminal>, String> {
        self.shared.terminals.list().await
    }

    async fn start_terminal(
        &self,
        name: &str,
        cwd: Option<&str>,
        command: Vec<String>,
        cols: u16,
        rows: u16,
    ) -> Result<Terminal, String> {
        let own = self.shared.sessions.party(&self.own);
        let cwd = match cwd {
            Some(cwd) => cwd,
            None => &own.as_ref().map_err(Clone::clone)?.cwd,
        };
        let session = own.as_ref().ok().map(|own| own.code.as_str());
        self.shared
            .terminals
            .start_from(cwd, command, cols, rows, session, Some(name))
            .await
    }

    async fn terminal_input(
        &self,
        terminal: &str,
        text: &str,
        keys: &[String],
        wait_ms: Option<u64>,
    ) -> Result<Value, String> {
        whole(terminal)?;
        let (host, id) = self.shared.terminals.kept(terminal, false).await?;
        let result = host.input(id,text,keys,wait_ms.map(Duration::from_millis)).await.map_err(|error|match error {
            adroit_term::Error::NotInput(_) => error.to_string(),
            _ => format!("terminal input could not be confirmed; it may have been written and must not be repeated automatically: {error}"),
        })?;
        Ok(match result {
            None => json!({"id":terminal,"status":"sent"}),
            Some(adroit_term::WaitEnd::Completed { exit_code, .. }) => {
                json!({"id":terminal,"status":"completed","exit_code":exit_code})
            }
            Some(adroit_term::WaitEnd::NotTaken) => json!({"id":terminal,"status":"not_taken"}),
            Some(adroit_term::WaitEnd::TimedOut) => json!({"id":terminal,"status":"timed_out"}),
            Some(adroit_term::WaitEnd::SessionEnded) => {
                json!({"id":terminal,"status":"session_ended"})
            }
        })
    }

    async fn terminal_screen(
        &self,
        terminal: &str,
        last: u32,
        history: bool,
    ) -> Result<Value, String> {
        whole(terminal)?;
        let (host, id) = self.shared.terminals.kept(terminal, false).await?;
        let capture = host
            .capture(id, last, history)
            .await
            .map_err(|error| error.to_string())?;
        Ok(
            json!({"id":terminal,"history":history,"rows":capture.rows.into_iter().map(|row|json!({"row":row.row,"text":row.text,"continued":row.soft_wrap_continued})).collect::<Vec<_>>()}),
        )
    }

    async fn stop_terminal(&self, terminal: &str) -> Result<(), String> {
        whole(terminal)?;
        // What it ends itself is no news to it, and would wake it after it
        // went to sleep.
        let own = self.shared.sessions.conversation_code(&self.own).ok();
        let watch = own
            .as_deref()
            .and_then(|own| self.shared.watches.cancel(terminal, own));
        let stopped = self.shared.terminals.stop(terminal).await;
        if stopped.is_err()
            && let Some((own, watch)) = own.zip(watch)
        {
            self.shared.watches.set(terminal, &own, watch);
        }
        stopped
    }

    async fn watch_terminal(&self, terminal: &str, pattern: Option<&str>) -> Result<(), String> {
        whole(terminal)?;
        let pattern = pattern
            .map(regex::Regex::new)
            .transpose()
            .map_err(|error| format!("`pattern` is not a regular expression: {error}"))?;
        let own = self.shared.sessions.conversation_code(&self.own)?;
        let listed = self.shared.terminals.list().await?;
        let found = listed
            .into_iter()
            .find(|one| one.id == terminal)
            .ok_or_else(|| format!("no terminal {terminal} runs on this machine"))?;
        let watch = Watch::new(found.name, pattern);
        self.shared.watches.set(terminal, &own, watch);
        Ok(())
    }

    async fn unwatch_terminal(&self, terminal: &str) -> Result<(), String> {
        whole(terminal)?;
        let own = self.shared.sessions.conversation_code(&self.own)?;
        self.shared.watches.cancel(terminal, &own);
        Ok(())
    }
}
