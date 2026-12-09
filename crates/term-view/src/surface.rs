//! Rows for a renderer, read from felis rather than a second terminal parser.

use felis_client_core::grid::{AttrFlags, Attributes, Cell, Color, Grapheme, UnderlineStyle};
use felis_client_core::{ImageLayout, ImageShadow, ShadowScreen};
use felis_protocol::{
    MessageKind, codec,
    messages::{
        CursorStyle, GridMsg, ImageMsg, MAX_GRID_COLS, MAX_GRID_ROWS, PushMsg, SessionToClientMsg,
    },
};
use serde::Serialize;

use crate::Frames;

#[derive(Clone, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Style {
    pub fg: String,
    pub bg: String,
    pub default_bg: bool,
    pub bold: bool,
    pub italic: bool,
    pub underline: Option<String>,
    pub underline_color: String,
    pub strike: bool,
    pub overline: bool,
    pub blink: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct Run {
    pub text: String,
    pub width: u16,
    pub wide: bool,
    pub apart: bool,
    pub style: Style,
}

#[derive(Debug, Serialize)]
pub struct Line {
    pub row: u16,
    pub padding: u16,
    pub continued: bool,
    pub runs: Vec<Run>,
}

#[derive(Debug, Serialize)]
pub struct Cursor {
    pub row: u16,
    pub col: u16,
    pub width: u16,
    pub shape: &'static str,
    pub blink: bool,
}

#[derive(Debug, Serialize)]
pub struct Viewport {
    pub offset: u32,
    pub max: u32,
}

#[derive(Debug, Serialize)]
pub struct Update {
    pub ready: bool,
    pub rows: u16,
    pub cols: u16,
    pub lines: Vec<Line>,
    pub cursor: Option<Cursor>,
    pub title: Option<String>,
    pub cwd: Option<String>,
    pub background: String,
    pub mouse: bool,
    pub viewport: Viewport,
    pub images: crate::images::Images,
}

pub struct Surface {
    frames: Frames,
    shadow: ShadowScreen,
    images: ImageShadow,
    image_layout: ImageLayout,
    cell_size: (f32, f32),
    full: bool,
    failed: bool,
    initial_title: Option<String>,
    initial_cwd: Option<String>,
}

fn geometry(rows: u16, cols: u16) -> Result<(), String> {
    if rows == 0 || cols == 0 || rows > MAX_GRID_ROWS || cols > MAX_GRID_COLS {
        return Err("the terminal geometry is outside felis limits".into());
    }
    Ok(())
}

impl Surface {
    pub fn new(rows: u16, cols: u16) -> Result<Self, String> {
        geometry(rows, cols)?;
        Ok(Self {
            frames: Frames::default(),
            shadow: ShadowScreen::new(rows, cols),
            images: ImageShadow::new(),
            image_layout: ImageLayout::new(),
            cell_size: (1.0, 1.0),
            full: true,
            failed: false,
            initial_title: None,
            initial_cwd: None,
        })
    }

    pub fn push(&mut self, bytes: &[u8]) -> Result<(), String> {
        if self.failed {
            return Err("the terminal attachment is invalid".into());
        }
        let applied = self.apply(bytes);
        if applied.is_err() {
            self.failed = true;
        }
        applied
    }

    fn apply(&mut self, bytes: &[u8]) -> Result<(), String> {
        for (kind, body) in self.frames.push(bytes).map_err(|e| e.to_string())? {
            match MessageKind::from_u16(kind) {
                Some(MessageKind::Grid) => self
                    .shadow
                    .apply(&codec::decode::<GridMsg>(&body).map_err(|e| e.to_string())?)
                    .map_err(|e| e.to_string())?,
                Some(MessageKind::Image) => self
                    .images
                    .apply(&codec::decode::<ImageMsg>(&body).map_err(|e| e.to_string())?)
                    .map_err(|e| e.to_string())?,
                Some(MessageKind::Session) => {
                    match codec::decode::<SessionToClientMsg>(&body).map_err(|e| e.to_string())? {
                        SessionToClientMsg::Attached { info }
                        | SessionToClientMsg::Created { info } => {
                            geometry(info.dims.rows, info.dims.cols)?;
                            self.shadow = ShadowScreen::new(info.dims.rows, info.dims.cols);
                            self.images = ImageShadow::new();
                            self.initial_title = info.title;
                            self.initial_cwd = info.cwd;
                            self.full = true;
                        }
                        SessionToClientMsg::AttachFailed { detail, .. } => {
                            return Err(format!("the terminal attachment was refused: {detail}"));
                        }
                        SessionToClientMsg::InputAccepted => {}
                    }
                }
                Some(MessageKind::Push) => {
                    let _ = codec::decode::<PushMsg>(&body).map_err(|e| e.to_string())?;
                }
                _ => return Err("an unexpected frame reached the terminal attachment".into()),
            }
        }
        Ok(())
    }

    pub fn metrics(&mut self, width: f32, height: f32) -> Result<(), String> {
        if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
            return Err("terminal cell metrics must be positive and finite".into());
        }
        self.cell_size = (width, height);
        Ok(())
    }

    pub fn finish(&self) -> Result<(), String> {
        if self.failed {
            return Err("the terminal attachment is invalid".into());
        }
        self.frames.finish().map_err(|e| e.to_string())
    }

    pub fn take_update(&mut self) -> Result<Update, String> {
        if self.failed {
            return Err("the terminal attachment is invalid".into());
        }
        let grid = self.shadow.screen();
        if self.shadow.is_rehydrating() {
            return Ok(Update {
                ready: false,
                rows: grid.rows(),
                cols: grid.cols(),
                lines: Vec::new(),
                cursor: None,
                title: None,
                cwd: None,
                background: "#192330".into(),
                mouse: false,
                images: crate::images::Images::default(),
                viewport: Viewport {
                    offset: 0,
                    max: u32::from(grid.rows()),
                },
            });
        }
        let dirty: Vec<u16> = if self.full {
            (0..grid.rows()).collect()
        } else {
            grid.damage().dirty_rows().map(|row| row as u16).collect()
        };
        let lines = dirty
            .into_iter()
            .map(|row| {
                let mut runs: Vec<Run> = Vec::new();
                let at = |col| grid.cell(row, col).copied().unwrap_or(Cell::BLANK);
                let mut col = 0;
                while col < grid.cols() {
                    let cell = at(col);
                    let mut text = match cell.grapheme {
                        Grapheme::Empty => " ".into(),
                        Grapheme::Ascii(byte) => char::from(byte).to_string(),
                        Grapheme::Char(character) => character.to_string(),
                        Grapheme::Cluster(id) => {
                            self.shadow.cluster_str(id).unwrap_or(" ").to_string()
                        }
                        Grapheme::Spacer | Grapheme::SizedSpacer => {
                            col += 1;
                            continue;
                        }
                    };
                    let wide =
                        col + 1 < grid.cols() && matches!(at(col + 1).grapheme, Grapheme::Spacer);
                    let width = if wide { 2 } else { 1 };
                    let attrs = grid.style(cell.style);
                    if attrs.flags.contains(AttrFlags::CONCEAL) {
                        text = " ".repeat(usize::from(width));
                    }
                    let apart = wide || text.chars().next().is_some_and(crate::font::apart);
                    let style = style(attrs, self.shadow.reverse_video());
                    match runs.last_mut() {
                        Some(last) if !apart && !last.apart && last.style == style => {
                            last.text.push_str(&text);
                            last.width += width;
                        }
                        _ => runs.push(Run {
                            text,
                            width,
                            wide,
                            apart,
                            style,
                        }),
                    }
                    col += width;
                }
                Line {
                    row,
                    padding: (0..grid.cols())
                        .rev()
                        .take_while(|&col| matches!(at(col).grapheme, Grapheme::Empty))
                        .count() as u16,
                    continued: grid.row_soft_wrap_continued(row),
                    runs,
                }
            })
            .collect();
        let c = grid.cursor();
        let cursor = c.visible.then(|| Cursor {
            row: c.row,
            col: c.col,
            width: if c.col + 1 < grid.cols()
                && grid
                    .cell(c.row, c.col + 1)
                    .is_some_and(|c| matches!(c.grapheme, Grapheme::Spacer))
            {
                2
            } else {
                1
            },
            shape: match grid.cursor_style() {
                CursorStyle::Block => "block",
                CursorStyle::Underline => "underline",
                CursorStyle::Bar => "bar",
            },
            blink: grid.cursor_blink(),
        });
        let update = Update {
            ready: true,
            rows: grid.rows(),
            cols: grid.cols(),
            lines,
            cursor,
            title: self
                .shadow
                .title()
                .map(str::to_string)
                .or_else(|| self.initial_title.clone()),
            cwd: self
                .shadow
                .cwd()
                .map(str::to_string)
                .or_else(|| self.initial_cwd.clone()),
            background: "#192330".into(),
            mouse: self.shadow.mouse_protocol_active(),
            images: crate::images::collect(
                &mut self.images,
                &mut self.image_layout,
                grid,
                self.cell_size,
                self.shadow.viewport(),
            )?,
            viewport: Viewport {
                offset: self.shadow.viewport(),
                max: self.shadow.viewport_max(),
            },
        };
        self.shadow.clear_damage();
        self.full = false;
        Ok(update)
    }
}

fn color(color: Color, default: [u8; 3]) -> [u8; 3] {
    const ANSI: [[u8; 3]; 16] = [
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
    ];
    match color {
        Color::Default => default,
        Color::Rgb(r, g, b) => [r, g, b],
        Color::Indexed(index @ 0..=15) => ANSI[usize::from(index)],
        Color::Indexed(index @ 16..=231) => {
            let index = index - 16;
            let level = |n| if n == 0 { 0 } else { 55 + 40 * n };
            [level(index / 36), level(index / 6 % 6), level(index % 6)]
        }
        Color::Indexed(index) => [8 + 10 * (index - 232); 3],
    }
}
fn hex([r, g, b]: [u8; 3]) -> String {
    format!("#{r:02x}{g:02x}{b:02x}")
}
fn style(attrs: &Attributes, reverse: bool) -> Style {
    let mut fg = color(attrs.fg, [205, 206, 207]);
    let mut bg = color(attrs.bg, [25, 35, 48]);
    if attrs.flags.contains(AttrFlags::REVERSE) ^ reverse {
        std::mem::swap(&mut fg, &mut bg);
    }
    if attrs.flags.contains(AttrFlags::FAINT) {
        for (fg, bg) in fg.iter_mut().zip(bg) {
            *fg = ((u16::from(*fg) * 2 + u16::from(bg)) / 3) as u8;
        }
    }
    Style {
        fg: hex(fg),
        bg: hex(bg),
        default_bg: matches!(attrs.bg, Color::Default)
            && attrs.flags.contains(AttrFlags::REVERSE) == reverse,
        bold: attrs.flags.contains(AttrFlags::BOLD),
        italic: attrs.flags.contains(AttrFlags::ITALIC),
        underline: attrs.flags.contains(AttrFlags::UNDERLINE).then(|| {
            match attrs.underline_style {
                UnderlineStyle::Single => "solid",
                UnderlineStyle::Double => "double",
                UnderlineStyle::Curly => "wavy",
                UnderlineStyle::Dotted => "dotted",
                UnderlineStyle::Dashed => "dashed",
            }
            .to_string()
        }),
        underline_color: hex(color(attrs.underline_color, fg)),
        strike: attrs.flags.contains(AttrFlags::STRIKETHROUGH),
        overline: attrs.flags.contains(AttrFlags::OVERLINE),
        blink: attrs.flags.contains(AttrFlags::BLINK),
    }
}

#[cfg(test)]
mod image_background_tests {
    use super::*;
    #[test]
    fn image_layers_distinguish_default_ground_from_the_same_explicit_color() {
        let mut attrs = Attributes::default();
        let ground = style(&attrs, false);
        assert!(ground.default_bg);
        attrs.bg = Color::Rgb(25, 35, 48);
        let explicit = style(&attrs, false);
        assert_eq!(ground.bg, explicit.bg);
        assert!(!explicit.default_bg);
        attrs.bg = Color::Default;
        attrs.flags.insert(AttrFlags::REVERSE);
        assert!(!style(&attrs, false).default_bg);
        assert!(style(&attrs, true).default_bg);
    }
}
