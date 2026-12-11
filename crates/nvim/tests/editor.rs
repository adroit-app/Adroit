use std::time::Duration;

use adroit_extension::editor::{Background, Mode, Offered};
use adroit_nvim::editor::{Editor, Start, Told};
use tokio::process::Command;
use tokio::sync::mpsc;
use tokio::time::timeout;

/// A Neovim that reads none of the user's configuration.
fn nvim(home: &std::path::Path) -> Command {
    let mut command = Command::new("nvim");
    for kind in [
        "XDG_CONFIG_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "XDG_CACHE_HOME",
    ] {
        command.env(kind, home.join(kind));
    }
    command
}

/// What the editor tells until one passes `wanted`.
async fn until(told: &mut mpsc::UnboundedReceiver<Told>, wanted: impl Fn(&Told) -> bool) -> Told {
    timeout(Duration::from_secs(10), async {
        loop {
            let one = told.recv().await.expect("the editor runs");
            if wanted(&one) {
                return one;
            }
        }
    })
    .await
    .expect("told in time")
}

fn drawn(told: &Told) -> Vec<String> {
    match told {
        Told::Draw(frame) => frame.lines.iter().map(|line| line.text.clone()).collect(),
        Told::Act(_) | Told::Complete { .. } => Vec::new(),
    }
}

#[tokio::test]
async fn an_editor_holds_its_draft_and_draws_what_is_typed() {
    let home = tempfile::tempdir().unwrap();
    let (sent, mut told) = mpsc::unbounded_channel();
    let editor = Editor::open(nvim(home.path()), "Fix it", 40, 5, sent)
        .await
        .unwrap();
    until(&mut told, |one| drawn(one) == ["Fix it"]).await;

    editor.keys(" now<CR>please").await.unwrap();

    until(&mut told, |one| drawn(one) == ["Fix it now", "please"]).await;
    assert_eq!(editor.text().await.unwrap(), "Fix it now\nplease");
}

#[tokio::test]
async fn sending_asks_the_window_and_setting_empties_the_editor() {
    let home = tempfile::tempdir().unwrap();
    let (sent, mut told) = mpsc::unbounded_channel();
    let editor = Editor::open(nvim(home.path()), "", 40, 5, sent)
        .await
        .unwrap();
    editor.keys("hello<C-CR>").await.unwrap();

    let asked = until(&mut told, |one| matches!(one, Told::Act(_))).await;
    assert_eq!(asked, Told::Act("prompt.send".into()));

    editor.set("").await.unwrap();
    assert_eq!(editor.text().await.unwrap(), "");
    until(&mut told, |one| drawn(one) == [""]).await;
}

#[tokio::test]
async fn the_user_s_configuration_comes_after_the_defaults() {
    let home = tempfile::tempdir().unwrap();
    let config = home.path().join("XDG_CONFIG_HOME/nvim");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(
        config.join("init.lua"),
        "vim.keymap.set('i', '<C-CR>', '<Cmd>Adroit window.next<CR>')",
    )
    .unwrap();
    let (sent, mut told) = mpsc::unbounded_channel();
    let editor = Editor::open(nvim(home.path()), "", 40, 5, sent)
        .await
        .unwrap();

    editor.keys("<C-CR>").await.unwrap();

    let asked = until(&mut told, |one| matches!(one, Told::Act(_))).await;
    assert_eq!(asked, Told::Act("window.next".into()));
}

#[tokio::test]
async fn a_long_paste_is_put_in_whole_as_text_not_as_keys() {
    let home = tempfile::tempdir().unwrap();
    let (sent, _told) = mpsc::unbounded_channel();
    let editor = Editor::open(nvim(home.path()), "", 40, 5, sent)
        .await
        .unwrap();
    let long = format!("<Esc>{}", "x".repeat(20_000));

    editor.paste(&long).await.unwrap();

    assert_eq!(editor.text().await.unwrap(), long);
}

#[tokio::test]
async fn keys_too_many_to_type_at_once_are_refused_none_of_them_typed() {
    let home = tempfile::tempdir().unwrap();
    let (sent, _told) = mpsc::unbounded_channel();
    let editor = Editor::open(nvim(home.path()), "", 40, 5, sent)
        .await
        .unwrap();

    assert!(editor.keys(&"x".repeat(20_000)).await.is_err());
    assert_eq!(editor.text().await.unwrap(), "");
}

#[tokio::test]
async fn a_question_neovim_asks_is_drawn_for_the_user_to_answer() {
    let home = tempfile::tempdir().unwrap();
    let (sent, mut told) = mpsc::unbounded_channel();
    let editor = Editor::open(nvim(home.path()), "", 40, 5, sent)
        .await
        .unwrap();

    editor
        .keys("<Esc>:call confirm('Send?', \"&Yes\\n&No\")<CR>")
        .await
        .unwrap();

    until(&mut told, |one| match one {
        Told::Draw(frame) => frame
            .message
            .as_deref()
            .is_some_and(|m| m.contains("Send?")),
        Told::Act(_) | Told::Complete { .. } => false,
    })
    .await;
}

#[tokio::test]
async fn blank_lines_below_the_cursor_are_drawn_as_part_of_the_text() {
    let home = tempfile::tempdir().unwrap();
    let (sent, mut told) = mpsc::unbounded_channel();
    let editor = Editor::open(nvim(home.path()), "a\n\n\n", 40, 8, sent)
        .await
        .unwrap();

    editor.keys("<Esc>gg").await.unwrap();

    until(&mut told, |one| match one {
        Told::Draw(frame) => frame.cursor.is_some_and(|at| at.line == 0) && frame.lines.len() == 4,
        Told::Act(_) | Told::Complete { .. } => false,
    })
    .await;
}

#[tokio::test]
async fn a_word_being_written_is_told_and_what_completes_it_is_offered() {
    let home = tempfile::tempdir().unwrap();
    let (sent, mut told) = mpsc::unbounded_channel();
    let editor = Editor::open(nvim(home.path()), "Fix it", 40, 5, sent)
        .await
        .unwrap();
    until(&mut told, |one| drawn(one) == ["Fix it"]).await;

    editor.keys(" /re").await.unwrap();
    let asked = until(
        &mut told,
        |one| matches!(one, Told::Complete { word, .. } if word == "/re"),
    )
    .await;
    assert_eq!(
        asked,
        Told::Complete {
            word: "/re".into(),
            column: 7
        }
    );

    let review = Offered {
        word: "/review ".into(),
        abbr: "/review".into(),
        menu: "Review the change".into(),
    };
    editor.offer("/re", 7, &[review]).await.unwrap();
    until(&mut told, |one| {
        matches!(one, Told::Draw(frame) if frame.popup.as_ref().is_some_and(|popup| popup.items[0].word == "/review"))
    })
    .await;
    editor.keys("<C-y>").await.unwrap();

    until(&mut told, |one| drawn(one) == ["Fix it /review"]).await;
    assert_eq!(editor.text().await.unwrap(), "Fix it /review ");
}

#[tokio::test]
async fn what_completes_a_word_no_longer_written_is_not_offered() {
    let home = tempfile::tempdir().unwrap();
    let (sent, mut told) = mpsc::unbounded_channel();
    let editor = Editor::open(nvim(home.path()), "", 40, 5, sent)
        .await
        .unwrap();
    editor.keys("/rev").await.unwrap();
    until(&mut told, |one| drawn(one) == ["/rev"]).await;

    let stale = Offered {
        word: "/re-run ".into(),
        abbr: "/re-run".into(),
        menu: String::new(),
    };
    editor.offer("/re", 0, &[stale]).await.unwrap();
    editor.keys("!").await.unwrap();

    let after = until(&mut told, |one| drawn(one) == ["/rev!"]).await;
    let Told::Draw(frame) = after else {
        unreachable!()
    };
    assert_eq!(frame.popup, None);
}

#[tokio::test]
async fn choosing_in_the_menu_tells_no_word_and_keeps_the_menu() {
    let home = tempfile::tempdir().unwrap();
    let (sent, mut told) = mpsc::unbounded_channel();
    let editor = Editor::open(nvim(home.path()), "", 40, 5, sent)
        .await
        .unwrap();
    editor.keys("@s").await.unwrap();
    until(
        &mut told,
        |one| matches!(one, Told::Complete { word, .. } if word == "@s"),
    )
    .await;
    let folder = |word: &str| Offered {
        word: word.into(),
        abbr: word.into(),
        menu: "directory".into(),
    };
    editor
        .offer("@s", 0, &[folder("@scripts/"), folder("@src/")])
        .await
        .unwrap();
    until(
        &mut told,
        |one| matches!(one, Told::Draw(frame) if frame.popup.is_some()),
    )
    .await;

    editor.keys("<C-n>").await.unwrap();
    until(&mut told, |one| drawn(one) == ["@src/"]).await;
    let quiet = timeout(Duration::from_millis(500), async {
        loop {
            if let Some(Told::Complete { word, .. }) = told.recv().await {
                return word;
            }
        }
    })
    .await;
    assert!(quiet.is_err(), "told {quiet:?} while choosing");
    editor.keys("<C-y>").await.unwrap();

    assert_eq!(editor.text().await.unwrap(), "@src/");
}

#[tokio::test]
async fn a_reader_holds_text_it_cannot_change_from_its_end_and_q_leaves_it() {
    let home = tempfile::tempdir().unwrap();
    let (sent, mut told) = mpsc::unbounded_channel();
    let reader = Editor::read(nvim(home.path()), "first\nsecond\nlast", 40, 10, sent)
        .await
        .unwrap();
    let shown = until(&mut told, |one| {
        drawn(one).first().is_some_and(|line| line == "first")
    })
    .await;
    let Told::Draw(frame) = shown else {
        unreachable!()
    };
    assert_eq!(frame.mode, Mode::Normal);
    assert_eq!(frame.cursor.map(|place| place.line), Some(2));

    reader.keys("ggdd").await.unwrap();
    reader.keys("q").await.unwrap();

    let asked = until(&mut told, |one| matches!(one, Told::Act(_))).await;
    assert_eq!(asked, Told::Act("reader.leave".into()));
    assert_eq!(reader.text().await.unwrap(), "first\nsecond\nlast");
}

#[tokio::test]
async fn the_window_s_background_is_set_before_the_user_s_configuration() {
    let home = tempfile::tempdir().unwrap();
    let config = home.path().join("XDG_CONFIG_HOME/nvim");
    std::fs::create_dir_all(&config).unwrap();
    std::fs::write(
        config.join("init.lua"),
        "vim.api.nvim_create_autocmd('UIEnter', { callback = function() vim.api.nvim_buf_set_lines(0, 0, -1, false, { vim.o.background }) end })",
    )
    .unwrap();
    let (sent, mut told) = mpsc::unbounded_channel();
    let start = Start {
        background: Some(Background::Light),
        ..Start::default()
    };
    let _editor = Editor::start(nvim(home.path()), "", 40, 5, sent, start)
        .await
        .unwrap();

    until(&mut told, |one| drawn(one) == ["light"]).await;
}
