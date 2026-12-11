//! What Neovim's UI protocol has drawn, kept as it is told and read as an
//! editor's frame.

use std::collections::HashMap;

use adroit_extension::editor::{
    Cmdline, Frame, FrameLine, Mode, Place, Popup, PopupItem, Run, Style,
};
use rmpv::Value;

/// What Neovim's UI protocol has drawn so far.
#[derive(Debug, Clone, Default)]
pub struct Ui {
    cells: Vec<Vec<Cell>>,
    hl: HashMap<u64, Style>,
    background: Option<u32>,
    cursor: (usize, usize),
    mode: String,
    popup: Option<Popup>,
    cmdline: Option<Typed>,
    message: Option<String>,
    text_height: Option<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct Cell {
    text: String,
    hl: u64,
}

impl Cell {
    fn blank() -> Self {
        Self {
            text: " ".into(),
            hl: 0,
        }
    }
}

/// The command line as Neovim tells it: its first character, or a question's
/// prompt, what follows, and the cursor in bytes of what follows.
#[derive(Debug, Clone)]
struct Typed {
    first: String,
    content: String,
    at: usize,
}

fn uint(v: &Value) -> usize {
    v.as_u64().unwrap_or(0) as usize
}

fn text(v: &Value) -> String {
    v.as_str().unwrap_or_default().to_string()
}

fn colour(n: u32) -> String {
    format!("#{n:06x}")
}

fn map_get<'a>(map: &'a Value, key: &str) -> Option<&'a Value> {
    map.as_map()?
        .iter()
        .find(|(k, _)| k.as_str() == Some(key))
        .map(|(_, v)| v)
}

fn flag(map: &Value, key: &str) -> bool {
    map_get(map, key).and_then(Value::as_bool).unwrap_or(false)
}

fn rgb(map: &Value, key: &str) -> Option<u32> {
    map_get(map, key)?
        .as_i64()
        .filter(|n| *n >= 0)
        .map(|n| n as u32)
}

/// The concatenated text of a content list `[[attrs, text], ...]`.
fn content_text(v: &Value) -> String {
    v.as_array()
        .map(|chunks| {
            chunks
                .iter()
                .filter_map(|c| c.as_array().and_then(|a| a.get(1)).map(text))
                .collect()
        })
        .unwrap_or_default()
}

fn mode_of(name: &str) -> Mode {
    match name {
        "insert" => Mode::Insert,
        "replace" | "vreplace" => Mode::Replace,
        "operator" => Mode::Operator,
        name if name.starts_with("visual") || name.starts_with("select") => Mode::Visual,
        name if name.starts_with("cmdline") => Mode::Cmdline,
        _ => Mode::Normal,
    }
}

impl Ui {
    /// Applies the arguments of one `redraw` notification, and says whether
    /// it ended with a flush: whether what it drew is whole.
    pub fn apply(&mut self, redraw: &[Value]) -> bool {
        let mut flushed = false;
        for batch in redraw {
            let Some(items) = batch.as_array() else {
                continue;
            };
            let Some(name) = items.first().and_then(Value::as_str) else {
                continue;
            };
            flushed |= name == "flush";
            for args in &items[1..] {
                let args = args.as_array().map(Vec::as_slice).unwrap_or(&[]);
                self.event(name, args);
            }
        }
        flushed
    }

    fn event(&mut self, name: &str, a: &[Value]) {
        match name {
            "grid_resize" if a.len() >= 3 => self.resize(uint(&a[1]), uint(&a[2])),
            "grid_clear" => {
                for row in &mut self.cells {
                    row.fill(Cell::blank());
                }
            }
            "grid_cursor_goto" if a.len() >= 3 => self.cursor = (uint(&a[1]), uint(&a[2])),
            "grid_line" if a.len() >= 4 => self.line(uint(&a[1]), uint(&a[2]), &a[3]),
            "grid_scroll" if a.len() >= 7 => self.scroll(
                uint(&a[1]),
                uint(&a[2]),
                uint(&a[3]),
                uint(&a[4]),
                a[5].as_i64().unwrap_or(0),
            ),
            "default_colors_set" if a.len() >= 2 => {
                self.background = a[1].as_i64().filter(|n| *n >= 0).map(|n| n as u32);
            }
            "hl_attr_define" if a.len() >= 2 => {
                let attrs = &a[1];
                // The colour scheme's own background is the window's to
                // draw, so the prompt looks the same whichever scheme it is.
                let bg = rgb(attrs, "background").filter(|bg| Some(*bg) != self.background);
                let style = Style {
                    fg: rgb(attrs, "foreground").map(colour),
                    bg: bg.map(colour),
                    sp: rgb(attrs, "special").map(colour),
                    bold: flag(attrs, "bold"),
                    italic: flag(attrs, "italic"),
                    underline: flag(attrs, "underline") || flag(attrs, "underdouble"),
                    undercurl: flag(attrs, "undercurl"),
                    strikethrough: flag(attrs, "strikethrough"),
                    reverse: flag(attrs, "reverse"),
                };
                self.hl.insert(a[0].as_u64().unwrap_or(0), style);
            }
            "mode_change" if !a.is_empty() => self.mode = text(&a[0]),
            "popupmenu_show" if a.len() >= 4 => {
                let items = a[0]
                    .as_array()
                    .map(|items| {
                        items
                            .iter()
                            .map(|item| {
                                let f = item.as_array().map(Vec::as_slice).unwrap_or(&[]);
                                let at = |n: usize| f.get(n).map(text).unwrap_or_default();
                                PopupItem {
                                    word: at(0),
                                    kind: at(1),
                                    menu: at(2),
                                }
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                self.popup = Some(Popup {
                    items,
                    selected: a[1].as_i64().unwrap_or(-1) as i32,
                    line: uint(&a[2]) as u16,
                    column: uint(&a[3]) as u16,
                });
            }
            "popupmenu_select" if !a.is_empty() => {
                if let Some(popup) = &mut self.popup {
                    popup.selected = a[0].as_i64().unwrap_or(-1) as i32;
                }
            }
            "popupmenu_hide" => self.popup = None,
            "cmdline_show" if a.len() >= 3 => {
                // A question's prompt, as `input()` asks it, comes where a
                // command's first character would.
                let prompt = a.get(3).map(text).unwrap_or_default();
                self.cmdline = Some(Typed {
                    first: text(&a[2]) + &prompt,
                    content: content_text(&a[0]),
                    at: uint(&a[1]),
                });
            }
            "cmdline_pos" if !a.is_empty() => {
                if let Some(typed) = &mut self.cmdline {
                    typed.at = uint(&a[0]);
                }
            }
            "cmdline_hide" => self.cmdline = None,
            "msg_show" if a.len() >= 2 => {
                let said = content_text(&a[1]);
                self.message = (!said.trim().is_empty()).then_some(said);
            }
            "msg_clear" => self.message = None,
            _ => {}
        }
    }

    fn resize(&mut self, columns: usize, rows: usize) {
        self.cells.resize_with(rows, Vec::new);
        for row in &mut self.cells {
            row.resize_with(columns, Cell::blank);
        }
    }

    fn line(&mut self, row: usize, column: usize, cells: &Value) {
        let (Some(cells), Some(line)) = (cells.as_array(), self.cells.get_mut(row)) else {
            return;
        };
        let mut column = column;
        let mut hl = 0;
        for cell in cells {
            let Some(c) = cell.as_array() else { continue };
            let t = c.first().map(text).unwrap_or_default();
            if let Some(h) = c.get(1).and_then(Value::as_u64) {
                hl = h;
            }
            let repeat = c.get(2).and_then(Value::as_u64).unwrap_or(1) as usize;
            for _ in 0..repeat {
                if let Some(slot) = line.get_mut(column) {
                    *slot = Cell {
                        text: t.clone(),
                        hl,
                    };
                }
                column += 1;
            }
        }
    }

    fn scroll(&mut self, top: usize, bottom: usize, left: usize, right: usize, rows: i64) {
        let bottom = bottom.min(self.cells.len());
        if rows == 0 || top >= bottom {
            return;
        }
        let before: Vec<Vec<Cell>> = self.cells[top..bottom].to_vec();
        for (r, row) in self.cells[top..bottom].iter_mut().enumerate() {
            let from = r as i64 + rows;
            let Some(from) = usize::try_from(from).ok().and_then(|from| before.get(from)) else {
                continue;
            };
            let end = right.min(row.len()).min(from.len());
            if left < end {
                row[left..end].clone_from_slice(&from[left..end]);
            }
        }
    }

    /// Neovim says its text takes `lines` screen lines.
    pub fn text_height(&mut self, lines: usize) {
        self.text_height = Some(lines);
    }

    /// What the editor shows now: as many lines as its text takes, as Neovim
    /// says, or else as hold what is written, and its cursor.
    pub fn frame(&self) -> Frame {
        let written = self.text_height.unwrap_or_else(|| {
            self.cells
                .iter()
                .rposition(|row| row.iter().any(|cell| !cell.text.trim().is_empty()))
                .map_or(0, |row| row + 1)
        });
        let needed = written.max(self.cursor.0 + 1).min(self.cells.len()).max(1);
        let lines = (0..needed)
            .map(|row| {
                self.cells
                    .get(row)
                    .map_or_else(FrameLine::default, |row| self.frame_line(row))
            })
            .collect();
        let cursor = (self.cmdline.is_none() && self.cursor.0 < needed).then_some(Place {
            line: self.cursor.0 as u16,
            column: self.cursor.1 as u16,
        });
        let cmdline = self.cmdline.as_ref().map(|typed| {
            let before = typed.content.get(..typed.at).unwrap_or(&typed.content);
            Cmdline {
                text: format!("{}{}", typed.first, typed.content),
                cursor: (typed.first.chars().count() + before.chars().count()) as u16,
            }
        });
        Frame {
            lines,
            cursor,
            mode: mode_of(&self.mode),
            popup: self.popup.clone(),
            cmdline,
            message: self.message.clone(),
        }
    }

    fn frame_line(&self, row: &[Cell]) -> FrameLine {
        let plain = Style::default();
        let mut runs: Vec<Run> = Vec::new();
        for (column, cell) in row.iter().enumerate() {
            let style = self.hl.get(&cell.hl).unwrap_or(&plain);
            if *style == plain {
                continue;
            }
            match runs.last_mut() {
                Some(last) if last.to as usize == column && &last.style == style => last.to += 1,
                _ => runs.push(Run {
                    from: column as u16,
                    to: column as u16 + 1,
                    style: style.clone(),
                }),
            }
        }
        // Blank cells after the text are left out, unless something is drawn
        // on them.
        let painted = runs
            .iter()
            .filter(|run| run.style.bg.is_some() || run.style.reverse)
            .map(|run| run.to as usize)
            .max()
            .unwrap_or(0);
        let mut end = row
            .iter()
            .rposition(|cell| !cell.text.trim().is_empty())
            .map_or(0, |column| column + 1)
            .max(painted);
        // The second cell of a wide character goes with it.
        while row.get(end).is_some_and(|cell| cell.text.is_empty()) {
            end += 1;
        }
        runs.retain(|run| (run.from as usize) < end);
        for run in &mut runs {
            run.to = run.to.min(end as u16);
        }
        FrameLine {
            text: row[..end].iter().map(|cell| cell.text.as_str()).collect(),
            runs,
        }
    }
}

#[cfg(test)]
mod tests;
