use std::path::Path;

use adroit_desktop::start_server;

fn fake() -> std::path::PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fake-service.pl")
}

#[tokio::test]
async fn the_server_is_started_as_the_user_s_service() {
    let dir = tempfile::tempdir().unwrap();
    let record = dir.path().join("record");

    start_server(|| {
        let mut program = tokio::process::Command::new(fake());
        program.env("FAKE_SERVICE_RECORD", &record);
        program
    })
    .await
    .unwrap();

    assert_eq!(
        std::fs::read_to_string(&record).unwrap().lines().last(),
        Some("service enable")
    );
}

#[tokio::test]
async fn a_service_that_did_not_start_says_why() {
    let dir = tempfile::tempdir().unwrap();

    let why = start_server(|| {
        let mut program = tokio::process::Command::new(fake());
        program
            .env("FAKE_SERVICE_RECORD", dir.path().join("record"))
            .env("FAKE_SERVICE_FAILS", "1");
        program
    })
    .await
    .unwrap_err();

    assert!(why.contains("launchctl refused the service"), "{why}");
}
