//! What this machine's user does from the command line through the server:
//! listing sessions and terminals, starting and stopping terminals, pairing
//! devices, listing them and forgetting them.

use std::io::BufRead;
use std::path::Path;
use std::time::{Duration, Instant};

use adroit_link::{Connection, Identity, PairingCode, byte_stream, connect, local};
use adroit_protocol::pairing::{PairingReply, PairingRequest};
use adroit_protocol::sessions::{Session, SessionsReply, SessionsRequest};
use adroit_protocol::terminals::{Terminal, TerminalsReply, TerminalsRequest};
use tokio::net::UnixStream;

/// Links to the server whose state folder is `state`, as a client of its own
/// user.
pub(crate) async fn link(state: &Path) -> Result<Connection, String> {
    if let Some(linked) = crate::machines::link_elsewhere(state).await {
        return linked;
    }
    let socket = state.join(local::SOCKET_FILE);
    let stream = UnixStream::connect(&socket)
        .await
        .map_err(|e| format!("no server listens on {}: {e}", socket.display()))?;
    let server = local::server_in(state).map_err(|e| e.to_string())?;
    let (read, write) = byte_stream(stream);
    // A key of its own each time: the server admits this user's clients with
    // no pairing and keeps none of their keys.
    connect(read, write, &Identity::generate(), server)
        .await
        .map_err(|e| e.to_string())
}

async fn ask(connection: &Connection, request: PairingRequest) -> Result<PairingReply, String> {
    let mut stream = connection.open("pairing").map_err(|e| e.to_string())?;
    let request = serde_json::to_vec(&request).map_err(|e| e.to_string())?;
    stream.send(request).await.map_err(|e| e.to_string())?;
    let reply = stream
        .recv()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("the server ended the stream with no answer")?;
    match serde_json::from_slice(&reply).map_err(|e| e.to_string())? {
        PairingReply::Refused { reason } => Err(reason),
        reply => Ok(reply),
    }
}

/// Opens pairing for `minutes` and asks the user for the code of each
/// request, until one pairs.
pub async fn pair(state: &Path, minutes: u64) -> Result<(), String> {
    let connection = link(state).await?;
    ask(
        &connection,
        PairingRequest::Open {
            seconds: minutes * 60,
        },
    )
    .await?;
    println!("Pairing is open for {minutes} minutes: ask to pair from the device.");
    // As long as the server keeps it open, which is no longer than it allows.
    let open = Duration::from_secs(minutes * 60).min(adroit_server::pairing::LONGEST);
    let result = approve_one(&connection, Instant::now() + open).await;
    let _ = ask(&connection, PairingRequest::Close).await;
    result
}

/// Asks for the code of each request until one pairs, or `closes` passes
/// with no request left to ask about.
async fn approve_one(connection: &Connection, closes: Instant) -> Result<(), String> {
    let mut asked = std::collections::BTreeSet::new();
    loop {
        let PairingReply::Waiting { requests } = ask(connection, PairingRequest::Waiting).await?
        else {
            return Err("the server answered something other than the waiting requests".into());
        };
        let Some(request) = requests.into_iter().find(|r| !asked.contains(&r.id)) else {
            if Instant::now() >= closes {
                return Err("pairing closed with no device paired".into());
            }
            tokio::time::sleep(Duration::from_millis(200)).await;
            continue;
        };
        asked.insert(request.id);
        println!(
            "{} ({}) asks to pair. Type the code it shows, or nothing to refuse:",
            request.name, request.client
        );
        let Some(code) = read_line().await? else {
            ask(connection, PairingRequest::Reject { id: request.id }).await?;
            return Err("no code was typed".into());
        };
        let code = code.trim();
        if code.is_empty() {
            ask(connection, PairingRequest::Reject { id: request.id }).await?;
            println!("Refused {}.", request.name);
            continue;
        }
        match ask(
            connection,
            PairingRequest::Approve {
                id: request.id,
                code: code.to_string(),
            },
        )
        .await
        {
            Ok(_) => {
                println!("Paired {}.", request.name);
                return Ok(());
            }
            Err(reason) => println!("Not paired: {reason}"),
        }
    }
}

/// Opens the page at `page` in this machine's browser with a code of its own
/// in its address, and pairs the browser that asks with it, for up to
/// `minutes`. A browser that paired before asks nothing and opens as it is.
pub async fn open(state: &Path, page: &str, minutes: u64) -> Result<(), String> {
    let connection = link(state).await?;
    let code = PairingCode::generate();
    ask(
        &connection,
        PairingRequest::Open {
            seconds: minutes * 60,
        },
    )
    .await?;
    let address = address(page, &code);
    let opener = state.join(OPENER_FILE);
    if let Err(e) = browse(&opener, &address) {
        println!("Open {address} in a browser on this machine ({e}).");
    }
    let open = Duration::from_secs(minutes * 60).min(adroit_server::pairing::LONGEST);
    let result = approve_first(&connection, &code, Instant::now() + open).await;
    let _ = ask(&connection, PairingRequest::Close).await;
    let _ = std::fs::remove_file(&opener);
    result
}

/// The page that sends the browser on to the address with the code, in the
/// state folder: a program's arguments are seen by every user of the machine.
const OPENER_FILE: &str = "open.html";

/// `page` with `code` as its fragment, which a browser keeps to itself.
fn address(page: &str, code: &PairingCode) -> String {
    let page = page.split_once('#').map_or(page, |(page, _)| page);
    let digits: String = code
        .to_string()
        .chars()
        .filter(char::is_ascii_digit)
        .collect();
    format!("{page}#pair={digits}")
}

/// Opens `address` in the browser through a page written to `opener`, readable
/// by this user alone.
fn browse(opener: &Path, address: &str) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;

    let page = format!(
        "<!DOCTYPE html><meta charset=\"utf-8\"><script>location.replace({})</script>\n",
        serde_json::to_string(address).map_err(std::io::Error::other)?
    );
    let _ = std::fs::remove_file(opener);
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(opener)?
        .write_all(page.as_bytes())?;
    let browser = if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    };
    let status = std::process::Command::new(browser).arg(opener).status()?;
    if status.success() {
        Ok(())
    } else {
        Err(std::io::Error::other(format!(
            "{browser} ended with {status}"
        )))
    }
}

/// Approves the first request with `code`, or none once `closes` passes. Only
/// the first: approving each that comes would let another guess the code
/// again and again.
async fn approve_first(
    connection: &Connection,
    code: &PairingCode,
    closes: Instant,
) -> Result<(), String> {
    let request = loop {
        let PairingReply::Waiting { requests } = ask(connection, PairingRequest::Waiting).await?
        else {
            return Err("the server answered something other than the waiting requests".into());
        };
        if let Some(request) = requests.into_iter().next() {
            break request;
        }
        if Instant::now() >= closes {
            println!("No browser asked to pair; one that paired before opens as it is.");
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(200)).await;
    };
    let approved = PairingRequest::Approve {
        id: request.id,
        code: code.to_string(),
    };
    ask(connection, approved)
        .await
        .map_err(|reason| format!("{} was not paired: {reason}", request.name))?;
    println!("Paired {}.", request.name);
    Ok(())
}

/// The next line the user types, or `None` once input ends.
async fn read_line() -> Result<Option<String>, String> {
    tokio::task::spawn_blocking(|| {
        let mut line = String::new();
        match std::io::stdin().lock().read_line(&mut line) {
            Ok(0) => Ok(None),
            Ok(_) => Ok(Some(line)),
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

pub async fn devices(state: &Path) -> Result<(), String> {
    let connection = link(state).await?;
    let PairingReply::Peers { peers } = ask(&connection, PairingRequest::Peers).await? else {
        return Err("the server answered something other than the devices".into());
    };
    for peer in peers {
        println!("{}  {}", peer.client, peer.name);
    }
    Ok(())
}

pub async fn forget(state: &Path, client: String) -> Result<(), String> {
    let connection = link(state).await?;
    ask(&connection, PairingRequest::Forget { client }).await?;
    Ok(())
}

pub async fn sessions(state: &Path) -> Result<(), String> {
    let connection = link(state).await?;
    let mut stream =
        crate::environment_cli::open(&connection, "sessions").map_err(|e| e.to_string())?;
    let request = serde_json::to_vec(&SessionsRequest::List).map_err(|e| e.to_string())?;
    stream.send(request).await.map_err(|e| e.to_string())?;
    let reply = stream
        .recv()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("the server ended the stream with no answer")?;
    match serde_json::from_slice(&reply).map_err(|e| e.to_string())? {
        SessionsReply::Sessions { sessions, .. } => {
            for session in &sessions {
                println!("{}", line(session));
            }
            Ok(())
        }
        SessionsReply::Refused { reason } => Err(reason),
        _ => Err("the server answered something other than the sessions".into()),
    }
}

pub async fn release(state: &Path, id: String) -> Result<(), String> {
    let connection = link(state).await?;
    let mut stream =
        crate::environment_cli::open(&connection, "sessions").map_err(|e| e.to_string())?;
    let request =
        serde_json::to_vec(&SessionsRequest::Release { id }).map_err(|e| e.to_string())?;
    stream.send(request).await.map_err(|e| e.to_string())?;
    let reply = stream
        .recv()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("the server ended the stream with no answer")?;
    match serde_json::from_slice(&reply).map_err(|e| e.to_string())? {
        SessionsReply::Released {
            agent,
            cwd,
            session,
        } => {
            let released = serde_json::json!({"agent": agent, "cwd": cwd, "session": session});
            println!("{released}");
            Ok(())
        }
        SessionsReply::Refused { reason } => Err(reason),
        _ => Err("the server answered something other than the release".into()),
    }
}

async fn ask_terminals(
    connection: &Connection,
    request: TerminalsRequest,
) -> Result<TerminalsReply, String> {
    let mut stream =
        crate::environment_cli::open(connection, "terminals").map_err(|e| e.to_string())?;
    let request = serde_json::to_vec(&request).map_err(|e| e.to_string())?;
    stream.send(request).await.map_err(|e| e.to_string())?;
    let reply = stream
        .recv()
        .await
        .map_err(|e| e.to_string())?
        .ok_or("the server ended the stream with no answer")?;
    match serde_json::from_slice(&reply).map_err(|e| e.to_string())? {
        TerminalsReply::Refused { reason } => Err(reason),
        reply => Ok(reply),
    }
}

pub async fn terminals(state: &Path) -> Result<(), String> {
    let connection = link(state).await?;
    let TerminalsReply::Terminals { terminals } =
        ask_terminals(&connection, TerminalsRequest::List).await?
    else {
        return Err("the server answered something other than the terminals".into());
    };
    for terminal in &terminals {
        println!("{}", terminal_line(terminal));
    }
    Ok(())
}

pub async fn start_terminal(state: &Path, request: TerminalsRequest) -> Result<(), String> {
    let connection = link(state).await?;
    let TerminalsReply::Started { terminal } = ask_terminals(&connection, request).await? else {
        return Err("the server answered something other than the terminal started".into());
    };
    println!("{}", terminal.id);
    Ok(())
}

pub async fn stop_terminal(state: &Path, id: String) -> Result<(), String> {
    let connection = link(state).await?;
    ask_terminals(&connection, TerminalsRequest::Stop { id }).await?;
    Ok(())
}

/// A terminal as `terminal list` shows it: its id, whether its program runs,
/// its size, where it works and what it was opened for, or else its title.
fn terminal_line(terminal: &Terminal) -> String {
    let state = if terminal.running {
        "running"
    } else {
        "exited"
    };
    let cwd = terminal.cwd.as_deref().unwrap_or("-");
    let line = format!(
        "{}  {state}  {}x{}  {cwd}",
        terminal.id, terminal.cols, terminal.rows
    );
    match terminal.name.as_ref().or(terminal.title.as_ref()) {
        Some(title) if !title.is_empty() => format!("{line}  {title}"),
        _ => line,
    }
}

/// A session as `sessions` shows it: its id, whether it runs and waits on
/// the user, its agent and where it works.
pub(crate) fn line(session: &Session) -> String {
    let state = state_name(session);
    let code = session
        .code
        .as_ref()
        .map(|code| format!(" [{code}]"))
        .unwrap_or_default();
    let title = session
        .title
        .as_ref()
        .map(|title| format!("  {title}"))
        .unwrap_or_default();
    format!(
        "{}{code}  {state}  {}  {}{title}",
        session.id, session.agent, session.cwd
    )
}

/// How a session stands, in a word.
pub(crate) fn state_name(session: &Session) -> &'static str {
    use adroit_protocol::sessions::{SessionState, TurnEnding};
    match session.state {
        Some(SessionState::Starting) => "starting",
        Some(SessionState::Working) => "working",
        Some(SessionState::Waiting) => "waiting",
        Some(SessionState::Idle) if session.ending == Some(TurnEnding::Asked) => "waiting",
        Some(SessionState::Idle) => "idle",
        Some(SessionState::Sleeping) => "sleeping",
        Some(SessionState::Stopped) => "stopped",
        Some(SessionState::Suspended) => "interrupted",
        Some(SessionState::Failed) => "failed",
        Some(SessionState::Released) => "released",
        None => match (session.running, session.waiting, session.released) {
            (true, true, _) => "waiting",
            (true, false, _) => "running",
            (false, _, true) => "released",
            (false, _, false) => "stopped",
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_page_is_opened_with_the_code_in_its_fragment() {
        let code: PairingCode = "123-456".parse().unwrap();

        assert_eq!(
            address("http://127.0.0.1:7414/", &code),
            "http://127.0.0.1:7414/#pair=123456"
        );
        assert_eq!(
            address("http://127.0.0.1:7414/#/session/s1", &code),
            "http://127.0.0.1:7414/#pair=123456"
        );
    }

    fn session(running: bool, waiting: bool) -> Session {
        Session {
            profile_revision: None,
            parent: None,
            scratch: None,
            title: None,
            code: None,
            state: None,
            completed: 0,
            background: false,
            ending: None,
            unread: false,
            id: "s1".into(),
            cwd: "/work".into(),
            workspace: "/work".into(),
            worktree: "/work".into(),
            agent: "claude".into(),
            started: 0,
            running,
            waiting,
            named_by_user: false,
            released: false,
            closed: None,
        }
    }

    #[test]
    fn a_session_shows_its_stable_code_and_name_beside_its_full_id() {
        let named = Session {
            code: Some("k7f3".into()),
            title: Some("Fix login".into()),
            ..session(true, false)
        };
        assert_eq!(line(&named), "s1 [k7f3]  running  claude  /work  Fix login");
    }

    #[test]
    fn a_session_is_shown_with_whether_it_runs_and_waits_on_the_user() {
        assert_eq!(line(&session(true, false)), "s1  running  claude  /work");
        assert_eq!(line(&session(true, true)), "s1  waiting  claude  /work");
        assert_eq!(line(&session(false, false)), "s1  stopped  claude  /work");
        let asked = Session {
            state: Some(adroit_protocol::sessions::SessionState::Idle),
            ending: Some(adroit_protocol::sessions::TurnEnding::Asked),
            ..session(true, false)
        };
        assert_eq!(line(&asked), "s1  waiting  claude  /work");
        let released = Session {
            named_by_user: false,
            released: true,
            ..session(false, false)
        };
        assert_eq!(line(&released), "s1  released  claude  /work");
    }

    fn terminal(running: bool, cwd: Option<&str>, title: Option<&str>) -> Terminal {
        Terminal {
            scratch: None,
            id: "t1".into(),
            cwd: cwd.map(Into::into),
            workspace: None,
            worktree: None,
            session: None,
            name: None,
            editing: None,
            title: title.map(Into::into),
            program: None,
            running,
            cols: 80,
            rows: 24,
        }
    }

    #[test]
    fn a_terminal_is_shown_with_whether_it_runs_its_size_where_it_works_and_its_title() {
        assert_eq!(
            terminal_line(&terminal(true, Some("/work"), Some("vim"))),
            "t1  running  80x24  /work  vim"
        );
        assert_eq!(
            terminal_line(&terminal(false, Some("/work"), None)),
            "t1  exited  80x24  /work"
        );
    }

    #[test]
    fn a_terminal_is_shown_by_what_it_was_opened_for_before_its_title() {
        let named = Terminal {
            name: Some("Watch the tests".into()),
            ..terminal(true, Some("/work"), Some("vim"))
        };
        assert_eq!(
            terminal_line(&named),
            "t1  running  80x24  /work  Watch the tests"
        );
    }

    #[test]
    fn a_terminal_that_told_nothing_of_itself_is_shown_without_a_place_or_title() {
        assert_eq!(
            terminal_line(&terminal(true, None, Some(""))),
            "t1  running  80x24  -"
        );
    }
}
