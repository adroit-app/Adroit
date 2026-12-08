//! One native-parser trace is replayed by both renderer candidates.

use std::num::NonZeroU32;
use std::path::PathBuf;

use adroit_term_view::Surface;
use base64::{Engine, engine::general_purpose::STANDARD};
use felis_grid::{Grid, RowEncode, encode_row};
use felis_protocol::{
    codec::{self, WireCodec},
    frame::Frame,
    messages::{GridDims, GridMsg},
};
use serde::{Deserialize, Serialize};

#[derive(Debug, PartialEq, Eq, Serialize, Deserialize)]
struct Trace {
    rows: u16,
    cols: u16,
    initial: String,
    updates: Vec<String>,
}

fn add(bytes: &mut Vec<u8>, message: GridMsg) {
    Frame {
        kind: GridMsg::KIND.as_u16(),
        body: &codec::encode(&message),
    }
    .encode_to(bytes)
    .unwrap();
}

fn rows(grid: &Grid, bytes: &mut Vec<u8>, rows: impl Iterator<Item = u16>) {
    let rows = rows
        .map(|row| {
            let sized = grid.screen().row_sized_cells(row);
            let packed = encode_row(
                RowEncode {
                    cells: grid.row_content(row).unwrap_or(&[]),
                    pad_to: usize::from(grid.screen().cols()),
                    sized_cells: &sized,
                    soft_wrap_continued: grid.screen().row_soft_wrap_continued(row),
                },
                grid.style_table(),
            )
            .unwrap();
            (row, felis_protocol::RowPayload(packed))
        })
        .collect();
    add(bytes, GridMsg::RowDelta { rows });
    let cursor = grid.cursor();
    add(
        bytes,
        GridMsg::CursorState {
            row: cursor.row,
            col: cursor.col,
            visible: cursor.visible,
            style: grid.cursor_style(),
            blink: grid.cursor_blink(),
        },
    );
}

fn trace() -> Trace {
    let (height, width) = (18, 60);
    let mut grid = Grid::with_scrollback(height, width, 0);
    let mut parser = felis_vt::Parser::new();
    parser.advance(&mut grid, concat!(
        "\x1b[1;34m~/src/next-Adroit\x1b[0m  main\r\n",
        "$ printf '\\033[36m日本語\\033[0m\\n'\r\n",
        "\x1b[36m日本語の幅: 漢字 かな ｶﾀｶﾅ ABC 123\x1b[0m\r\n",
        "Combining: cafe\u{301}   Marks: e\u{301} n\u{303}\r\n",
        "Symbols: ─┼─ → ✓  ※ ① ★  \u{e0b0} \u{f0001}\r\n",
        "Wide: 🐈  日本語  한글  🙂\r\n",
        "\x1b[31mred\x1b[0m \x1b[32mgreen\x1b[0m \x1b[34mblue\x1b[0m  \x1b[1mbold\x1b[0m \x1b[3mitalic\x1b[0m \x1b[4munderline\x1b[0m\r\n",
        "\x1b[38;2;219;192;116mtrue color\x1b[0m \x1b[38;5;81mindexed 81\x1b[0m \x1b[7mreverse\x1b[0m\r\n",
        "Blocks: ░▒▓█ ▀▄▌▐  ▙▟\r\n",
        "This is one long logical line. It wraps here with Japanese 日本語 and continues without inserting a newline when copied.\r\n",
        "\r\n",
        "Hard line one.      \r\n",
        "Hard line two.\r\n",
        "$ ",
    ).as_bytes());
    let mut initial = Vec::new();
    add(
        &mut initial,
        GridMsg::Size {
            dims: GridDims {
                rows: height,
                cols: width,
                pixel_w: 0,
                pixel_h: 0,
            },
        },
    );
    add(&mut initial, GridMsg::RehydrateBegin);
    for index in 1..=grid.cluster_table().len() {
        let id = NonZeroU32::new(index as u32).unwrap();
        if let Some(text) = grid.cluster_table().get(id) {
            add(
                &mut initial,
                GridMsg::Cluster {
                    id: id.get(),
                    text: text.to_string(),
                },
            );
        }
    }
    rows(&grid, &mut initial, 0..height);
    add(&mut initial, GridMsg::RehydrateEnd);
    add(&mut initial, GridMsg::CycleEnd);
    let updates = (0..256)
        .map(|step| {
            grid.damage_mut().clear();
            parser.advance(
                &mut grid,
                format!(
                    "\x1b[1;1H\x1b[2K\x1b[{}mupdate {step:04}  日本語 e\u{301}  \x1b[0m",
                    31 + step % 6
                )
                .as_bytes(),
            );
            let mut bytes = Vec::new();
            rows(
                &grid,
                &mut bytes,
                grid.screen().damage().dirty_rows().map(|row| row as u16),
            );
            add(&mut bytes, GridMsg::CycleEnd);
            STANDARD.encode(bytes)
        })
        .collect();
    Trace {
        rows: height,
        cols: width,
        initial: STANDARD.encode(initial),
        updates,
    }
}

#[test]
fn both_candidates_use_a_trace_generated_by_the_pinned_native_terminal() {
    let expected = trace();
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("../../packages/term/fixtures/rendering.json");
    if std::env::var_os("ADROIT_TERM_WRITE_FIXTURES").is_some() {
        std::fs::write(&path, serde_json::to_vec_pretty(&expected).unwrap()).unwrap();
    }
    let kept: Trace = serde_json::from_slice(
        &std::fs::read(path).expect("generate the trace with ADROIT_TERM_WRITE_FIXTURES=1"),
    )
    .unwrap();
    assert_eq!(kept, expected);
    let mut screen = Surface::new(kept.rows, kept.cols).unwrap();
    screen
        .push(&STANDARD.decode(&kept.initial).unwrap())
        .unwrap();
    let first = screen.take_update().unwrap();
    assert_eq!(first.lines.len(), usize::from(kept.rows));
    assert!(first.lines.iter().any(|line| {
        line.runs
            .iter()
            .map(|run| run.text.as_str())
            .collect::<String>()
            .contains("日本語の幅")
    }));
    assert!(first.lines.iter().any(|line| line.continued));
    for update in kept.updates {
        screen.push(&STANDARD.decode(update).unwrap()).unwrap();
        let update = screen.take_update().unwrap();
        assert_eq!(update.lines.len(), 1);
        assert_eq!(update.lines[0].row, 0);
    }
}
