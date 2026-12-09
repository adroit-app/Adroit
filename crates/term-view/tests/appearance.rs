//! Program color changes redraw existing cells without another row delta.
use adroit_term_view::Surface;
use felis_grid::{Grid, RowEncode, encode_row};
use felis_protocol::{
    RowPayload,
    codec::{self, WireCodec},
    frame::Frame,
    messages::{CursorStyle, GridMsg, PaletteAction, ThemeAction, ThemeChannel},
};
use serde_json::{Value, json};
fn send(surface: &mut Surface, message: GridMsg) {
    let body = codec::encode(&message);
    let mut wire = Vec::new();
    Frame {
        kind: GridMsg::KIND.as_u16(),
        body: &body,
    }
    .encode_to(&mut wire)
    .unwrap();
    surface.push(&wire).unwrap();
}
fn screen(text: &str) -> Surface {
    let mut grid = Grid::with_scrollback(2, 20, 0);
    felis_vt::Parser::new().advance(&mut grid, text.as_bytes());
    let mut surface = Surface::new(2, 20).unwrap();
    let rows = (0..2)
        .map(|row| {
            (
                row,
                RowPayload(
                    encode_row(
                        RowEncode {
                            cells: grid.row_content(row).unwrap_or(&[]),
                            pad_to: 20,
                            sized_cells: &grid.screen().row_sized_cells(row),
                            soft_wrap_continued: false,
                        },
                        grid.style_table(),
                    )
                    .unwrap(),
                ),
            )
        })
        .collect();
    send(&mut surface, GridMsg::RowDelta { rows });
    surface
}
fn update(surface: &mut Surface) -> Value {
    serde_json::to_value(surface.take_update().unwrap()).unwrap()
}
#[test]
fn palette_and_theme_changes_redraw_existing_text_and_reset_to_the_configured_colors() {
    let mut surface = screen("\x1b[31mred\x1b[0m plain");
    let first = update(&mut surface);
    assert_eq!(first["lines"][0]["runs"][0]["style"]["fg"], "#c94f6d");
    send(
        &mut surface,
        GridMsg::PaletteColor {
            index: 1,
            action: PaletteAction::Set { rgb: (18, 52, 86) },
        },
    );
    let changed = update(&mut surface);
    assert_eq!(changed["lines"].as_array().unwrap().len(), 2);
    assert_eq!(changed["lines"][0]["runs"][0]["style"]["fg"], "#123456");
    send(
        &mut surface,
        GridMsg::PaletteColor {
            index: 1,
            action: PaletteAction::Reset,
        },
    );
    assert_eq!(
        update(&mut surface)["lines"][0]["runs"][0]["style"]["fg"],
        "#c94f6d"
    );
    for (channel, rgb) in [
        (ThemeChannel::Foreground, (4, 5, 6)),
        (ThemeChannel::Background, (1, 2, 3)),
    ] {
        send(
            &mut surface,
            GridMsg::ThemeColor {
                channel,
                action: ThemeAction::Set { rgb },
            },
        );
    }
    let theme = update(&mut surface);
    assert_eq!(theme["background"], "#010203");
    assert_eq!(theme["lines"][1]["runs"][0]["style"]["fg"], "#040506");
    assert_eq!(theme["lines"][1]["runs"][0]["style"]["bg"], "#010203");
    for channel in [ThemeChannel::Foreground, ThemeChannel::Background] {
        send(
            &mut surface,
            GridMsg::ThemeColor {
                channel,
                action: ThemeAction::Reset,
            },
        );
    }
    send(
        &mut surface,
        GridMsg::PaletteColor {
            index: 1,
            action: PaletteAction::Set { rgb: (0, 0, 0) },
        },
    );
    send(&mut surface, GridMsg::PaletteResetAll);
    let reset = update(&mut surface);
    assert_eq!(reset["background"], "#192330");
    assert_eq!(reset["lines"][0]["runs"][0]["style"]["fg"], "#c94f6d");
    assert_eq!(reset["lines"][1]["runs"][0]["style"]["fg"], "#cdcecf");
}
#[test]
fn cursor_colors_follow_native_cell_appearance_and_do_not_expose_concealed_text() {
    let mut surface = screen("\x1b[31mred");
    send(
        &mut surface,
        GridMsg::CursorState {
            row: 0,
            col: 0,
            visible: true,
            style: CursorStyle::Block,
            blink: true,
        },
    );
    let first = update(&mut surface);
    assert_eq!(first["cursor"]["color"], "#c94f6d");
    assert_eq!(first["cursor"]["glyph"], "r");
    assert_eq!(first["cursor"]["glyphStyle"]["fg"], "#192330");
    send(
        &mut surface,
        GridMsg::ThemeColor {
            channel: ThemeChannel::Cursor,
            action: ThemeAction::Set {
                rgb: (171, 205, 239),
            },
        },
    );
    assert_eq!(update(&mut surface)["cursor"]["color"], "#abcdef");
    send(
        &mut surface,
        GridMsg::ThemeColor {
            channel: ThemeChannel::Cursor,
            action: ThemeAction::Reset,
        },
    );
    assert_eq!(update(&mut surface)["cursor"]["color"], "#c94f6d");
    let mut hidden = screen("\x1b[8msecret");
    send(
        &mut hidden,
        GridMsg::CursorState {
            row: 0,
            col: 0,
            visible: true,
            style: CursorStyle::Block,
            blink: false,
        },
    );
    assert_eq!(update(&mut hidden)["cursor"]["glyph"], json!(" "));
}

#[test]
fn a_cursor_addressed_on_a_wide_characters_tail_covers_its_native_character_span() {
    let mut surface = screen("日");
    send(
        &mut surface,
        GridMsg::CursorState {
            row: 0,
            col: 1,
            visible: true,
            style: CursorStyle::Block,
            blink: false,
        },
    );
    let cursor = &update(&mut surface)["cursor"];
    assert_eq!(cursor["col"], 0);
    assert_eq!(cursor["width"], 2);
    assert_eq!(cursor["glyph"], "日");
}
