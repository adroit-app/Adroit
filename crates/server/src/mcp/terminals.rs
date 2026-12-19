//! MCP terminal operations are headless; they never report a user's window input.
use super::Machine;
use adroit_mcp::TerminalTools;
use adroit_protocol::terminals::Terminal;
use serde_json::{Value, json};
use std::time::Duration;

fn id(value: &str) -> Result<u128, String> {
    adroit_term::id_of(value).ok_or_else(|| "a full terminal id is needed".into())
}

impl TerminalTools for Machine {
    async fn terminals(&self) -> Result<Vec<Terminal>, String> {
        self.shared.terminals.list().await
    }

    async fn start_terminal(
        &self,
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
            .start_from(cwd, command, cols, rows, session)
            .await
    }

    async fn terminal_input(
        &self,
        terminal: &str,
        text: &str,
        keys: &[String],
        wait_ms: Option<u64>,
    ) -> Result<Value, String> {
        let result = self.shared.terminals.host().input(id(terminal)?,text,keys,wait_ms.map(Duration::from_millis)).await.map_err(|error|match error {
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
        let capture = self
            .shared
            .terminals
            .host()
            .capture(id(terminal)?, last, history)
            .await
            .map_err(|error| error.to_string())?;
        Ok(
            json!({"id":terminal,"history":history,"rows":capture.rows.into_iter().map(|row|json!({"row":row.row,"text":row.text,"continued":row.soft_wrap_continued})).collect::<Vec<_>>()}),
        )
    }

    async fn stop_terminal(&self, terminal: &str) -> Result<(), String> {
        id(terminal)?;
        self.shared.terminals.stop(terminal).await
    }
}
