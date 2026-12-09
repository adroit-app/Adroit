//! A real terminal host, served by this test binary in a process of its own,
//! as `adroit-next terminal-host` serves one.

use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use adroit_term::{Host, Start, Terminal};
use felis_client_core::ShadowScreen;
use felis_client_core::grid::row_text_trim;
use felis_protocol::MessageKind;
use felis_protocol::codec::{self, WireCodec};
use felis_protocol::frame::{self, Frame};
use felis_protocol::messages::{
    GridMsg, InputMsg, RequestedDims, SessionToClientMsg, SessionToDaemonMsg,
};

const SOCKET: &str = "ADROIT_TEST_TERMINAL_HOST_SOCKET";

/// Serves the host when this binary is run as one, not as the tests.
#[test]
#[ignore = "run in a process of its own by the tests: felis sets the process's umask as it binds"]
fn fixture() {
    let socket = std::env::var_os(SOCKET).unwrap();
    adroit_term::serve(Path::new(&socket)).unwrap();
}

/// A host in a process of its own, stopped with every terminal it holds when
/// the test ends, however it ends.
struct Serving {
    host: Host,
    process: Child,
    _dir: tempfile::TempDir,
}

impl Drop for Serving {
    fn drop(&mut self) {
        // Killed, its terminals' programs are hung up on as it goes.
        let _ = self.process.kill();
        let _ = self.process.wait();
    }
}

async fn serving() -> Serving {
    let dir = tempfile::tempdir().unwrap();
    let socket = dir.path().join("terminals").join("host.sock");
    let process = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "fixture", "--ignored", "--nocapture"])
        .env(SOCKET, &socket)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .unwrap();
    let serving = Serving {
        host: Host::new(socket),
        process,
        _dir: dir,
    };
    for _ in 0..250 {
        if serving.host.answers().await {
            return serving;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("the terminal host never answered");
}

fn sh(script: &str, cwd: &Path) -> Start {
    Start {
        command: vec!["/bin/sh".into(), "-c".into(), script.into()],
        env: Vec::new(),
        tags: Vec::new(),
        cwd: cwd.to_path_buf(),
        cols: 80,
        rows: 24,
    }
}

async fn eventually(mut done: impl AsyncFnMut() -> bool) {
    for _ in 0..250 {
        if done().await {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("never came about");
}

fn input(msg: &InputMsg) -> Vec<u8> {
    Frame {
        kind: InputMsg::KIND.as_u16(),
        body: &codec::encode(msg),
    }
    .encode()
    .unwrap()
}

/// A window's copy of a terminal's screen, made from the frames it is sent.
struct Window {
    shadow: Option<ShadowScreen>,
}

impl Window {
    fn new() -> Self {
        Self { shadow: None }
    }

    fn take(&mut self, message: &[u8]) {
        let (frame, used) = frame::decode(message).unwrap();
        assert_eq!(used, message.len(), "one frame a message");
        match MessageKind::from_u16(frame.kind) {
            Some(MessageKind::Session) => {
                if let SessionToClientMsg::Attached { info } = codec::decode(frame.body).unwrap() {
                    self.shadow = Some(ShadowScreen::new(info.dims.rows, info.dims.cols));
                }
            }
            Some(MessageKind::Grid) => {
                let msg: GridMsg = codec::decode(frame.body).unwrap();
                let shadow = self.shadow.as_mut().expect("the size before the screen");
                shadow.apply(&msg).unwrap();
            }
            _ => {}
        }
    }

    fn text(&self) -> String {
        let Some(shadow) = &self.shadow else {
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
    }
}

/// Reads `screen` into `window` until it shows `text`.
async fn shows(screen: &mut adroit_term::Screen, window: &mut Window, text: &str) {
    let reading = async {
        while !window.text().contains(text) {
            let frame = screen.next().await.unwrap().expect("the host stays");
            window.take(&frame);
        }
    };
    if tokio::time::timeout(Duration::from_secs(10), reading)
        .await
        .is_err()
    {
        panic!("the screen never showed {text:?}:\n{}", window.text());
    }
}

#[tokio::test]
async fn the_starting_directory_stays_put_when_the_program_reports_a_new_cwd() {
    let serving = serving().await;
    let cwd = tempfile::tempdir().unwrap();
    let started = serving
        .host
        .start(sh(
            "printf '\\033]7;file:///elsewhere\\007'; sleep 30",
            cwd.path(),
        ))
        .await
        .unwrap();
    eventually(async || {
        serving
            .host
            .terminals()
            .await
            .unwrap()
            .iter()
            .any(|t| t.id == started.id && t.cwd.as_deref() == Some("file:///elsewhere"))
    })
    .await;
    let listed = serving.host.terminals().await.unwrap();
    let terminal = listed.iter().find(|t| t.id == started.id).unwrap();
    assert_eq!(
        terminal
            .started_in
            .as_deref()
            .map(|p| Path::new(p).canonicalize().unwrap()),
        Some(cwd.path().canonicalize().unwrap())
    );
    assert!(serving.host.end(started.id).await.unwrap());
}

#[tokio::test]
async fn a_started_terminal_is_listed_where_it_works_until_it_is_ended() {
    let serving = serving().await;
    let cwd = tempfile::tempdir().unwrap();

    let tags = vec!["adroit-native:one".to_string(), "profile:work".to_string()];
    let started = serving
        .host
        .start(Start {
            tags: tags.clone(),
            ..sh("sleep 30", cwd.path())
        })
        .await
        .unwrap();

    let listed = serving.host.terminals().await.unwrap();
    assert_eq!(started.tags, tags);
    assert_eq!(listed[0].tags, tags);
    assert_eq!(
        listed.iter().map(|t| t.id).collect::<Vec<_>>(),
        [started.id]
    );
    assert_eq!(
        listed[0]
            .cwd
            .as_deref()
            .map(|cwd| Path::new(cwd).canonicalize().unwrap()),
        Some(cwd.path().canonicalize().unwrap())
    );
    assert!(!listed[0].exited);

    assert!(serving.host.end(started.id).await.unwrap());

    eventually(async || serving.host.terminals().await.unwrap().is_empty()).await;
}

#[tokio::test]
async fn terminals_are_listed_in_the_order_they_started() {
    let serving = serving().await;
    let cwd = tempfile::tempdir().unwrap();
    let mut started = Vec::new();
    for _ in 0..3 {
        started.push(
            serving
                .host
                .start(sh("sleep 30", cwd.path()))
                .await
                .unwrap()
                .id,
        );
    }

    let listed: Vec<u128> = serving
        .host
        .terminals()
        .await
        .unwrap()
        .iter()
        .map(|t: &Terminal| t.id)
        .collect();

    assert_eq!(listed, started);
}

#[tokio::test]
async fn an_attached_terminal_sends_its_size_then_its_screen_as_felis_frames() {
    let serving = serving().await;
    let cwd = tempfile::tempdir().unwrap();
    let mut start = sh("printf hello-terminal; sleep 30", cwd.path());
    (start.cols, start.rows) = (100, 30);
    let started = serving.host.start(start).await.unwrap();

    let mut attached = serving.host.attach(started.id).await.unwrap();

    let first = attached.screen.next().await.unwrap().unwrap();
    let (frame, _) = frame::decode(&first).unwrap();
    let SessionToClientMsg::Attached { info } = codec::decode(frame.body).unwrap() else {
        panic!("the attach's answer leads");
    };
    assert_eq!(
        (info.id, info.dims.cols, info.dims.rows),
        (started.id, 100, 30)
    );
    let mut window = Window::new();
    window.take(&first);
    shows(&mut attached.screen, &mut window, "hello-terminal").await;
}

#[tokio::test]
async fn keys_sent_to_an_attached_terminal_reach_its_program() {
    let serving = serving().await;
    let cwd = tempfile::tempdir().unwrap();
    let started = serving
        .host
        .start(sh("read line; echo \"got:$line\"; sleep 30", cwd.path()))
        .await
        .unwrap();
    let mut attached = serving.host.attach(started.id).await.unwrap();

    attached
        .keys
        .send(&input(&InputMsg::KeyBytes(b"abc\r".to_vec())))
        .await
        .unwrap();

    shows(&mut attached.screen, &mut Window::new(), "got:abc").await;
}

#[tokio::test]
async fn a_size_sent_to_an_attached_terminal_resizes_it() {
    let serving = serving().await;
    let cwd = tempfile::tempdir().unwrap();
    let started = serving
        .host
        .start(sh("sleep 30", cwd.path()))
        .await
        .unwrap();
    let mut attached = serving.host.attach(started.id).await.unwrap();

    attached
        .keys
        .send(&input(&InputMsg::Resize {
            dims: RequestedDims {
                rows: 33,
                cols: 111,
                pixel_w: 0,
                pixel_h: 0,
            },
        }))
        .await
        .unwrap();

    eventually(async || {
        let listed = serving.host.terminals().await.unwrap();
        (listed[0].cols, listed[0].rows) == (111, 33)
    })
    .await;
}

#[tokio::test]
async fn a_frame_from_a_window_that_is_not_input_never_reaches_the_host() {
    let serving = serving().await;
    let cwd = tempfile::tempdir().unwrap();
    let started = serving
        .host
        .start(sh("sleep 30", cwd.path()))
        .await
        .unwrap();
    let mut attached = serving.host.attach(started.id).await.unwrap();
    let detach = Frame {
        kind: SessionToDaemonMsg::KIND.as_u16(),
        body: &codec::encode(&SessionToDaemonMsg::Detach),
    }
    .encode()
    .unwrap();

    let refused = attached.keys.send(&detach).await;

    assert!(matches!(refused, Err(adroit_term::Error::NotInput(_))));
}

#[tokio::test]
async fn a_detached_terminal_runs_on_and_can_be_attached_again() {
    let serving = serving().await;
    let cwd = tempfile::tempdir().unwrap();
    let started = serving
        .host
        .start(sh("printf still-here; sleep 30", cwd.path()))
        .await
        .unwrap();
    let attached = serving.host.attach(started.id).await.unwrap();

    attached.keys.detach().await.unwrap();
    drop(attached.screen);

    let mut again = serving.host.attach(started.id).await.unwrap();
    shows(&mut again.screen, &mut Window::new(), "still-here").await;
}

#[tokio::test]
async fn ending_a_terminal_the_host_does_not_hold_ends_nothing() {
    let serving = serving().await;
    let cwd = tempfile::tempdir().unwrap();
    let started = serving
        .host
        .start(sh("sleep 30", cwd.path()))
        .await
        .unwrap();

    assert!(!serving.host.end(started.id ^ 1).await.unwrap());
    assert!(serving.host.end(started.id).await.unwrap());
}

#[tokio::test]
async fn a_terminal_the_host_does_not_hold_cannot_be_attached() {
    let serving = serving().await;

    assert!(serving.host.attach(0x1234).await.is_err());
}

#[tokio::test]
async fn a_stopped_host_ends_its_terminals_and_answers_no_more() {
    let mut serving = serving().await;
    let cwd = tempfile::tempdir().unwrap();
    serving
        .host
        .start(sh("sleep 30", cwd.path()))
        .await
        .unwrap();

    serving.host.stop().await.unwrap();

    let ended = tokio::time::timeout(Duration::from_secs(10), async {
        loop {
            if let Ok(Some(_)) = serving.process.try_wait() {
                return;
            }
            tokio::time::sleep(Duration::from_millis(20)).await;
        }
    })
    .await;
    assert!(ended.is_ok(), "the host's process never ended");
    assert!(!serving.host.answers().await);
}
