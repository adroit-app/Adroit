//! The session's MCP stdio proxy, authenticated by its private Link key.

use adroit_link::{byte_stream, connect, local};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::net::UnixStream;

pub const SECRET_VARIABLE: &str = "ADROIT_SESSION_SECRET";
pub const SOCKET_FILE: &str = "agent.sock";

pub async fn serve(state: PathBuf) -> Result<(), String> {
    let secret = std::env::var(SECRET_VARIABLE)
        .map_err(|_| "the session's private credential is missing".to_string())?;
    let identity = adroit_sessions::sessions::mcp_identity(&secret)
        .ok_or("the session's private credential does not read")?;
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut stdout = tokio::io::stdout();
    while let Some(request) = lines.next_line().await.map_err(|e| e.to_string())? {
        if request.trim().is_empty() {
            continue;
        }
        let local = serde_json::from_str::<Value>(&request)
            .ok()
            .as_ref()
            .and_then(adroit_mcp::discovery);
        let answer = match local.map(|answer| format!("{answer}\n").into_bytes()) {
            Some(answer) => Ok(answer),
            None => forward(&state, &identity, &request).await,
        };
        let answer = match answer {
            Ok(answer) => answer,
            Err(reason) => {
                let parsed: Value = serde_json::from_str(&request).unwrap_or(Value::Null);
                let Some(id) = parsed.get("id") else { continue };
                format!(
                    "{}\n",
                    json!({"jsonrpc": "2.0", "id": id,
                    "error": {"code": -32000, "message": reason}})
                )
                .into_bytes()
            }
        };
        stdout.write_all(&answer).await.map_err(|e| e.to_string())?;
        stdout.flush().await.map_err(|e| e.to_string())?;
    }
    Ok(())
}

/// A fresh connection per request lets the MCP process outlive a server
/// restart without replaying an operation whose outcome is unknown.
async fn forward(
    state: &Path,
    identity: &adroit_link::Identity,
    request: &str,
) -> Result<Vec<u8>, String> {
    let socket = UnixStream::connect(state.join(SOCKET_FILE))
        .await
        .map_err(|e| e.to_string())?;
    let (read, write) = byte_stream(socket);
    let connection = connect(
        read,
        write,
        identity,
        local::server_in(state).map_err(|e| e.to_string())?,
    )
    .await
    .map_err(|e| e.to_string())?;
    let mut stream = connection.open("mcp").map_err(|e| e.to_string())?;
    stream.send(request).await.map_err(|e| e.to_string())?;
    stream.finish();
    let mut answer = Vec::new();
    while let Some(piece) = stream.recv().await.map_err(|e| e.to_string())? {
        answer.extend(piece);
    }
    Ok(answer)
}

pub fn server_for(program: &Path, state: &Path, secret: &str) -> Value {
    json!({
        "type": "stdio", "name": "adroit", "command": program,
        "args": ["mcp", "--state", state],
        "env": [{"name": SECRET_VARIABLE, "value": secret}],
    })
}
