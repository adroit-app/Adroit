//! What extensions add, as a window is shown it on the work stream.

use std::path::Path;
use std::time::Duration;

use adroit_extension::Manifest;
use adroit_extension_host::Extension;
use adroit_link::{Connection, Identity, byte_stream, connect, local};
use adroit_protocol::extension::{ClientKind, CommandReply, CommandRequest, Contribution, Subject};
use adroit_protocol::work::{Sight, WorkChange, WorkMessage};
use adroit_server::serve::{Config, serve};
use tokio::net::UnixStream;

/// The extension host's stand-in extension, its meter `load` narrowed to
/// desktops.
fn fake(log: &Path) -> Extension {
    let script = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../extension-host/tests/fake-extension.pl")
        .display()
        .to_string();
    let command = ["perl".to_string(), script, format!("log={}", log.display())];
    let manifest = format!(
        r#"
id = "me.fake"
version = "1.0.0"
runs = "machine"

[engines]
adroit = "^0.1"

[entry]
command = {command:?}

[[contributes.status]]
id = "load"
title = "Load"
subjects = ["machine"]
clients = ["desktop"]

[[contributes.commands]]
id = "refresh"
title = "Read again"
subjects = ["machine"]
"#
    );
    Extension {
        manifest: Manifest::parse(&manifest, false).unwrap(),
        settings: Default::default(),
    }
}

async fn start(dir: &Path) -> Connection {
    let state = dir.join("state");
    tokio::spawn(serve(Config {
        state: state.clone(),
        host: vec![],
        terminal_host: vec![],
        agents: Default::default(),
        max_entry: 1 << 20,
        sessions_kept: Duration::from_secs(60),
        link: Default::default(),
        tcp: None,
        web: None,
        page: None,
        extensions: vec![fake(&dir.join("log"))],
    }));
    let socket = state.join(local::SOCKET_FILE);
    for _ in 0..250 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let server = local::server_in(&state).unwrap();
    let (read, write) = byte_stream(UnixStream::connect(&socket).await.unwrap());
    connect(read, write, &Identity::generate(), server)
        .await
        .unwrap()
}

async fn look(stream: &mut adroit_link::Stream, sight: &Sight) {
    stream
        .send(serde_json::to_vec(sight).unwrap())
        .await
        .unwrap();
}

async fn recv(stream: &mut adroit_link::Stream) -> Vec<WorkChange> {
    let message = tokio::time::timeout(Duration::from_secs(10), stream.recv())
        .await
        .expect("the work stream said nothing")
        .unwrap()
        .expect("the work stream ended");
    let WorkMessage::Patch { changes } = serde_json::from_slice(&message).unwrap();
    changes
}

fn added(contributions: Vec<Contribution>) -> WorkChange {
    WorkChange::Added {
        extension: "me.fake".into(),
        subject: Subject::Machine,
        contributions,
    }
}

#[tokio::test]
async fn a_window_is_shown_what_extensions_add_to_what_it_looks_at_until_it_looks_away() {
    let dir = tempfile::tempdir().unwrap();
    let connection = start(dir.path()).await;
    let mut stream = connection.open("work").unwrap();
    let desktop = Sight {
        subjects: [Subject::Machine].into(),
        client: Some(ClientKind::new("desktop")),
        ..Sight::default()
    };

    look(&mut stream, &desktop).await;

    let load = vec![Contribution::Status {
        id: "load".into(),
        title: Some("Load".into()),
        text: "busy".into(),
        level: None,
        tone: None,
    }];
    assert_eq!(recv(&mut stream).await, vec![added(load)]);

    look(&mut stream, &Sight::default()).await;

    assert_eq!(recv(&mut stream).await, vec![added(vec![])]);
}

#[tokio::test]
async fn a_window_is_not_shown_what_is_not_for_its_kind() {
    let dir = tempfile::tempdir().unwrap();
    let connection = start(dir.path()).await;
    let mut web = connection.open("work").unwrap();
    let mut desktop = connection.open("work").unwrap();
    let looking = |kind: &str| Sight {
        subjects: [Subject::Machine].into(),
        client: Some(ClientKind::new(kind)),
        ..Sight::default()
    };

    look(&mut web, &looking("web")).await;
    look(&mut desktop, &looking("desktop")).await;

    assert_eq!(recv(&mut desktop).await.len(), 1);
    let nothing = tokio::time::timeout(Duration::from_millis(500), web.recv()).await;
    assert!(nothing.is_err(), "the web window was told {nothing:?}");
}

async fn command(connection: &Connection, id: &str) -> CommandReply {
    let mut stream = connection.open("command").unwrap();
    let asked = CommandRequest {
        extension: "me.fake".into(),
        id: id.into(),
        subject: Subject::Machine,
    };
    stream
        .send(serde_json::to_vec(&asked).unwrap())
        .await
        .unwrap();
    let reply = tokio::time::timeout(Duration::from_secs(10), stream.recv())
        .await
        .expect("the command stream said nothing")
        .unwrap()
        .expect("the command stream ended");
    serde_json::from_slice(&reply).unwrap()
}

#[tokio::test]
async fn a_window_runs_a_command_an_extension_declares_and_is_told_how_it_went() {
    let dir = tempfile::tempdir().unwrap();
    let connection = start(dir.path()).await;

    let ran = command(&connection, "refresh").await;
    let unknown = command(&connection, "delete").await;

    assert_eq!(
        ran,
        CommandReply::Done {
            message: Some("ran refresh".into())
        }
    );
    assert!(matches!(unknown, CommandReply::Refused { .. }));
}
