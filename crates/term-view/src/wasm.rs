//! The worker calls the same shadow as the native tests.

use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub fn input(json: &str) -> Result<Vec<u8>, JsValue> {
    crate::input_frame(json).map_err(|error| JsValue::from_str(&error))
}

#[wasm_bindgen]
pub fn scroll(rows: i32) -> Result<Vec<u8>, JsValue> {
    crate::scroll_frame(rows).map_err(|error| JsValue::from_str(&error))
}

#[wasm_bindgen]
pub struct Terminal {
    screen: crate::Surface,
}

#[wasm_bindgen]
impl Terminal {
    #[wasm_bindgen(constructor)]
    pub fn new(rows: u16, cols: u16) -> Result<Terminal, JsValue> {
        Ok(Self {
            screen: crate::Surface::new(rows, cols).map_err(|error| JsValue::from_str(&error))?,
        })
    }

    pub fn metrics(&mut self, width: f32, height: f32) -> Result<(), JsValue> {
        self.screen
            .metrics(width, height)
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn theme(&mut self, json: &str) -> Result<(), JsValue> {
        let palette =
            serde_json::from_str(json).map_err(|error| JsValue::from_str(&error.to_string()))?;
        self.screen
            .theme(palette)
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn feed(&mut self, bytes: &[u8]) -> Result<(), JsValue> {
        self.screen
            .push(bytes)
            .map_err(|error| JsValue::from_str(&error))
    }

    pub fn update(&mut self) -> Result<String, JsValue> {
        let update = self
            .screen
            .take_update()
            .map_err(|error| JsValue::from_str(&error))?;
        serde_json::to_string(&update).map_err(|error| JsValue::from_str(&error.to_string()))
    }

    pub fn finish(&self) -> Result<(), JsValue> {
        self.screen
            .finish()
            .map_err(|error| JsValue::from_str(&error))
    }
}
