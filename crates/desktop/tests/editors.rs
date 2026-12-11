use std::path::Path;

use adroit_desktop::editors::{NVIM, start};
use serde_json::json;

#[tokio::test]
async fn the_app_asks_adroit_nvim_run_from_the_program_as_an_editor() {
    let program = Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fake-program.pl");
    let host = start(&program).unwrap();

    let answer = host
        .provide(NVIM, "editor", json!({"op": "text", "editor": "e1"}))
        .await
        .unwrap();

    assert_eq!(
        answer,
        json!({"args": ["extension", "nvim"], "asked": {"op": "text", "editor": "e1"}})
    );
    host.shutdown().await;
}
