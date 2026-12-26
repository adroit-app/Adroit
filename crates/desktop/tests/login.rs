use std::path::{Path, PathBuf};

use adroit_desktop::{set_starts_at_login, start_server, starts_at_login};
use tokio::net::UnixListener;
use tokio::process::Command;

/// A stand-in for the `adroit` program, saying `status` of the service.
struct Fake {
    dir: tempfile::TempDir,
    status: &'static str,
}

const RUNS_FROM_LOGIN: &str = r#"{"written":true,"running":true,"login":true}"#;
const RUNS_UNTIL_LOGOUT: &str = r#"{"written":true,"running":true,"login":false}"#;
const KEPT_FROM_LOGIN: &str = r#"{"written":true,"running":false,"login":false}"#;
const NOT_WRITTEN: &str = r#"{"written":false,"running":false,"login":false}"#;

impl Fake {
    fn saying(status: &'static str) -> Self {
        Self {
            dir: tempfile::tempdir().unwrap(),
            status,
        }
    }

    fn command(&self) -> Command {
        let mut program =
            Command::new(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fake-service.pl"));
        program
            .env("FAKE_SERVICE_RECORD", self.record())
            .env("FAKE_SERVICE_STATUS", self.status);
        program
    }

    fn record(&self) -> PathBuf {
        self.dir.path().join("record")
    }

    /// What it was asked to change.
    fn changes(&self) -> Vec<String> {
        std::fs::read_to_string(self.record())
            .unwrap_or_default()
            .lines()
            .filter(|line| !line.starts_with("service status"))
            .map(String::from)
            .collect()
    }
}

#[tokio::test]
async fn the_service_says_whether_it_starts_at_login() {
    for (status, expected) in [
        (RUNS_FROM_LOGIN, true),
        (RUNS_UNTIL_LOGOUT, false),
        (NOT_WRITTEN, false),
    ] {
        let fake = Fake::saying(status);
        assert_eq!(starts_at_login(|| fake.command()).await, Ok(expected));
    }
}

#[tokio::test]
async fn a_written_service_is_only_told_whether_to_start_at_login() {
    for (status, on, expected) in [
        (RUNS_FROM_LOGIN, false, "service login off"),
        (RUNS_UNTIL_LOGOUT, true, "service login on"),
    ] {
        let fake = Fake::saying(status);
        let state = tempfile::tempdir().unwrap();
        set_starts_at_login(|| fake.command(), state.path(), on)
            .await
            .unwrap();
        assert_eq!(fake.changes(), [expected]);
    }
}

#[tokio::test]
async fn a_service_is_not_made_beside_a_server_run_in_a_terminal() {
    let fake = Fake::saying(NOT_WRITTEN);
    let state = tempfile::tempdir().unwrap();
    let _listening =
        UnixListener::bind(state.path().join(adroit_link::local::SOCKET_FILE)).unwrap();

    let why = set_starts_at_login(|| fake.command(), state.path(), true)
        .await
        .unwrap_err();

    assert!(why.contains("terminal"), "{why}");
    assert!(fake.changes().is_empty());
}

#[tokio::test]
async fn a_service_is_made_when_none_is_written_and_no_server_runs() {
    let fake = Fake::saying(NOT_WRITTEN);
    let state = tempfile::tempdir().unwrap();
    set_starts_at_login(|| fake.command(), state.path(), true)
        .await
        .unwrap();
    assert_eq!(fake.changes(), ["service enable"]);
}

#[tokio::test]
async fn starting_the_server_keeps_it_from_login_where_the_user_turned_that_off() {
    for (status, expected) in [
        (KEPT_FROM_LOGIN, vec!["service enable", "service login off"]),
        (NOT_WRITTEN, vec!["service enable"]),
    ] {
        let fake = Fake::saying(status);
        start_server(|| fake.command()).await.unwrap();
        assert_eq!(fake.changes(), expected);
    }
}
