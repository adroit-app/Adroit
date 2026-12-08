//! Browser interactions are checked against the native felis input encoder.
use base64::Engine as _;
use serde_json::{Value, json};

#[test]
fn browser_input_vectors_match_native_felis_frames() {
    let key = |text: &str, mods: u8, release: bool| {
        json!({
            "type":"key", "event": {
                "key":{"key":"character","text":text},
                "text": if release || mods & 1 != 0 { None } else { Some(text) },
                "mods":mods,"kind":if release {"release"} else {"press"},
                "location":"standard", "base_layout":text
            }
        })
    };
    let inputs = [
        (
            "release_backspace",
            json!({"type":"key","event":{"key":{"key":"named","named":{"name":"backspace"}},"text":null,"mods":0,"kind":"release","location":"standard"}}),
        ),
        (
            "release_delete",
            json!({"type":"key","event":{"key":{"key":"named","named":{"name":"delete"}},"text":null,"mods":0,"kind":"release","location":"standard"}}),
        ),
        (
            "backspace",
            json!({"type":"key","event":{"key":{"key":"named","named":{"name":"backspace"}},"text":null,"mods":0,"kind":"press","location":"standard"}}),
        ),
        (
            "delete",
            json!({"type":"key","event":{"key":{"key":"named","named":{"name":"delete"}},"text":null,"mods":0,"kind":"press","location":"standard"}}),
        ),
        ("key_a", key("a", 0, false)),
        ("release_a", key("a", 0, true)),
        ("control_c", key("c", 1, false)),
        ("release_control_c", key("c", 1, true)),
        ("ime", json!({"type":"key_bytes","bytes":"5pel5pys6Kqe"})),
        (
            "paste",
            json!({"type":"paste","bytes":base64::engine::general_purpose::STANDARD.encode("paste 日本語\nline2")}),
        ),
        ("next_frame", json!({"type":"next_grid_frame"})),
        ("focus_true", json!({"type":"focus_change","focused":true})),
        (
            "focus_false",
            json!({"type":"focus_change","focused":false}),
        ),
    ];
    let vectors: serde_json::Map<String, Value> = inputs
        .into_iter()
        .map(|(name, input)| {
            let frame = adroit_term_view::input_frame(&input.to_string()).unwrap();
            (
                name.into(),
                Value::String(base64::engine::general_purpose::STANDARD.encode(frame)),
            )
        })
        .collect();
    let expected = Value::Object(vectors);
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/term/fixtures/input.json");
    if std::env::var_os("ADROIT_TERM_WRITE_FIXTURES").is_some() {
        std::fs::write(
            &path,
            format!("{}\n", serde_json::to_string_pretty(&expected).unwrap()),
        )
        .unwrap();
    }
    let saved: Value = serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap();
    assert_eq!(saved, expected);
}
