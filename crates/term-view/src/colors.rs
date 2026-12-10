//! Native renderer color state, with Adroit's existing starting theme.
use felis_protocol::messages::{GridMsg, PaletteAction, ThemeAction};
use felis_render_core::palette::{
    BgAlpha, ResolvedTheme, Theme, ThemeState, linear_rgba_to_srgb8, parse_hex_color,
};
use std::collections::BTreeMap;

/// A theme's colours, `#rrggbb`: the sixteen, the text's and the ground's.
#[derive(Clone, Debug, serde::Deserialize)]
pub struct Palette {
    pub palette: [String; 16],
    pub foreground: String,
    pub background: String,
}

/// The colours in force: the theme's, under what the running program set.
pub struct Colors {
    state: ThemeState,
    base: Theme,
}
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
        let base = Theme::with_overrides(Some("#cdcecf"), Some("#192330")).with_palette(&palette);
        Self {
            state: ThemeState::new(&base, BgAlpha::Opaque),
            base,
        }
    }
    /// Forgets what the program set, keeping the theme.
    pub fn reset(&mut self) {
        self.state = ThemeState::new(&self.base, BgAlpha::Opaque);
    }
    /// Draws in `palette`, keeping what the program set over it.
    pub fn set(&mut self, palette: &Palette) -> Result<(), String> {
        let mut colours = [&palette.foreground, &palette.background]
            .into_iter()
            .chain(&palette.palette);
        if let Some(bad) = colours.find(|one| parse_hex_color(one).is_none()) {
            return Err(format!("{bad} is not a colour"));
        }
        let indexed = palette
            .palette
            .iter()
            .enumerate()
            .map(|(index, colour)| (index as u8, colour.clone()))
            .collect::<BTreeMap<_, _>>();
        self.base = Theme::with_overrides(Some(&palette.foreground), Some(&palette.background))
            .with_palette(&indexed);
        self.state.set_theme(&self.base);
        Ok(())
    }
    pub fn apply(&mut self, message: &GridMsg) -> bool {
        match message {
            GridMsg::ThemeColor { channel, action } => self.state.apply_channel_override(
                *channel,
                match action {
                    ThemeAction::Set { rgb } => Some(*rgb),
                    ThemeAction::Reset => None,
                },
            ),
            GridMsg::PaletteColor { index, action } => self.state.apply_palette_override(
                *index,
                match action {
                    PaletteAction::Set { rgb } => Some(*rgb),
                    PaletteAction::Reset => None,
                },
            ),
            GridMsg::PaletteResetAll => self.state.reset_palette_overrides(),
            GridMsg::RehydrateBegin => self.state.reset_session_colors(),
            _ => return false,
        }
        true
    }
    pub fn resolved(&self) -> &ResolvedTheme {
        self.state.resolved()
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
