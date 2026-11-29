//! The window's icons. Which one each action is shown with, wherever it
//! appears, is told in `crate::actions`; how they are drawn is the window's.
//!
//! They are Tabler Icons 3.49.0, outline style, copied unchanged into
//! `icons/tabler/` with Tabler's MIT license beside them.

pub use adroit_protocol::icons::Icon;

include!(concat!(env!("OUT_DIR"), "/icons.rs"));

/// What an icon looks like.
pub trait Svg {
    /// The icon as Tabler ships it.
    fn svg(self) -> &'static str;
}

impl Svg for Icon {
    fn svg(self) -> &'static str {
        SVGS.iter()
            .find(|(name, _)| *name == self.name())
            .map(|(_, svg)| *svg)
            .unwrap_or_default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_icon_is_a_tabler_outline_svg_drawn_in_the_text_s_colour() {
        for icon in Icon::ALL {
            let svg = icon.svg();
            assert!(svg.contains("viewBox=\"0 0 24 24\""), "{}", icon.name());
            assert!(svg.contains("stroke=\"currentColor\""), "{}", icon.name());
            assert!(svg.contains("fill=\"none\""), "{}", icon.name());
        }
    }
}
