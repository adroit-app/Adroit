use super::*;

fn conv(j: &serde_json::Value) -> Value {
    match j {
        serde_json::Value::Null => Value::Nil,
        serde_json::Value::Bool(b) => Value::from(*b),
        serde_json::Value::Number(n) => Value::from(n.as_i64().unwrap()),
        serde_json::Value::String(s) => Value::from(s.as_str()),
        serde_json::Value::Array(a) => Value::Array(a.iter().map(conv).collect()),
        serde_json::Value::Object(o) => Value::Map(
            o.iter()
                .map(|(k, v)| (Value::from(k.as_str()), conv(v)))
                .collect(),
        ),
    }
}

/// Redraw batches, written as JSON for readability.
fn ui(batches: &str) -> Ui {
    let mut ui = Ui::default();
    let Value::Array(batches) = conv(&serde_json::from_str(batches).unwrap()) else {
        panic!("batches are a list")
    };
    ui.apply(&batches);
    ui
}

fn texts(ui: &Ui) -> Vec<String> {
    ui.frame().lines.into_iter().map(|line| line.text).collect()
}

#[test]
fn a_blank_editor_shows_one_empty_line() {
    let ui = ui(r#"[["grid_resize",[1,4,3]]]"#);
    assert_eq!(texts(&ui), vec![""]);
}

#[test]
fn a_frame_holds_as_many_lines_as_the_text_and_no_more() {
    let ui = ui(r#"[
        ["grid_resize",[1,6,4]],
        ["grid_line",[1,0,0,[["a"],["b",0,3]],false],[1,1,0,[["c"]],false]]
    ]"#);
    assert_eq!(texts(&ui), vec!["abbb", "c"]);
}

#[test]
fn a_frame_reaches_the_cursor_on_an_empty_line_below_the_text() {
    let ui = ui(r#"[
        ["grid_resize",[1,4,4]],
        ["grid_line",[1,0,0,[["a"]],false]],
        ["grid_cursor_goto",[1,2,0]]
    ]"#);
    assert_eq!(texts(&ui), vec!["a", "", ""]);
    assert_eq!(ui.frame().cursor, Some(Place { line: 2, column: 0 }));
}

#[test]
fn a_redraw_is_whole_once_it_flushes() {
    let mut ui = Ui::default();
    assert!(!ui.apply(&[conv(&serde_json::json!(["grid_resize", [1, 2, 1]]))]));
    assert!(ui.apply(&[conv(&serde_json::json!(["flush", []]))]));
}

#[test]
fn a_highlight_carries_over_to_cells_that_omit_it_as_one_run() {
    let ui = ui(r#"[
        ["hl_attr_define",[7,{"foreground":16711680,"bold":true},{},[]]],
        ["grid_resize",[1,4,1]],
        ["grid_line",[1,0,0,[["a"],["x",7],["y"]],false]]
    ]"#);
    let line = &ui.frame().lines[0];
    assert_eq!(line.text, "axy");
    assert_eq!(line.runs.len(), 1);
    let run = &line.runs[0];
    assert_eq!((run.from, run.to), (1, 3));
    assert_eq!(run.style.fg.as_deref(), Some("#ff0000"));
    assert!(run.style.bold);
}

#[test]
fn the_scheme_s_own_background_is_left_to_the_window() {
    let ui = ui(r#"[
        ["default_colors_set",[16777215,1052688,0,0,0]],
        ["hl_attr_define",[7,{"background":1052688},{},[]]],
        ["hl_attr_define",[8,{"background":3355443},{},[]]],
        ["grid_resize",[1,2,1]],
        ["grid_line",[1,0,0,[["x",7],["y",8]],false]]
    ]"#);
    let runs = &ui.frame().lines[0].runs;
    assert_eq!(runs.len(), 1);
    assert_eq!(runs[0].from, 1);
    assert_eq!(runs[0].style.bg.as_deref(), Some("#333333"));
}

#[test]
fn a_painted_blank_after_the_text_is_kept() {
    let ui = ui(r#"[
        ["hl_attr_define",[9,{"reverse":true},{},[]]],
        ["grid_resize",[1,4,1]],
        ["grid_line",[1,0,0,[["a"],[" ",9]],false]]
    ]"#);
    let line = &ui.frame().lines[0];
    assert_eq!(line.text, "a ");
    assert_eq!((line.runs[0].from, line.runs[0].to), (1, 2));
}

#[test]
fn a_wide_character_counts_two_columns_and_adds_its_text_once() {
    let ui = ui(r#"[
        ["hl_attr_define",[7,{"bold":true},{},[]]],
        ["grid_resize",[1,4,1]],
        ["grid_line",[1,0,0,[["日"],[""],["x",7]],false]]
    ]"#);
    let line = &ui.frame().lines[0];
    assert_eq!(line.text, "日x");
    assert_eq!((line.runs[0].from, line.runs[0].to), (2, 3));
}

#[test]
fn grid_scroll_moves_rows_up() {
    let ui = ui(r#"[
        ["grid_resize",[1,1,3]],
        ["grid_line",[1,0,0,[["a"]],false],[1,1,0,[["b"]],false],[1,2,0,[["c"]],false]],
        ["grid_scroll",[1,0,3,0,1,1,0]]
    ]"#);
    assert_eq!(texts(&ui)[..2], ["b".to_string(), "c".to_string()]);
}

#[test]
fn the_mode_is_told_in_the_spec_s_words() {
    for (told, mode) in [
        ("normal", Mode::Normal),
        ("insert", Mode::Insert),
        ("visual_line", Mode::Visual),
        ("replace", Mode::Replace),
        ("cmdline_normal", Mode::Cmdline),
        ("operator", Mode::Operator),
    ] {
        let ui = ui(&format!(r#"[["mode_change",["{told}",0]]]"#));
        assert_eq!(ui.frame().mode, mode, "{told}");
    }
}

#[test]
fn the_completion_menu_is_kept_outside_the_lines() {
    let mut ui = ui(r#"[
        ["popupmenu_show",[[["@login-ui","s","web","Building the login"],["@tests","s","",""]],0,1,4,1]],
        ["popupmenu_select",[-1]]
    ]"#);
    let popup = ui.frame().popup.unwrap();
    assert_eq!(popup.items[0].word, "@login-ui");
    assert_eq!(popup.selected, -1);
    assert_eq!((popup.line, popup.column), (1, 4));
    ui.apply(&[conv(&serde_json::json!(["popupmenu_hide", []]))]);
    assert!(ui.frame().popup.is_none());
}

#[test]
fn the_command_line_is_told_whole_and_hides_the_cursor() {
    let ui = ui(r#"[
        ["grid_resize",[1,4,1]],
        ["cmdline_show",[[[0,"日w"]],4,":","",0,1]]
    ]"#);
    let frame = ui.frame();
    assert_eq!(
        frame.cmdline,
        Some(Cmdline {
            text: ":日w".into(),
            cursor: 3,
        })
    );
    assert_eq!(frame.cursor, None);
}

#[test]
fn a_styled_wide_character_ending_a_line_keeps_both_its_cells() {
    let ui = ui(r#"[
        ["hl_attr_define",[7,{"foreground":16711680},{},[]]],
        ["grid_resize",[1,4,1]],
        ["grid_line",[1,0,0,[["日",7],[""]],false]]
    ]"#);
    let line = &ui.frame().lines[0];
    assert_eq!(line.text, "日");
    assert_eq!((line.runs[0].from, line.runs[0].to), (0, 2));
}

#[test]
fn the_last_message_is_told_until_it_is_cleared() {
    let mut ui = ui(r#"[["msg_show",["confirm",[[0,"Send?\n"],[0,"[Y]es, (N)o: "]],false]]]"#);
    assert_eq!(ui.frame().message.as_deref(), Some("Send?\n[Y]es, (N)o: "));
    ui.apply(&[conv(&serde_json::json!(["msg_clear", []]))]);
    assert_eq!(ui.frame().message, None);
}

#[test]
fn a_question_s_prompt_is_told_before_what_is_typed() {
    let ui = ui(r#"[["cmdline_show",[[[0,"abc"]],1,"","Secret token: ",0,1]]]"#);
    assert_eq!(
        ui.frame().cmdline,
        Some(Cmdline {
            text: "Secret token: abc".into(),
            cursor: 15,
        })
    );
}

#[test]
fn a_frame_is_as_tall_as_neovim_says_the_text_is() {
    let mut ui = ui(r#"[
        ["grid_resize",[1,4,6]],
        ["grid_line",[1,0,0,[["a"]],false]]
    ]"#);
    ui.text_height(3);
    assert_eq!(texts(&ui), vec!["a", "", ""]);
    ui.text_height(20);
    assert_eq!(ui.frame().lines.len(), 6);
}
