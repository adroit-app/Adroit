//! Adroit's own extensions as the program runs them: started by the server,
//! and shown to a window on the work stream.

mod common;

use std::path::Path;
use std::process::{Child, Command};
use std::time::Duration;

use adroit_link::{Identity, byte_stream, connect, local};
use adroit_protocol::extension::{ClientKind, Contribution, Subject};
use adroit_protocol::work::{Sight, WorkChange, WorkMessage};
use tokio::net::UnixStream;

/// A child process killed when the test ends, however it ends.
struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn serve(state: &Path, settings: &Path) -> Running {
    Running(
        Command::new(env!("CARGO_BIN_EXE_adroit-next"))
            .args(["serve", "--no-listen", "--no-listen-web", "--state"])
            .arg(state)
            .arg("--settings")
            .arg(settings)
            .spawn()
            .unwrap(),
    )
}

async fn link(state: &Path) -> adroit_link::Connection {
    let socket = state.join(local::SOCKET_FILE);
    let mut stream = None;
    for _ in 0..250 {
        if let Ok(connected) = UnixStream::connect(&socket).await {
            stream = Some(connected);
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let (read, write) = byte_stream(stream.expect("the server listens"));
    connect(
        read,
        write,
        &Identity::generate(),
        local::server_in(state).unwrap(),
    )
    .await
    .unwrap()
}

async fn changes(stream: &mut adroit_link::Stream) -> Vec<WorkChange> {
    let message = tokio::time::timeout(Duration::from_secs(15), stream.recv())
        .await
        .expect("the work stream said something in time")
        .unwrap()
        .expect("the work stream stays open");
    let WorkMessage::Patch { changes } = serde_json::from_slice(&message).unwrap();
    changes
}

#[tokio::test]
async fn a_window_looking_at_the_machine_is_shown_its_processor_and_memory() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let _server = serve(&state, &dir.path().join("no-settings.toml"));
    let connection = link(&state).await;
    let mut work = connection.open("work").unwrap();

    let sight = Sight {
        subjects: [Subject::Machine].into(),
        client: Some(ClientKind::new("web")),
        ..Sight::default()
    };
    work.send(serde_json::to_vec(&sight).unwrap())
        .await
        .unwrap();

    let told = changes(&mut work).await;
    let [
        WorkChange::Added {
            extension,
            subject,
            contributions,
        },
    ] = told.as_slice()
    else {
        panic!("not what adroit.resources adds");
    };
    assert_eq!(extension, "adroit.resources");
    assert_eq!(subject, &Subject::Machine);
    let meters: Vec<&str> = contributions
        .iter()
        .map(|contribution| match contribution {
            Contribution::Status { id, .. } | Contribution::Details { id, .. } => id.as_str(),
        })
        .collect();
    assert_eq!(meters, ["cpu", "memory"]);
}

#[tokio::test]
async fn an_extension_the_settings_turn_off_shows_nothing() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        "[extensions.\"adroit.resources\"]\nenabled = false\n",
    )
    .unwrap();
    let _server = serve(&state, &settings);
    let connection = link(&state).await;
    let mut work = connection.open("work").unwrap();

    let sight = Sight {
        subjects: [Subject::Machine].into(),
        ..Sight::default()
    };
    work.send(serde_json::to_vec(&sight).unwrap())
        .await
        .unwrap();

    let nothing = tokio::time::timeout(Duration::from_secs(3), work.recv()).await;
    assert!(nothing.is_err(), "the window was told {nothing:?}");
}

#[test]
fn a_setting_an_extension_does_not_declare_keeps_the_server_from_starting() {
    let dir = tempfile::tempdir().unwrap();
    let state = common::seeded(dir.path());
    let settings = dir.path().join("settings.toml");
    std::fs::write(
        &settings,
        "[extensions.\"adroit.resources\"]\ncolour = \"red\"\n",
    )
    .unwrap();

    let output = Command::new(env!("CARGO_BIN_EXE_adroit-next"))
        .args(["serve", "--no-listen", "--no-listen-web", "--state"])
        .arg(&state)
        .arg("--settings")
        .arg(&settings)
        .output()
        .unwrap();

    assert!(!output.status.success());
    let said = String::from_utf8_lossy(&output.stderr);
    assert!(
        said.contains("adroit.resources has no setting colour"),
        "{said}"
    );
}
