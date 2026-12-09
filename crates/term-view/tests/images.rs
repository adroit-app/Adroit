//! Images use the same native placement and pixel state as the terminal grid.
use adroit_term_view::Surface;
use base64::{Engine, engine::general_purpose::STANDARD};
use felis_protocol::{
    ImageId, PlacementId,
    codec::{self, WireCodec},
    frame::Frame,
    messages::{ImageFormat, ImageMsg, ImageTarget, RequestedExtent},
};
use std::io::Cursor;

fn send<T: WireCodec>(surface: &mut Surface, message: T) {
    let body = codec::encode(&message);
    let mut bytes = Vec::new();
    Frame {
        kind: T::KIND.as_u16(),
        body: &body,
    }
    .encode_to(&mut bytes)
    .unwrap();
    surface.push(&bytes).unwrap();
}
fn picture(surface: &mut Surface) {
    send(
        surface,
        ImageMsg::Header {
            id: ImageId(7),
            target: ImageTarget::New {
                width: 2,
                height: 1,
                format: ImageFormat::Rgba32,
                serial: Some(1),
            },
        },
    );
    send(
        surface,
        ImageMsg::Chunk {
            id: ImageId(7),
            bytes: vec![255, 0, 0, 255, 0, 255, 0, 128].into(),
        },
    );
    send(surface, ImageMsg::Complete { id: ImageId(7) });
}
fn place(surface: &mut Surface, id: u32, z_index: i32) {
    send(
        surface,
        ImageMsg::Placement {
            image_id: ImageId(7),
            placement_id: Some(PlacementId(id)),
            anchor_row: 2,
            anchor_col: 3,
            cols: 2,
            rows: 1,
            source: None,
            z_index,
            requested: Some(RequestedExtent { cols: 2, rows: 1 }),
            serial: Some(u64::from(id)),
        },
    );
}
#[test]
fn images_keep_native_layers_and_alpha_without_resending_pixels_for_text_redraws() {
    let mut surface = Surface::new(4, 8).unwrap();
    surface.metrics(8.0, 20.0).unwrap();
    picture(&mut surface);
    for (id, z) in [(1, i32::MIN), (2, -1), (3, 1)] {
        place(&mut surface, id, z);
    }
    let update = serde_json::to_value(surface.take_update().unwrap()).unwrap();
    let images = &update["images"];
    assert_eq!(images["retained"], serde_json::json!([7]));
    for layer in ["underBg", "underText", "aboveText"] {
        let draws = images[layer].as_array().unwrap();
        assert_eq!(draws.len(), 1);
        assert_eq!(draws[0]["image"], 7);
        assert_eq!(draws[0]["dst"][0], 16.0);
        assert_eq!(draws[0]["dst"][1], 20.0);
    }
    let textures = images["textures"].as_array().unwrap();
    assert_eq!(textures.len(), 1);
    let bytes = STANDARD
        .decode(textures[0]["png"].as_str().unwrap())
        .unwrap();
    let mut reader = png::Decoder::new(Cursor::new(bytes)).read_info().unwrap();
    let mut decoded = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut decoded).unwrap();
    assert_eq!(
        &decoded[..info.buffer_size()],
        &[255, 0, 0, 255, 0, 255, 0, 128]
    );
    let again = serde_json::to_value(surface.take_update().unwrap()).unwrap();
    assert_eq!(again["images"]["textures"], serde_json::json!([]));
    assert_eq!(again["images"]["aboveText"], images["aboveText"]);
    send(
        &mut surface,
        ImageMsg::PlacementRemoved {
            image_id: ImageId(7),
            placement_id: Some(PlacementId(3)),
        },
    );
    let removed = serde_json::to_value(surface.take_update().unwrap()).unwrap();
    assert_eq!(removed["images"]["aboveText"], serde_json::json!([]));
    assert_eq!(removed["images"]["retained"], serde_json::json!([7]));
    send(&mut surface, ImageMsg::Delete { id: ImageId(7) });
    let deleted = serde_json::to_value(surface.take_update().unwrap()).unwrap();
    assert_eq!(deleted["images"]["retained"], serde_json::json!([]));
    for layer in ["underBg", "underText", "aboveText"] {
        assert_eq!(deleted["images"][layer], serde_json::json!([]));
    }
}

#[test]
fn incomplete_retransfers_keep_old_pixels_and_rgb_images_gain_an_opaque_alpha_channel() {
    let mut surface = Surface::new(4, 8).unwrap();
    surface.metrics(8.0, 20.0).unwrap();
    picture(&mut surface);
    place(&mut surface, 1, 1);
    let original = serde_json::to_value(surface.take_update().unwrap()).unwrap();
    send(
        &mut surface,
        ImageMsg::Header {
            id: ImageId(7),
            target: ImageTarget::Frame {
                number: std::num::NonZeroU32::new(1).unwrap(),
            },
        },
    );
    send(
        &mut surface,
        ImageMsg::Chunk {
            id: ImageId(7),
            bytes: vec![0, 0, 255, 255].into(),
        },
    );
    let pending = serde_json::to_value(surface.take_update().unwrap()).unwrap();
    assert_eq!(pending["images"]["textures"], serde_json::json!([]));
    assert_eq!(
        pending["images"]["aboveText"],
        original["images"]["aboveText"]
    );
    send(
        &mut surface,
        ImageMsg::Chunk {
            id: ImageId(7),
            bytes: vec![255, 255, 0, 128].into(),
        },
    );
    send(&mut surface, ImageMsg::Complete { id: ImageId(7) });
    let completed = serde_json::to_value(surface.take_update().unwrap()).unwrap();
    assert_eq!(completed["images"]["textures"].as_array().unwrap().len(), 1);
    assert_ne!(
        completed["images"]["textures"][0]["png"],
        original["images"]["textures"][0]["png"]
    );
    send(
        &mut surface,
        ImageMsg::Header {
            id: ImageId(7),
            target: ImageTarget::New {
                width: 1,
                height: 1,
                format: ImageFormat::Rgb24,
                serial: Some(1),
            },
        },
    );
    let replacing = serde_json::to_value(surface.take_update().unwrap()).unwrap();
    assert_eq!(replacing["images"]["aboveText"], serde_json::json!([]));
    assert_eq!(replacing["images"]["retained"], serde_json::json!([7]));
    send(
        &mut surface,
        ImageMsg::Chunk {
            id: ImageId(7),
            bytes: vec![12, 34, 56].into(),
        },
    );
    send(&mut surface, ImageMsg::Complete { id: ImageId(7) });
    let rgb = serde_json::to_value(surface.take_update().unwrap()).unwrap();
    let bytes = STANDARD
        .decode(rgb["images"]["textures"][0]["png"].as_str().unwrap())
        .unwrap();
    let mut reader = png::Decoder::new(Cursor::new(bytes)).read_info().unwrap();
    let mut decoded = vec![0; reader.output_buffer_size().unwrap()];
    let info = reader.next_frame(&mut decoded).unwrap();
    assert_eq!(&decoded[..info.buffer_size()], &[12, 34, 56, 255]);
    assert_eq!(
        rgb["images"]["aboveText"][0]["imageSize"],
        serde_json::json!([1, 1])
    );
}
