use felis_protocol::codec;
use felis_protocol::frame;
use felis_protocol::messages::{InputMsg, Key, KeyEventKind, KeyMods, NamedKey};

fn decoded(json: serde_json::Value) -> InputMsg {
    let bytes = adroit_term_view::input_frame(&json.to_string()).unwrap();
    let (frame, used) = frame::decode(&bytes).unwrap();
    assert_eq!(used, bytes.len());
    assert_eq!(frame.kind, 1);
    codec::decode(frame.body).unwrap()
}

#[test]
fn physical_keys_reach_felis_with_modifiers_and_release_intact() {
    let input = decoded(serde_json::json!({
        "type": "key", "event": {
            "key": {"key": "named", "named": {"name": "arrow_up"}},
            "text": null, "mods": 5, "kind": "release", "location": "standard"
        }
    }));
    let InputMsg::Key(event) = input else {
        panic!("expected a key event")
    };
    assert_eq!(event.key, Key::Named(NamedKey::ArrowUp));
    assert_eq!(event.mods, KeyMods::CTRL | KeyMods::ALT);
    assert_eq!(event.kind, KeyEventKind::Release);
}

#[test]
fn committed_text_and_paste_keep_their_distinct_felis_operations() {
    assert_eq!(
        decoded(serde_json::json!({"type":"key_bytes","bytes":"5pel5pys6Kqe"})),
        InputMsg::KeyBytes("日本語".as_bytes().to_vec())
    );
    assert_eq!(
        decoded(serde_json::json!({"type":"paste","bytes":"5pel5pys6Kqe"})),
        InputMsg::Paste("日本語".as_bytes().to_vec())
    );
    assert_eq!(
        decoded(serde_json::json!({"type":"key_bytes","bytes":""})),
        InputMsg::KeyBytes(Vec::new())
    );
}

#[test]
fn geometry_includes_pixels_and_the_host_owns_its_clamping() {
    let input = decoded(
        serde_json::json!({"type":"resize","dims":{"rows":40,"cols":120,"pixel_w":960,"pixel_h":800}}),
    );
    let InputMsg::Resize { dims } = input else {
        panic!("expected geometry")
    };
    assert_eq!(
        (dims.rows, dims.cols, dims.pixel_w, dims.pixel_h),
        (40, 120, 960, 800)
    );
}

#[test]
fn invalid_keys_and_operations_never_become_input_frames() {
    for value in [
        serde_json::json!({"type":"attach","id":"another terminal"}),
        serde_json::json!({"type":"paste","bytes":"not base64!"}),
        serde_json::json!({"type":"key","event":{"key":{"key":"named","named":{"name":"f","index":0}},"text":null,"mods":0,"kind":"press","location":"standard"}}),
        serde_json::json!({"type":"key","event":{"key":{"key":"other"},"text":null,"mods":255,"kind":"press","location":"standard"}}),
    ] {
        assert!(
            adroit_term_view::input_frame(&value.to_string()).is_err(),
            "{value}"
        );
    }
}

#[test]
fn mouse_modifiers_and_one_based_coordinates_follow_the_borrowed_protocol() {
    use felis_protocol::messages::{InputMods, MouseAction, MouseButton};
    let input = decoded(serde_json::json!({"type":"mouse","event":{
        "button":"left","action":"drag","mods":6,"x":3,"y":4,"px":20,"py":62
    }}));
    let InputMsg::Mouse(event) = input else {
        panic!("expected mouse input")
    };
    assert_eq!(event.button, Some(MouseButton::Left));
    assert_eq!(event.action, MouseAction::Drag);
    assert_eq!(event.mods, InputMods::ALT | InputMods::CTRL);
    assert_eq!((event.x, event.y, event.px, event.py), (3, 4, 20, 62));
    let release = decoded(serde_json::json!({"type":"mouse","event":{
        "button":"right","action":"release","mods":0,"x":3,"y":4,"px":20,"py":62
    }}));
    let InputMsg::Mouse(release) = release else {
        panic!("expected mouse release")
    };
    assert_eq!(release.button, Some(MouseButton::Right));
    assert_eq!(release.action, MouseAction::Release);
}

#[test]
fn relative_viewport_steps_keep_their_signed_native_operation() {
    for rows in [3, -3, 0, i32::MIN, i32::MAX] {
        let bytes = adroit_term_view::scroll_frame(rows).unwrap();
        let (frame, used) = frame::decode(&bytes).unwrap();
        assert_eq!(used, bytes.len());
        assert_eq!(frame.kind, 1);
        let input: InputMsg = codec::decode(frame.body).unwrap();
        assert_eq!(input, InputMsg::ViewportStep { rows });
    }
}

#[test]
fn oversized_pastes_are_refused_before_they_reach_the_link() {
    use base64::Engine as _;
    let bytes = vec![b'x'; felis_protocol::messages::MAX_PASTE_BYTES + 1];
    let json = serde_json::json!({"type":"paste","bytes":base64::engine::general_purpose::STANDARD.encode(bytes)});
    assert!(adroit_term_view::input_frame(&json.to_string()).is_err());
}
