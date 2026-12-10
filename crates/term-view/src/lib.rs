//! Felis owns the screen; Adroit only turns its shadow into presentation.

mod colors;
mod font;
mod images;
mod input;
mod surface;
#[cfg(target_arch = "wasm32")]
mod wasm;
pub use colors::Palette;
pub use input::{input_frame, scroll_frame};
pub use surface::{Surface, Update};

use felis_protocol::frame::{self, FrameError, HEADER_LEN};

struct Frames {
    buffer: Vec<u8>,
}

impl Default for Frames {
    fn default() -> Self {
        Self {
            buffer: Vec::with_capacity(HEADER_LEN),
        }
    }
}

impl Frames {
    fn push(&mut self, mut bytes: &[u8]) -> Result<Vec<(u16, Vec<u8>)>, FrameError> {
        let mut frames = Vec::new();
        loop {
            match frame::decode(&self.buffer) {
                Ok((frame, _)) => {
                    frames.push((frame.kind, frame.body.to_vec()));
                    self.buffer.clear();
                }
                Err(FrameError::Incomplete { need }) if !bytes.is_empty() => {
                    let take = need.min(bytes.len());
                    self.buffer.reserve_exact(take);
                    self.buffer.extend_from_slice(&bytes[..take]);
                    bytes = &bytes[take..];
                }
                Err(FrameError::Incomplete { .. }) => return Ok(frames),
                Err(error) => return Err(error),
            }
        }
    }

    fn finish(&self) -> Result<(), FrameError> {
        if self.buffer.is_empty() {
            Ok(())
        } else {
            frame::decode(&self.buffer).map(|_| ())
        }
    }
}

#[cfg(test)]
mod tests {
    use felis_protocol::frame::{Frame, FrameError, HEADER_LEN};

    use super::*;

    #[test]
    fn a_frame_can_arrive_at_every_byte_boundary_without_becoming_two_frames() {
        let first = Frame {
            kind: 123,
            body: b"one",
        }
        .encode()
        .unwrap();
        let second = Frame {
            kind: 124,
            body: b"two",
        }
        .encode()
        .unwrap();
        let bytes = [first, second].concat();
        for at in 0..=bytes.len() {
            let mut frames = Frames::default();
            let mut read = frames.push(&bytes[..at]).unwrap();
            read.extend(frames.push(&bytes[at..]).unwrap());
            assert_eq!(
                read,
                vec![(123, b"one".to_vec()), (124, b"two".to_vec())],
                "split at {at}"
            );
            assert!(frames.finish().is_ok());
        }
    }

    #[test]
    fn an_advertised_oversized_frame_is_refused_before_reserving_its_body() {
        let mut frames = Frames::default();
        let mut header = Vec::from(u32::MAX.to_le_bytes());
        header.extend_from_slice(&2u16.to_le_bytes());
        assert!(matches!(
            frames.push(&header),
            Err(FrameError::BodyTooLarge { .. })
        ));
        assert!(frames.buffer.capacity() <= HEADER_LEN);
    }

    #[test]
    fn a_partial_final_frame_is_an_error_rather_than_a_blank_terminal() {
        let mut frames = Frames::default();
        frames.push(&[2, 0]).unwrap();
        assert!(matches!(
            frames.finish(),
            Err(FrameError::Incomplete { .. })
        ));
    }
}

#[cfg(test)]
mod shadow_tests {
    use super::*;
    use felis_client_core::grid::{
        AttrFlags, Attributes, Cell, Color, Grapheme, RowEncode, StyleTable, encode_row,
    };
    use felis_protocol::{
        RowPayload,
        codec::{self, WireCodec},
        messages::GridMsg,
    };
    use std::num::NonZeroU32;

    fn framed(message: &impl WireCodec) -> Vec<u8> {
        frame::Frame {
            kind: GridMsg::KIND.as_u16(),
            body: &codec::encode(message),
        }
        .encode()
        .unwrap()
    }

    fn row(index: u16, cells: &[Cell], styles: &StyleTable, continued: bool) -> Vec<u8> {
        framed(&GridMsg::RowDelta {
            rows: vec![(
                index,
                RowPayload(
                    encode_row(
                        RowEncode {
                            cells,
                            pad_to: 8,
                            sized_cells: &[],
                            soft_wrap_continued: continued,
                        },
                        styles,
                    )
                    .unwrap(),
                ),
            )],
        })
    }

    #[test]
    fn the_felis_shadow_preserves_wide_cells_clusters_styles_and_wrap_boundaries() {
        let mut screen = Surface::new(2, 8).unwrap();
        let mut styles = StyleTable::default();
        let bold = styles.intern(Attributes {
            fg: Color::Rgb(255, 40, 20),
            flags: AttrFlags::BOLD,
            ..Attributes::default()
        });
        let cells = [
            Cell {
                grapheme: Grapheme::Ascii(b'A'),
                style: bold,
                ..Cell::default()
            },
            Cell {
                grapheme: Grapheme::Char('日'),
                ..Cell::default()
            },
            Cell {
                grapheme: Grapheme::Spacer,
                ..Cell::default()
            },
            Cell {
                grapheme: Grapheme::Cluster(NonZeroU32::new(1).unwrap()),
                ..Cell::default()
            },
        ];
        screen
            .push(&framed(&GridMsg::Cluster {
                id: 1,
                text: "e\u{301}".into(),
            }))
            .unwrap();
        screen.push(&row(0, &cells, &styles, false)).unwrap();
        screen.push(&row(1, &[], &styles, true)).unwrap();
        let update = screen.take_update().unwrap();
        assert_eq!((update.rows, update.cols), (2, 8));
        assert_eq!(
            update.lines[0]
                .runs
                .iter()
                .map(|run| run.text.as_str())
                .collect::<String>(),
            "A日e\u{301}    "
        );
        assert_eq!(
            update.lines[0]
                .runs
                .iter()
                .map(|run| run.width)
                .sum::<u16>(),
            8
        );
        assert_eq!(update.lines[0].runs[0].style.fg, "#ff2814");
        assert!(update.lines[0].runs[0].style.bold);
        assert_eq!(update.lines[0].runs[1].width, 2);
        assert!(update.lines[0].runs[1].wide);
        assert!(update.lines[1].continued);
        assert!(screen.take_update().unwrap().lines.is_empty());
        screen.push(&row(1, &cells, &styles, false)).unwrap();
        let update = screen.take_update().unwrap();
        assert_eq!(update.lines.len(), 1);
        assert_eq!(update.lines[0].row, 1);
    }

    #[test]
    fn unused_end_cells_are_distinct_from_real_spaces_at_a_wide_wrap() {
        let mut screen = Surface::new(2, 8).unwrap();
        let cells: Vec<Cell> = b"native "
            .iter()
            .map(|&byte| Cell {
                grapheme: Grapheme::Ascii(byte),
                ..Cell::default()
            })
            .collect();
        screen
            .push(&row(0, &cells, &StyleTable::default(), false))
            .unwrap();
        let update = screen.take_update().unwrap();
        assert_eq!(update.lines[0].padding, 1);
        assert_eq!(
            update.lines[0]
                .runs
                .iter()
                .map(|run| run.text.as_str())
                .collect::<String>(),
            "native  "
        );
    }

    #[test]
    fn a_theme_draws_the_whole_screen_again_in_its_colours_and_outlasts_a_rehydrate() {
        let mut screen = Surface::new(2, 8).unwrap();
        screen.take_update().unwrap();
        let mut palette: [String; 16] = std::array::from_fn(|_| "#000000".to_string());
        palette[1] = "#ff0000".into();
        screen
            .theme(Palette {
                palette,
                foreground: "#202020".into(),
                background: "#fafafa".into(),
            })
            .unwrap();
        let update = screen.take_update().unwrap();
        assert_eq!(update.background, "#fafafa");
        assert_eq!(update.lines.len(), 2, "every line is drawn again");

        screen.push(&framed(&GridMsg::RehydrateBegin)).unwrap();
        screen.push(&framed(&GridMsg::RehydrateEnd)).unwrap();
        assert_eq!(screen.take_update().unwrap().background, "#fafafa");
    }

    #[test]
    fn a_theme_missing_a_colour_is_refused() {
        let mut screen = Surface::new(2, 8).unwrap();
        let palette: [String; 16] = std::array::from_fn(|_| "#00000".to_string());
        assert!(
            screen
                .theme(Palette {
                    palette,
                    foreground: "#202020".into(),
                    background: "#fafafa".into(),
                })
                .is_err()
        );
    }

    #[test]
    fn a_rehydrate_burst_becomes_visible_together_after_its_end_marker() {
        let mut screen = Surface::new(2, 8).unwrap();
        screen.push(&framed(&GridMsg::RehydrateBegin)).unwrap();
        screen
            .push(&row(0, &[], &StyleTable::default(), false))
            .unwrap();
        assert!(screen.take_update().unwrap().lines.is_empty());
        screen.push(&framed(&GridMsg::RehydrateEnd)).unwrap();
        assert_eq!(screen.take_update().unwrap().lines.len(), 2);
    }

    #[test]
    fn a_malformed_row_invalidates_the_attachment_instead_of_publishing_partial_state() {
        let mut screen = Surface::new(2, 8).unwrap();
        assert!(
            screen
                .push(&framed(&GridMsg::RowDelta {
                    rows: vec![(u16::MAX, RowPayload(vec![]))]
                }))
                .is_err()
        );
        assert!(screen.take_update().is_err());
    }

    #[test]
    fn initial_geometry_is_admitted_before_a_shadow_is_allocated() {
        assert!(Surface::new(0, 80).is_err());
        assert!(Surface::new(u16::MAX, u16::MAX).is_err());
    }

    #[test]
    fn mouse_reporting_tracks_the_native_program_mode_without_needing_row_damage() {
        use felis_protocol::messages::{ModifyOtherKeys, MouseProtocol};
        let mut screen = Surface::new(2, 8).unwrap();
        assert!(!screen.take_update().unwrap().mouse);
        for protocol in [MouseProtocol::ButtonAndDrag, MouseProtocol::Off] {
            screen
                .push(&framed(&GridMsg::ModeFlags {
                    bracketed_paste: false,
                    alt_screen: false,
                    mouse_protocol: protocol,
                    application_cursor: false,
                    modify_other_keys: ModifyOtherKeys::Off,
                    application_keypad: false,
                    win32_input_mode: false,
                    reverse_video: false,
                }))
                .unwrap();
            let update = screen.take_update().unwrap();
            assert_eq!(update.mouse, protocol != MouseProtocol::Off);
            assert!(update.lines.is_empty());
        }
    }

    #[test]
    fn viewport_metadata_follows_the_hosts_effective_scroll_position() {
        let mut screen = Surface::new(2, 8).unwrap();
        let update = screen.take_update().unwrap();
        assert_eq!((update.viewport.offset, update.viewport.max), (0, 2));
        screen
            .push(&framed(&GridMsg::ViewportState {
                lines_from_bottom: 7,
                max: 1024,
                anchor: None,
            }))
            .unwrap();
        let update = screen.take_update().unwrap();
        assert_eq!((update.viewport.offset, update.viewport.max), (7, 1024));
        assert!(update.lines.is_empty());
    }
}

#[cfg(test)]
mod font_tests {
    #[test]
    fn glyphs_present_in_every_baseline_font_style_can_share_a_run() {
        for character in ['a', 'é', '→', '✓', '─', '\u{e0b0}', '\u{f0001}'] {
            assert!(!crate::font::apart(character), "{character}");
        }
        for character in ['日', 'ｱ', '※', '①', '★', '⎿', '█'] {
            assert!(crate::font::apart(character), "{character}");
        }
    }
}
