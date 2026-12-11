use std::time::Duration;

use adroit_extension::{HostRequest, Link, PROTOCOL, request_line};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, Lines, duplex};
use tokio::process::Command;
use tokio::time::timeout;

/// The extension served on pipes, initialized, and the host's ends of them.
async fn served(home: &std::path::Path) -> (DuplexStream, Lines<BufReader<DuplexStream>>) {
    let (mut host, input) = duplex(1 << 20);
    let (output, from) = duplex(1 << 20);
    let mut told = BufReader::new(from).lines();
    let home = home.to_path_buf();
    host.write_all(&request_line(
        0,
        &HostRequest::Initialize {
            protocol: PROTOCOL.into(),
            settings: Default::default(),
        },
    ))
    .await
    .unwrap();
    tokio::spawn(async move {
        let (link, _) = Link::start(input, output).await.unwrap();
        adroit_nvim::serve::serve(link, move || {
            let mut command = Command::new("nvim");
            for kind in [
                "XDG_CONFIG_HOME",
                "XDG_DATA_HOME",
                "XDG_STATE_HOME",
                "XDG_CACHE_HOME",
            ] {
                command.env(kind, home.join(kind));
            }
            command
        })
        .await
        .unwrap();
    });
    told.next_line().await.unwrap().unwrap();
    (host, told)
}

async fn provide(host: &mut DuplexStream, id: u64, request: Value) {
    let line = json!({"jsonrpc": "2.0", "id": id, "method": "provide",
        "params": {"provider": "editor", "request": request}});
    host.write_all(format!("{line}\n").as_bytes())
        .await
        .unwrap();
}

/// What the extension tells until a message passes `wanted`.
async fn until(
    told: &mut Lines<BufReader<DuplexStream>>,
    wanted: impl Fn(&Value) -> bool,
) -> Value {
    timeout(Duration::from_secs(10), async {
        loop {
            let line = told.next_line().await.unwrap().expect("it runs");
            let message: Value = serde_json::from_str(&line).unwrap();
            if wanted(&message) {
                return message;
            }
        }
    })
    .await
    .expect("told in time")
}

#[tokio::test]
async fn a_window_opens_an_editor_types_in_it_and_closes_it_with_what_it_held() {
    let home = tempfile::tempdir().unwrap();
    let (mut host, mut told) = served(home.path()).await;

    provide(
        &mut host,
        1,
        json!({"op": "open", "editor": "e1", "text": "", "columns": 40, "rows": 5}),
    )
    .await;
    until(&mut told, |m| m["id"] == 1 && m["result"].is_null()).await;
    provide(
        &mut host,
        2,
        json!({"op": "keys", "editor": "e1", "keys": "hello"}),
    )
    .await;

    let draw = until(&mut told, |m| {
        m["method"] == "draw" && m["params"]["lines"][0]["text"] == "hello"
    })
    .await;
    assert_eq!(draw["params"]["editor"], "e1");
    assert_eq!(draw["params"]["mode"], "insert");
    provide(&mut host, 3, json!({"op": "close", "editor": "e1"})).await;
    let closed = until(&mut told, |m| m["id"] == 3).await;
    assert_eq!(closed["result"], json!({"text": "hello"}));
}

#[tokio::test]
async fn a_request_about_an_editor_that_is_not_open_is_refused() {
    let home = tempfile::tempdir().unwrap();
    let (mut host, mut told) = served(home.path()).await;

    provide(&mut host, 1, json!({"op": "text", "editor": "e9"})).await;

    let refused = until(&mut told, |m| m["id"] == 1).await;
    assert!(refused["error"]["message"].as_str().unwrap().contains("e9"));
}
