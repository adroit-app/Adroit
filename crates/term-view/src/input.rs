//! Input is encoded by felis, including its own operation limits.

use felis_client_core::json::InputJson;
use felis_protocol::codec::{self, WireCodec};
use felis_protocol::frame::Frame;
use felis_protocol::messages::InputMsg;

pub fn input_frame(json: &str) -> Result<Vec<u8>, String> {
    let dto: InputJson = serde_json::from_str(json).map_err(|error| error.to_string())?;
    let input = InputMsg::try_from(dto).map_err(|error| error.to_string())?;
    framed(input)
}

pub fn scroll_frame(rows: i32) -> Result<Vec<u8>, String> {
    framed(InputMsg::ViewportStep { rows })
}

fn framed(input: InputMsg) -> Result<Vec<u8>, String> {
    input.validate().map_err(|error| error.to_string())?;
    Frame {
        kind: InputMsg::KIND.as_u16(),
        body: &codec::encode(&input),
    }
    .encode()
    .map_err(|error| error.to_string())
}
