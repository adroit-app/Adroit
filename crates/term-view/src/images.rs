//! Presentation of the borrowed image mirror, never a second graphics parser.
use base64::{Engine, engine::general_purpose::STANDARD};
use felis_client_core::{ImageDraw, ImageLayout, ImageShadow, grid::ScreenBuffer};
use serde::Serialize;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Draw {
    image: u32,
    image_size: [u32; 2],
    src: [f32; 4],
    dst: [f32; 4],
}
impl From<&ImageDraw> for Draw {
    fn from(draw: &ImageDraw) -> Self {
        Self {
            image: draw.image_id.0,
            image_size: draw.image_size,
            src: draw.src,
            dst: draw.dst,
        }
    }
}
#[derive(Debug, Serialize)]
pub struct Texture {
    id: u32,
    width: u32,
    height: u32,
    png: String,
}
#[derive(Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Images {
    retained: Vec<u32>,
    textures: Vec<Texture>,
    under_bg: Vec<Draw>,
    under_text: Vec<Draw>,
    above_text: Vec<Draw>,
}
pub fn collect(
    images: &mut ImageShadow,
    layout: &mut ImageLayout,
    screen: &ScreenBuffer,
    cell: (f32, f32),
    viewport: u32,
) -> Result<Images, String> {
    images.layout_into(layout, screen, cell, viewport);
    let mut retained: Vec<_> = images.images().keys().map(|id| id.0).collect();
    retained.sort_unstable();
    let mut textures = Vec::new();
    let mut rgba = Vec::new();
    for id in images.take_dirty_images() {
        let Some(image) = images
            .image(id)
            .filter(|image| image.is_complete() && image.is_drawable())
        else {
            continue;
        };
        image.write_rgba8(&mut rgba);
        let mut png = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut png, image.width, image.height);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.set_compression(png::Compression::Fast);
            let mut writer = encoder.write_header().map_err(encoding)?;
            writer.write_image_data(&rgba).map_err(encoding)?;
            writer.finish().map_err(encoding)?;
        }
        textures.push(Texture {
            id: id.0,
            width: image.width,
            height: image.height,
            png: STANDARD.encode(png),
        });
    }
    Ok(Images {
        retained,
        textures,
        under_bg: layout.under_bg().iter().map(Draw::from).collect(),
        under_text: layout.under_text().iter().map(Draw::from).collect(),
        above_text: layout.above_text().iter().map(Draw::from).collect(),
    })
}
fn encoding(error: png::EncodingError) -> String {
    format!("the terminal image could not be encoded: {error}")
}
