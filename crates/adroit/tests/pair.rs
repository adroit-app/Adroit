//! Pairing a device from the command line, as this machine's user does.

use std::io::{BufRead, BufReader, Write};
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use adroit_link::{Identity, PairingCode, byte_stream, connect, local, pair};
use tokio::net::TcpStream;

struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn command(args: &[&str]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_adroit"));
    command.args(args);
    command
}

async fn wait_for(path: &Path) {
    for _ in 0..250 {
        if path.exists() {
            return;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    panic!("{} never appeared", path.display());
}

#[tokio::test]
async fn the_user_pairs_a_device_by_typing_the_code_it_shows() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let state_arg = state.to_str().unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();
    let listen = format!("127.0.0.1:{port}");
    let _server = Running(
        command(&[
            "serve",
            "--state",
            state_arg,
            "--listen",
            &listen,
            "--no-listen-web",
        ])
        .spawn()
        .unwrap(),
    );
    wait_for(&state.join(local::SOCKET_FILE)).await;
    let server = local::server_in(&state).unwrap();
    let mut pairing = Running(
        command(&["pair", "--state", state_arg])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap(),
    );
    let mut said = BufReader::new(pairing.0.stdout.take().unwrap()).lines();
    assert!(said.next().unwrap().unwrap().contains("open"));

    let device = Identity::generate();
    let code = PairingCode::generate();
    let asking = {
        let (device, code, listen) = (device.clone(), code.clone(), listen.clone());
        tokio::spawn(async move {
            let (read, write) = byte_stream(TcpStream::connect(listen).await.unwrap());
            pair(read, write, &device, "phone", &code, || {}).await
        })
    };
    let prompt = tokio::task::spawn_blocking(move || {
        let line = said.next().unwrap().unwrap();
        (line, said)
    })
    .await
    .unwrap();
    assert!(prompt.0.contains("phone"), "{}", prompt.0);
    writeln!(pairing.0.stdin.as_mut().unwrap(), "{code}").unwrap();

    assert_eq!(asking.await.unwrap().unwrap(), server);
    assert!(pairing.0.wait().unwrap().success());
    let (read, write) = byte_stream(TcpStream::connect(&listen).await.unwrap());
    connect(read, write, &device, server).await.unwrap();
    let devices = command(&["devices", "--state", state_arg])
        .output()
        .unwrap();
    let devices = String::from_utf8(devices.stdout).unwrap();
    assert!(
        devices.contains(&device.fingerprint().to_string()),
        "{devices}"
    );
    assert!(devices.contains("phone"), "{devices}");

    let forgot = command(&[
        "forget",
        "--state",
        state_arg,
        &device.fingerprint().to_string(),
    ])
    .status()
    .unwrap();
    assert!(forgot.success());
    let (read, write) = byte_stream(TcpStream::connect(&listen).await.unwrap());
    assert!(connect(read, write, &device, server).await.is_err());
}

#[tokio::test]
async fn pairing_ends_with_an_error_once_its_time_is_up_with_no_device() {
    let dir = tempfile::tempdir().unwrap();
    let state = dir.path().join("state");
    let state_arg = state.to_str().unwrap();
    let _server = Running(
        command(&[
            "serve",
            "--state",
            state_arg,
            "--no-listen",
            "--no-listen-web",
        ])
        .spawn()
        .unwrap(),
    );
    wait_for(&state.join(local::SOCKET_FILE)).await;
    let mut operator = Running(
        command(&["pair", "--state", state_arg, "--minutes", "0"])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .unwrap(),
    );

    let mut status = None;
    for _ in 0..250 {
        status = operator.0.try_wait().unwrap();
        if status.is_some() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }

    assert!(!status.expect("pair ends").success());
}
