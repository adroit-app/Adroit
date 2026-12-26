//! Terminals as the adroit program keeps them: in a terminal host the
//! server starts, reached by a client of this user through the server.

mod common;

use std::path::{Path, PathBuf};
use std::process::{Child, Command, Output};
use std::time::Duration;

use adroit_link::{Identity, byte_stream, connect, local};
use adroit_protocol::editing::{Copy, Edited, EditingReply, EditingRequest, Editor};
use adroit_protocol::server::{ServerReply, ServerRequest};
use adroit_protocol::terminals::{Terminal, TerminalsReply, TerminalsRequest};
use felis_client_core::ShadowScreen;
use felis_client_core::grid::row_text_trim;
use felis_protocol::MessageKind;
use felis_protocol::codec::{self, WireCodec};
use felis_protocol::frame::{self, Frame};
use felis_protocol::messages::{GridMsg, InputMsg, SessionToClientMsg, SessionToDaemonMsg};
use tokio::net::UnixStream;

/// A server killed when the test ends, however it ends.
struct Server(Child);

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

/// The state folder of a test, whose terminal host, which outlives every
/// server, is stopped with its terminals when the test ends.
struct State {
    dir: tempfile::TempDir,
}

impl State {
    fn new() -> Self {
        let dir = tempfile::tempdir().unwrap();
        common::seeded(dir.path());
        Self { dir }
    }

    fn path(&self) -> PathBuf {
        self.dir.path().join("state")
    }

    fn serve(&self) -> Server {
        Server(
            Command::new(env!("CARGO_BIN_EXE_adroit"))
                .env("SHELL", "/bin/sh")
                .args(["serve", "--no-listen", "--no-listen-web", "--state"])
                .arg(self.path())
                .arg("--settings")
                .arg(self.dir.path().join("settings.toml"))
                .spawn()
                .unwrap(),
        )
    }

    /// Runs `adroit terminal <verb>` on this state folder, with `rest`.
    fn terminal(&self, verb: &str, rest: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_adroit"))
            .args(["terminal", verb, "--state"])
            .arg(self.path())
            .args(rest)
            .output()
            .unwrap()
    }
}

impl Drop for State {
    fn drop(&mut self) {
        let host = adroit_term::Host::new(self.path().join("terminals").join("host.sock"));
        // Dropped inside the test's runtime, which cannot be blocked on.
        std::thread::spawn(move || {
            let runtime = tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
                .unwrap();
            runtime.block_on(async {
                if host.answers().await {
                    let _ = host.stop().await;
                }
            });
        })
        .join()
        .unwrap();
    }
}

async fn link(state: &Path) -> adroit_link::Connection {
    let socket = state.join(local::SOCKET_FILE);
    for _ in 0..250 {
        if let Ok(stream) = UnixStream::connect(&socket).await
            && let Ok(server) = local::server_in(state)
        {
            let (read, write) = byte_stream(stream);
            return connect(read, write, &Identity::generate(), server)
                .await
                .unwrap();
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the server never listened");
}

async fn next(stream: &mut adroit_link::Stream) -> Vec<u8> {
    tokio::time::timeout(Duration::from_secs(10), stream.recv())
        .await
        .expect("an answer in time")
        .unwrap()
        .expect("the stream stays open")
}

async fn ask(connection: &adroit_link::Connection, request: TerminalsRequest) -> TerminalsReply {
    let mut stream = connection.open("terminals").unwrap();
    stream
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    serde_json::from_slice(&next(&mut stream).await).unwrap()
}

async fn start(connection: &adroit_link::Connection, cwd: &Path, script: &str) -> Terminal {
    let reply = ask(
        connection,
        TerminalsRequest::Start {
            cwd: cwd.display().to_string(),
            command: vec!["/bin/sh".into(), "-c".into(), script.into()],
            cols: 80,
            rows: 24,
            session: None,
            name: None,
        },
    )
    .await;
    let TerminalsReply::Started { terminal } = reply else {
        panic!("expected started, got {reply:?}");
    };
    *terminal
}

async fn list(connection: &adroit_link::Connection) -> Vec<Terminal> {
    let reply = ask(connection, TerminalsRequest::List).await;
    let TerminalsReply::Terminals { terminals } = reply else {
        panic!("expected the list, got {reply:?}");
    };
    terminals
}

fn framed<M: WireCodec>(msg: &M) -> Vec<u8> {
    Frame {
        kind: M::KIND.as_u16(),
        body: &codec::encode(msg),
    }
    .encode()
    .unwrap()
}

/// Reads a `terminal/<id>` stream as a window would, with felis's own client
/// code, until its screen shows `text`: the messages join into felis's byte
/// stream, read a frame at a time.
async fn shows(stream: &mut adroit_link::Stream, text: &str) {
    let mut shadow: Option<ShadowScreen> = None;
    let mut bytes: Vec<u8> = Vec::new();
    let screen_text = |shadow: &Option<ShadowScreen>| {
        let Some(shadow) = shadow else {
            return String::new();
        };
        let screen = shadow.screen();
        (0..screen.rows())
            .map(|row| {
                row_text_trim(
                    screen.row_content(row).unwrap_or_default(),
                    screen.cluster_table(),
                )
            })
            .collect::<Vec<_>>()
            .join("\n")
    };
    let reading = async {
        while !screen_text(&shadow).contains(text) {
            let (kind, body, used) = match frame::decode(&bytes) {
                Ok((frame, used)) => (frame.kind, frame.body.to_vec(), used),
                Err(frame::FrameError::Incomplete { .. }) => {
                    bytes.extend(next(stream).await);
                    continue;
                }
                Err(e) => panic!("not felis's stream: {e}"),
            };
            bytes.drain(..used);
            let frame = Frame { kind, body: &body };
            match MessageKind::from_u16(frame.kind) {
                Some(MessageKind::Session) => {
                    if let SessionToClientMsg::Attached { info } =
                        codec::decode(frame.body).unwrap()
                    {
                        shadow = Some(ShadowScreen::new(info.dims.rows, info.dims.cols));
                    }
                }
                Some(MessageKind::Grid) => {
                    let msg: GridMsg = codec::decode(frame.body).unwrap();
                    shadow
                        .as_mut()
                        .expect("the size before the screen")
                        .apply(&msg)
                        .unwrap();
                }
                _ => {}
            }
        }
    };
    if tokio::time::timeout(Duration::from_secs(10), reading)
        .await
        .is_err()
    {
        panic!("the screen never showed {text:?}");
    }
}

#[tokio::test]
async fn a_client_starts_a_terminal_types_into_it_and_reads_its_screen() {
    let state = State::new();
    let _server = state.serve();
    let connection = link(&state.path()).await;
    let terminal = start(
        &connection,
        state.dir.path(),
        "read line; echo \"got:$line\"; sleep 60",
    )
    .await;

    let mut stream = connection
        .open(format!("terminal/{}", terminal.id))
        .unwrap();
    stream
        .send(framed(&InputMsg::KeyBytes(b"abc\r".to_vec())))
        .await
        .unwrap();

    shows(&mut stream, "got:abc").await;
}

#[tokio::test]
async fn a_client_types_into_a_terminal_and_reads_its_rows_without_attaching() {
    let state = State::new();
    let _server = state.serve();
    let connection = link(&state.path()).await;
    let terminal = start(
        &connection,
        state.dir.path(),
        "read line; echo \"got:$line\"; sleep 60",
    )
    .await;
    let sent = ask(
        &connection,
        TerminalsRequest::Input {
            id: terminal.id.clone(),
            text: "abc".into(),
            pasted: false,
            keys: vec!["Enter".into()],
        },
    )
    .await;
    assert_eq!(
        sent,
        TerminalsReply::Sent {
            id: terminal.id.clone()
        }
    );
    let mut shown = Vec::new();
    for _ in 0..100 {
        let reply = ask(
            &connection,
            TerminalsRequest::Capture {
                id: terminal.id.clone(),
                history: true,
            },
        )
        .await;
        let TerminalsReply::Captured { rows, .. } = reply else {
            panic!("expected the rows, got {reply:?}");
        };
        shown = rows.into_iter().map(|row| row.text).collect();
        if shown.iter().any(|row| row == "got:abc") {
            break;
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    assert!(shown.iter().any(|row| row == "got:abc"), "{shown:?}");
    let missing = ask(
        &connection,
        TerminalsRequest::Capture {
            id: "0".repeat(32),
            history: false,
        },
    )
    .await;
    assert!(
        matches!(missing, TerminalsReply::Refused { .. }),
        "{missing:?}"
    );
}

#[tokio::test]
async fn a_terminal_keeps_its_starting_place_across_cwd_changes_and_server_restart() {
    let state = State::new();
    let server = state.serve();
    let connection = link(&state.path()).await;
    let cwd = tempfile::tempdir().unwrap();
    let directory = cwd.path().canonicalize().unwrap();
    let expected = directory.display().to_string();
    let started = start(
        &connection,
        &directory,
        "printf '\\033]7;file:///elsewhere\\007'; sleep 30",
    )
    .await;
    assert_eq!(started.workspace.as_deref(), Some(expected.as_str()));
    assert_eq!(started.worktree.as_deref(), Some(expected.as_str()));
    let changed = tokio::time::timeout(Duration::from_secs(5), async {
        loop {
            let listed = list(&connection).await;
            if let Some(terminal) = listed
                .into_iter()
                .find(|t| t.id == started.id && t.cwd.as_deref() == Some("/elsewhere"))
            {
                break terminal;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert_eq!(changed.workspace, started.workspace);
    assert_eq!(changed.worktree, started.worktree);
    drop(connection);
    drop(server);
    let _server = state.serve();
    let connection = link(&state.path()).await;
    let listed = list(&connection).await;
    let after = listed.iter().find(|t| t.id == started.id).unwrap();
    assert_eq!(after.workspace, started.workspace);
    assert_eq!(after.worktree, started.worktree);
    assert_eq!(after.cwd.as_deref(), Some("/elsewhere"));
}

/// The user's shell, once it is in front in its terminal.
async fn shell(connection: &adroit_link::Connection, cwd: &Path) -> Terminal {
    let reply = ask(
        connection,
        TerminalsRequest::Start {
            cwd: cwd.display().to_string(),
            command: vec![],
            cols: 80,
            rows: 24,
            session: None,
            name: None,
        },
    )
    .await;
    let TerminalsReply::Started { terminal } = reply else {
        panic!("expected started, got {reply:?}");
    };
    // macOS runs the shell selected there in sh's place.
    let runs = std::fs::read_link("/private/var/select/sh").unwrap_or("/bin/sh".into());
    let name = runs.file_name().unwrap().to_str().unwrap();
    in_front(connection, &terminal.id, name).await;
    *terminal
}

async fn in_front(connection: &adroit_link::Connection, id: &str, program: &str) {
    for _ in 0..500 {
        let listed = list(connection).await;
        if listed
            .iter()
            .any(|one| one.id == id && one.program.as_deref() == Some(program))
        {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!(
        "{program} never came in front: {:?}",
        list(connection).await
    );
}

#[tokio::test]
async fn only_a_terminal_whose_shell_waits_is_stopped_as_idle() {
    let state = State::new();
    let _server = state.serve();
    let connection = link(&state.path()).await;
    let waiting = shell(&connection, state.dir.path()).await;
    let running = shell(&connection, state.dir.path()).await;
    let sent = ask(
        &connection,
        TerminalsRequest::Input {
            id: running.id.clone(),
            text: "sleep 60".into(),
            pasted: false,
            keys: vec!["Enter".into()],
        },
    )
    .await;
    assert_eq!(
        sent,
        TerminalsReply::Sent {
            id: running.id.clone()
        }
    );
    in_front(&connection, &running.id, "sleep").await;

    let idle = |id: &str| TerminalsRequest::StopIdle { id: id.into() };
    assert_eq!(
        ask(&connection, idle(&running.id)).await,
        TerminalsReply::Busy {
            id: running.id.clone(),
            program: Some("sleep".into()),
        }
    );
    assert_eq!(
        ask(&connection, idle(&waiting.id)).await,
        TerminalsReply::Stopped {
            id: waiting.id.clone()
        }
    );
    let mut left = list(&connection).await;
    for _ in 0..250 {
        if left.iter().all(|one| one.id != waiting.id) {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
        left = list(&connection).await;
    }
    assert_eq!(
        left.iter().map(|one| &one.id).collect::<Vec<_>>(),
        [&running.id]
    );
    assert!(left[0].running);
}

#[tokio::test]
async fn a_started_terminal_is_listed_until_it_is_stopped() {
    let state = State::new();
    let _server = state.serve();
    let connection = link(&state.path()).await;
    assert_eq!(list(&connection).await, vec![]);
    let terminal = start(&connection, state.dir.path(), "sleep 60").await;

    let listed = list(&connection).await;
    assert_eq!(
        listed.iter().map(|t| &t.id).collect::<Vec<_>>(),
        [&terminal.id]
    );
    assert!(listed[0].running);

    let reply = ask(
        &connection,
        TerminalsRequest::Stop {
            id: terminal.id.clone(),
        },
    )
    .await;
    assert_eq!(reply, TerminalsReply::Stopped { id: terminal.id });
    let mut gone = false;
    for _ in 0..250 {
        if list(&connection).await.is_empty() {
            gone = true;
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    assert!(gone);
}

#[tokio::test]
async fn a_terminal_outlives_the_server_that_started_it_and_shows_the_same_screen_after() {
    let state = State::new();
    let server = state.serve();
    let connection = link(&state.path()).await;
    let terminal = start(&connection, state.dir.path(), "printf still-here; sleep 60").await;
    drop(connection);
    drop(server);

    let _server = state.serve();
    let connection = link(&state.path()).await;

    assert_eq!(
        list(&connection)
            .await
            .iter()
            .map(|t| &t.id)
            .collect::<Vec<_>>(),
        [&terminal.id]
    );
    let mut stream = connection
        .open(format!("terminal/{}", terminal.id))
        .unwrap();
    shows(&mut stream, "still-here").await;
}

#[tokio::test]
async fn a_watching_client_is_sent_the_terminals_then_each_change_to_them() {
    let state = State::new();
    let _server = state.serve();
    let connection = link(&state.path()).await;
    let mut watch = connection.open("terminals").unwrap();
    watch
        .send(serde_json::to_vec(&TerminalsRequest::Watch).unwrap())
        .await
        .unwrap();
    let first: TerminalsReply = serde_json::from_slice(&next(&mut watch).await).unwrap();
    assert_eq!(first, TerminalsReply::Terminals { terminals: vec![] });

    let terminal = start(&connection, state.dir.path(), "sleep 60").await;

    let TerminalsReply::Terminals { terminals } =
        serde_json::from_slice(&next(&mut watch).await).unwrap()
    else {
        panic!("expected the list");
    };
    assert_eq!(
        terminals.iter().map(|t| &t.id).collect::<Vec<_>>(),
        [&terminal.id]
    );
}

#[tokio::test]
async fn a_message_on_a_terminal_stream_that_is_not_input_resets_it_and_the_terminal_runs_on() {
    let state = State::new();
    let _server = state.serve();
    let connection = link(&state.path()).await;
    let terminal = start(&connection, state.dir.path(), "sleep 60").await;
    let mut stream = connection
        .open(format!("terminal/{}", terminal.id))
        .unwrap();

    stream
        .send(framed(&SessionToDaemonMsg::Detach))
        .await
        .unwrap();

    let ended = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            match stream.recv().await {
                Ok(Some(_)) => continue,
                ended => return ended,
            }
        }
    })
    .await
    .expect("the stream ends");
    assert!(ended.is_err(), "reset, not finished: {ended:?}");
    assert!(list(&connection).await[0].running);
}

#[tokio::test]
async fn input_sent_in_many_messages_reaches_the_program_whole_and_in_order() {
    let state = State::new();
    let _server = state.serve();
    let connection = link(&state.path()).await;
    let ready = state.dir.path().join("ready");
    let out = state.dir.path().join("out");
    let size = 512 << 10;
    let terminal = start(
        &connection,
        state.dir.path(),
        &format!(
            "stty raw -echo; touch {}; head -c {size} > {}.part; mv {1}.part {1}; sleep 60",
            ready.display(),
            out.display()
        ),
    )
    .await;
    let stream = connection
        .open(format!("terminal/{}", terminal.id))
        .unwrap();
    let (keys, mut screen) = stream.split();
    // The screen is read as a window would, so its frames do not back up.
    tokio::spawn(async move { while let Ok(Some(_)) = screen.recv().await {} });
    eventually(|| ready.exists(), "the program never started").await;
    let sent: Vec<u8> = (0..size).map(|i| b'a' + (i % 26) as u8).collect();

    for piece in sent.chunks(4 << 10) {
        keys.send(framed(&InputMsg::KeyBytes(piece.to_vec())))
            .await
            .unwrap();
    }

    eventually(|| out.exists(), "the program never had it all").await;
    assert!(
        std::fs::read(&out).unwrap() == sent,
        "the input came changed"
    );
}

async fn eventually(done: impl Fn() -> bool, failed: &str) {
    for _ in 0..1000 {
        if done() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("{failed}");
}

#[tokio::test]
async fn a_window_sending_more_input_than_the_terminal_takes_is_reset_and_the_terminal_runs_on() {
    let state = State::new();
    let _server = state.serve();
    let connection = link(&state.path()).await;
    let ready = state.dir.path().join("ready");
    // A program that never reads its input. In raw mode the terminal keeps
    // all of it, so the input backs up; in canonical mode macOS drops what
    // does not fit in a line and the input never backs up.
    let terminal = start(
        &connection,
        state.dir.path(),
        &format!("stty raw -echo; touch {}; exec sleep 60", ready.display()),
    )
    .await;
    let stream = connection
        .open(format!("terminal/{}", terminal.id))
        .unwrap();
    let (keys, mut screen) = stream.split();
    eventually(|| ready.exists(), "the program never started").await;
    let flood = async {
        let message = framed(&InputMsg::KeyBytes(vec![b'x'; 256 << 10]));
        while keys.send(&message).await.is_ok() {}
        std::future::pending::<()>().await;
    };
    let ended = async {
        loop {
            match screen.recv().await {
                Ok(Some(_)) => continue,
                ended => return ended,
            }
        }
    };

    let ended = tokio::time::timeout(Duration::from_secs(30), async {
        tokio::select! {
            ended = ended => ended,
            () = flood => unreachable!(),
        }
    })
    .await
    .expect("the stream ends rather than holding the input");
    assert!(ended.is_err(), "reset, not finished: {ended:?}");
    assert!(list(&connection).await[0].running);
}

#[tokio::test]
async fn a_stream_for_a_terminal_that_does_not_run_is_reset() {
    let state = State::new();
    let _server = state.serve();
    let connection = link(&state.path()).await;

    for name in [
        "terminal/not-an-id",
        "terminal/0123456789abcdef0123456789abcdef",
    ] {
        let mut stream = connection.open(name).unwrap();
        let ended = tokio::time::timeout(Duration::from_secs(10), stream.recv())
            .await
            .expect("the stream ends");
        assert!(ended.is_err(), "{name}: {ended:?}");
    }
}

#[tokio::test]
async fn the_terminal_commands_start_list_and_stop_a_terminal() {
    let state = State::new();
    let _server = state.serve();
    link(&state.path()).await;
    let cwd = state.dir.path().display().to_string();

    let started = state.terminal(
        "start",
        &[
            "--cwd", &cwd, "--cols", "100", "--rows", "30", "--", "/bin/sh", "-c", "sleep 60",
        ],
    );
    assert!(started.status.success(), "{started:?}");
    let id = String::from_utf8(started.stdout)
        .unwrap()
        .trim()
        .to_string();
    assert_eq!(id.len(), 32, "{id}");

    let listed = state.terminal("list", &[]);
    let listed = String::from_utf8(listed.stdout).unwrap();
    assert!(
        listed.starts_with(&format!("{id}  running  100x30  ")),
        "{listed}"
    );

    let stopped = state.terminal("stop", &[&id]);
    assert!(stopped.status.success(), "{stopped:?}");
    let refused = state.terminal("stop", &["0123456789abcdef0123456789abcdef"]);
    assert!(!refused.status.success());
}

#[tokio::test]
async fn a_program_types_into_a_terminal_waits_for_its_output_and_reads_its_screen() {
    let state = State::new();
    let _server = state.serve();
    let connection = link(&state.path()).await;
    let terminal = start(
        &connection,
        state.dir.path(),
        "stty -echo; echo ready; exec cat",
    )
    .await;
    let id = terminal.id.as_str();
    let ready = state.terminal("wait", &[id, "--text", "ready", "--timeout", "10"]);
    assert!(ready.status.success(), "{ready:?}");
    assert_eq!(String::from_utf8_lossy(&ready.stdout), "ready\n");

    let typed = state.terminal("input", &[id, "--text", "echoed\n", "--json"]);
    assert!(typed.status.success(), "{typed:?}");
    let waited = state.terminal(
        "wait",
        &[id, "--regex", "^ech.ed$", "--timeout", "10", "--json"],
    );
    assert!(waited.status.success(), "{waited:?}");
    let waited: serde_json::Value = serde_json::from_slice(&waited.stdout).unwrap();
    assert_eq!(waited["line"], "echoed");

    let screen = state.terminal("screen", &[id]);
    assert_eq!(String::from_utf8_lossy(&screen.stdout), "ready\nechoed\n");

    let never = state.terminal("wait", &[id, "--text", "never", "--timeout", "1"]);
    assert_eq!(never.status.code(), Some(1));
    let old = state.terminal("wait", &[id, "--text", "ready", "--new", "--timeout", "1"]);
    assert_eq!(old.status.code(), Some(1));
    let held = state.terminal("input", &[id, "--keys", "Cmd+c"]);
    assert_eq!(held.status.code(), Some(1));
    let unasked = state.terminal("wait", &[id]);
    assert_eq!(unasked.status.code(), Some(2));
}

async fn ask_server(connection: &adroit_link::Connection, request: ServerRequest) -> ServerReply {
    let mut stream = connection.open("server").unwrap();
    stream
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    serde_json::from_slice(&next(&mut stream).await).unwrap()
}

/// A link to the server of `state` that it answers on, once it answers again.
async fn relink(state: &Path) -> adroit_link::Connection {
    for _ in 0..250 {
        let connection = link(state).await;
        if let Ok(mut stream) = connection.open("server")
            && stream
                .send(serde_json::to_vec(&ServerRequest::About).unwrap())
                .await
                .is_ok()
            && let Ok(Ok(Some(_))) =
                tokio::time::timeout(Duration::from_secs(1), stream.recv()).await
        {
            return connection;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the server never answered again");
}

#[tokio::test]
async fn a_server_in_a_terminal_restarts_in_its_own_process_and_its_terminals_go_on() {
    let state = State::new();
    let mut server = state.serve();
    let connection = link(&state.path()).await;
    let terminal = start(&connection, state.dir.path(), "sleep 60").await;

    assert_eq!(
        ask_server(&connection, ServerRequest::Restart).await,
        ServerReply::Restarting
    );
    tokio::time::timeout(Duration::from_secs(10), connection.closed())
        .await
        .expect("the link is closed");

    let connection = relink(&state.path()).await;
    assert!(
        server.0.try_wait().unwrap().is_none(),
        "the process that was asked serves again"
    );
    assert!(
        matches!(
            ask_server(&connection, ServerRequest::About).await,
            ServerReply::About {
                replaced: Some(false),
                ..
            }
        ),
        "it runs the program installed now"
    );
    assert!(list(&connection).await.iter().any(|t| t.id == terminal.id));
}

#[tokio::test]
async fn restarting_the_terminal_host_ends_its_terminals_and_new_ones_start_in_the_next() {
    let state = State::new();
    let _server = state.serve();
    let connection = link(&state.path()).await;
    let before = start(&connection, state.dir.path(), "sleep 60").await;

    assert_eq!(
        ask_server(&connection, ServerRequest::RestartTerminalHost).await,
        ServerReply::TerminalHostRestarted
    );

    assert!(!list(&connection).await.iter().any(|t| t.id == before.id));
    let after = start(&connection, state.dir.path(), "sleep 60").await;
    assert_eq!(
        list(&connection)
            .await
            .iter()
            .map(|t| &t.id)
            .collect::<Vec<_>>(),
        [&after.id]
    );
}

async fn edit(connection: &adroit_link::Connection, request: EditingRequest) -> EditingReply {
    let mut stream = connection.open("editing").unwrap();
    stream
        .send(serde_json::to_vec(&request).unwrap())
        .await
        .unwrap();
    serde_json::from_slice(&next(&mut stream).await).unwrap()
}

/// Reads an `editing` watch until the copies it tells of are `such`.
async fn copies(watch: &mut adroit_link::Stream, such: impl Fn(&[Copy]) -> bool) -> Vec<Copy> {
    loop {
        let reply = serde_json::from_slice(&next(watch).await).unwrap();
        let EditingReply::Copies { copies } = reply else {
            panic!("expected the copies, got {reply:?}");
        };
        if such(&copies) {
            return copies;
        }
    }
}

#[tokio::test]
async fn another_machine_s_file_is_edited_in_a_copy_kept_until_it_is_carried_back() {
    use std::os::unix::fs::PermissionsExt;
    let state = State::new();
    // Saves when told to, then ends, as an editor the user saves and leaves.
    let editor = state.dir.path().join("scribe");
    std::fs::write(
        &editor,
        "#!/bin/sh\nread line\nprintf '%s' \"$line\" > \"$1\"\n",
    )
    .unwrap();
    std::fs::set_permissions(&editor, std::fs::Permissions::from_mode(0o755)).unwrap();
    std::fs::write(
        state.dir.path().join("settings.toml"),
        format!(
            "[extensions.\"adroit.other-editor\"]\ncommand = {:?}\n",
            editor.display().to_string()
        ),
    )
    .unwrap();
    let _server = state.serve();
    let connection = link(&state.path()).await;

    let EditingReply::Editors { editors } = edit(&connection, EditingRequest::Editors).await else {
        panic!("expected the editors");
    };
    let scribe = Editor {
        id: "adroit.other-editor".into(),
        name: "scribe".into(),
    };
    assert!(editors.contains(&scribe), "{editors:?}");

    let opened = edit(
        &connection,
        EditingRequest::Open {
            editor: scribe.id,
            file: Edited::Elsewhere {
                machine: "m1".into(),
                path: "/elsewhere/notes.md".into(),
                text: "one".into(),
            },
            cols: 80,
            rows: 24,
        },
    )
    .await;
    let EditingReply::Opened { terminal } = opened else {
        panic!("expected it opened, got {opened:?}");
    };
    let editing = terminal.editing.expect("the file it edits");
    assert_eq!(editing.editor, "scribe");
    assert_eq!(editing.machine.as_deref(), Some("m1"));
    assert_eq!(editing.path, "/elsewhere/notes.md");

    let mut watch = connection.open("editing").unwrap();
    watch
        .send(serde_json::to_vec(&EditingRequest::Watch).unwrap())
        .await
        .unwrap();
    let before = copies(&mut watch, |copies| !copies.is_empty()).await;
    assert!(before[0].running);
    assert_eq!(before[0].saved, before[0].carried);

    ask(
        &connection,
        TerminalsRequest::Input {
            id: terminal.id.clone(),
            text: "two".into(),
            pasted: false,
            keys: vec!["Enter".into()],
        },
    )
    .await;
    let after = copies(&mut watch, |copies| !copies[0].running).await;
    assert_ne!(after[0].saved, after[0].carried);

    let read = EditingRequest::Read {
        terminal: terminal.id.clone(),
    };
    let EditingReply::Text {
        text,
        version,
        carried,
    } = edit(&connection, read).await
    else {
        panic!("expected the text");
    };
    assert_eq!((text.as_str(), &version), ("two", &after[0].saved));
    assert_eq!(carried, after[0].carried);
    let carried = EditingRequest::Carried {
        terminal: terminal.id,
        version,
    };
    assert_eq!(edit(&connection, carried).await, EditingReply::Done);
    copies(&mut watch, <[Copy]>::is_empty).await;
    let left = std::fs::read_dir(state.path().join("edits")).unwrap();
    assert_eq!(left.count(), 0);
}
