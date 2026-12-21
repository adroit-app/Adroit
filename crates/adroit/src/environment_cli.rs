//! The machine's environments from the command line: the list of them, and
//! the one a `session` or `terminal` command works in.

use std::path::Path;
use std::sync::OnceLock;

use adroit_link::{Connection, Error, Stream};
use adroit_protocol::environments::{DEFAULT, EnvironmentsReply, EnvironmentsRequest, stream_in};

static WORKS_IN: OnceLock<String> = OnceLock::new();

/// Makes every later stream of this command open in the environment `id`.
pub(crate) fn work_in(id: &str) {
    let _ = WORKS_IN.set(id.into());
}

fn id() -> &'static str {
    WORKS_IN.get().map_or(DEFAULT, String::as_str)
}

/// Whether this command works in an environment other than the default one.
pub(crate) fn is_named() -> bool {
    id() != DEFAULT
}

/// Opens the stream `name` in the environment this command works in.
pub(crate) fn open(connection: &Connection, name: &str) -> Result<Stream, Error> {
    connection.open(stream_in(id(), name))
}

/// Asks `request` of the machine, and prints the environments when they were
/// what was asked for.
pub(crate) async fn run(
    state: &Path,
    request: EnvironmentsRequest,
    json: bool,
) -> Result<(), String> {
    let connection = crate::operator::link(state).await?;
    let listing = request == EnvironmentsRequest::List;
    let mut stream = connection.open("environments").map_err(|e| e.to_string())?;
    let request = serde_json::to_vec(&request).map_err(|e| e.to_string())?;
    stream.send(request).await.map_err(|e| e.to_string())?;
    let reply = stream
        .recv()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("the server ended the stream with no answer")?;
    let environments = match serde_json::from_slice(&reply).map_err(|e| e.to_string())? {
        EnvironmentsReply::Environments { environments } => environments,
        EnvironmentsReply::Refused { reason } => return Err(reason),
        EnvironmentsReply::Moved { .. } => return Err("the server answered with a move".into()),
    };
    if !listing {
        return Ok(());
    }
    if json {
        println!(
            "{}",
            serde_json::to_string(&environments).map_err(|e| e.to_string())?
        );
        return Ok(());
    }
    for one in environments {
        match one.problem {
            Some(problem) => println!("{}\t{}\tunavailable: {problem}", one.id, one.name),
            None => println!("{}\t{}", one.id, one.name),
        }
    }
    Ok(())
}
