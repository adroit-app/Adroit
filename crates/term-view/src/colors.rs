//! Native renderer color state, with Adroit's existing starting theme.
use felis_protocol::messages::{GridMsg, PaletteAction, ThemeAction};
use felis_render_core::palette::{BgAlpha, ResolvedTheme, Theme, ThemeState, linear_rgba_to_srgb8};
use std::collections::BTreeMap;

pub struct Colors(ThemeState);
impl Colors {
    pub fn new() -> Self {
        let palette = [
            [57, 59, 68],
            [201, 79, 109],
            [129, 178, 154],
            [219, 192, 116],
            [113, 156, 214],
            [157, 121, 214],
            [99, 205, 207],
            [223, 223, 224],
            [87, 88, 96],
            [209, 105, 131],
            [142, 186, 164],
            [224, 201, 137],
            [134, 171, 220],
            [186, 161, 226],
            [122, 213, 214],
            [228, 228, 229],
        ]
        .iter()
        .enumerate()
        .map(|(index, rgb)| (index as u8, hex(*rgb)))
        .collect::<BTreeMap<_, _>>();
        let theme = Theme::with_overrides(Some("#cdcecf"), Some("#192330")).with_palette(&palette);
        Self(ThemeState::new(&theme, BgAlpha::Opaque))
    }
    pub fn apply(&mut self, message: &GridMsg) -> bool {
        match message {
            GridMsg::ThemeColor { channel, action } => self.0.apply_channel_override(
                *channel,
                match action {
                    ThemeAction::Set { rgb } => Some(*rgb),
                    ThemeAction::Reset => None,
                },
            ),
            GridMsg::PaletteColor { index, action } => self.0.apply_palette_override(
                *index,
                match action {
                    PaletteAction::Set { rgb } => Some(*rgb),
                    PaletteAction::Reset => None,
                },
            ),
            GridMsg::PaletteResetAll => self.0.reset_palette_overrides(),
            GridMsg::RehydrateBegin => self.0.reset_session_colors(),
            _ => return false,
        }
        true
    }
    pub fn resolved(&self) -> &ResolvedTheme {
        self.0.resolved()
    }
    pub fn background(&self, reverse: bool) -> String {
        css(self.resolved().clear_color(reverse))
    }
}
pub fn css(linear: [f32; 4]) -> String {
    let [r, g, b, _] = linear_rgba_to_srgb8(linear);
    hex([r, g, b])
}
pub fn hex([r, g, b]: [u8; 3]) -> String {
    format!("#{r:02x}{g:02x}{b:02x}")
}
