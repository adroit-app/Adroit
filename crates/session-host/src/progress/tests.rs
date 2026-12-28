use std::io::Write;

use super::*;

fn tally() -> Mutex<Tally> {
    Mutex::new(Tally::new("Convert".into(), None, 0))
}

fn shown(tally: &Mutex<Tally>) -> Value {
    lock(tally).fields()["_meta"]["adroitChat"]["progress"].clone()
}

fn after(lines: &[&str]) -> Value {
    let tally = tally();
    for line in lines {
        lock(&tally).take(line);
    }
    lock(&tally).fields()
}

fn progress(fields: &Value) -> &Value {
    &fields["_meta"]["adroitChat"]["progress"]
}

fn append(path: &Path, text: impl AsRef<[u8]>) {
    OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
        .unwrap()
        .write_all(text.as_ref())
        .unwrap();
}

#[test]
fn each_line_moves_the_row_as_it_says() {
    let fields = after(&["total 4", "> a", "+ a", "> b", "! b", "+", "> c"]);

    assert_eq!(fields["status"], "in_progress");
    assert_eq!(
        progress(&fields),
        &json!({"done":2,"failed":1,"total":4,"now":"c","startedAt":0,"at":0,"failures":["b"]})
    );
}

#[test]
fn an_item_that_ends_leaves_another_still_handled() {
    assert_eq!(progress(&after(&["> a", "> b", "+ a"]))["now"], "b");
    assert_eq!(progress(&after(&["> a", "> b", "+ b"]))["now"], Value::Null);
    assert_eq!(progress(&after(&["> a", "+"]))["now"], Value::Null);
}

#[test]
fn a_handled_count_includes_the_items_that_failed() {
    let fields = after(&["! a", "= 10"]);
    assert_eq!(progress(&fields)["done"], 9);
    assert_eq!(progress(&fields)["failed"], 1);
}

#[test]
fn a_line_that_says_nothing_known_changes_nothing() {
    for line in [
        "",
        " ",
        "a",
        "+a",
        "= many",
        "= -1",
        "= 9007199254740992",
        "total",
        "total 0",
        "total 1.5",
        "done already",
        "Done",
        "\u{fffd}",
    ] {
        assert_eq!(after(&[line]), after(&[]), "{line:?}");
    }
}

#[test]
fn a_total_smaller_than_what_was_handled_grows_with_it() {
    assert_eq!(progress(&after(&["total 1", "+", "!"]))["total"], 2);
}

#[test]
fn a_script_that_is_through_completed_or_failed_and_says_no_more() {
    let fields = after(&["> a", "+ a", "> b", "done", "! late"]);
    assert_eq!(fields["status"], "completed");
    assert_eq!(progress(&fields)["now"], Value::Null);
    assert_eq!(progress(&fields)["failed"], 0);
    let fields = after(&["! a", "done"]);
    assert_eq!(fields["status"], "failed");
    assert_eq!(progress(&fields).get("stopped"), None);
}

#[test]
fn a_row_cut_off_is_stopped_unless_every_item_was_handled() {
    for (lines, status, stopped) in [
        (&["total 2", "+"][..], "failed", json!(true)),
        (&["+"], "failed", json!(true)),
        (&["total 2", "+", "+"], "completed", Value::Null),
        (&["total 2", "+", "!"], "failed", Value::Null),
    ] {
        let tally = tally();
        for line in lines {
            lock(&tally).take(line);
        }
        lock(&tally).cut_off();
        let fields = lock(&tally).fields();
        assert_eq!(fields["status"], status, "{lines:?}");
        assert_eq!(progress(&fields)["stopped"], stopped, "{lines:?}");
    }
}

#[test]
fn names_are_shown_on_one_plain_line_of_bounded_length_and_the_first_hundred_failures_kept() {
    let long = "x".repeat(5000);
    let mut lines = vec![
        "! \u{1b}[31mred\u{7}\tone ".to_string(),
        format!("! {long}"),
    ];
    lines.extend((0..200).map(|n| format!("! {n}")));
    let lines: Vec<&str> = lines.iter().map(String::as_str).collect();
    let fields = after(&lines);
    let failures = progress(&fields)["failures"].as_array().unwrap();

    assert_eq!(failures[0], "[31mred one");
    assert_eq!(failures[1].as_str().unwrap().len(), 200);
    assert_eq!(failures.len(), 100);
    assert_eq!(progress(&fields)["failed"], 202);
}

#[test]
fn a_file_is_read_as_it_grows_whatever_its_lines_are_cut_into() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("p");
    let mut source = Source::new(path.clone());
    let tally = tally();

    assert_eq!(source.look(&tally, 1).unwrap(), Look::Nothing, "no file");
    append(&path, "+ a\r\n+ b\n! c");
    assert_eq!(source.look(&tally, 2).unwrap(), Look::Said);
    assert_eq!(shown(&tally)["done"], 2);
    assert_eq!(shown(&tally)["failed"], 0, "the last line has not ended");
    append(&path, "at\nnoise\n");
    assert_eq!(source.look(&tally, 3).unwrap(), Look::Said);
    assert_eq!(shown(&tally)["failures"], json!(["cat"]));
    append(&path, "noise\n");
    assert_eq!(source.look(&tally, 4).unwrap(), Look::Nothing);
    assert_eq!(shown(&tally)["at"], 3, "noise is no sign of the script");
}

#[test]
fn a_line_that_is_not_utf_8_or_very_long_still_counts_once() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("p");
    let mut source = Source::new(path.clone());
    let tally = tally();
    append(&path, b"! caf\xe9\n");
    append(&path, format!("+ {}\n", "+ \r".repeat(700_000)));
    append(&path, "+ last\n");

    while source.look(&tally, 1).unwrap() == Look::Said || shown(&tally)["done"] != 2 {}

    assert_eq!(shown(&tally)["failures"], json!(["caf\u{fffd}"]));
    assert_eq!(shown(&tally)["done"], 2);
}

#[test]
fn a_file_removed_ends_with_what_was_last_written_to_it() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("p");
    let mut source = Source::new(path.clone());
    let tally = tally();
    append(&path, "+ a\n");
    source.look(&tally, 1).unwrap();
    append(&path, "+ b\n+ c");
    std::fs::remove_file(&path).unwrap();

    assert_eq!(source.look(&tally, 2).unwrap(), Look::Gone);
    assert_eq!(shown(&tally)["done"], 3);
}

#[test]
fn a_file_removed_is_read_to_its_end_however_much_was_left() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("p");
    let mut source = Source::new(path.clone());
    let tally = tally();
    append(&path, "+ a\n");
    source.look(&tally, 1).unwrap();
    append(&path, "+ a\n".repeat(600_000));
    append(&path, "done\n");
    std::fs::remove_file(&path).unwrap();

    while source.look(&tally, 2).unwrap() != Look::Gone {}

    assert_eq!(shown(&tally)["done"], 600_001);
    assert_eq!(lock(&tally).fields()["status"], "completed");
}

#[test]
fn a_file_emptied_is_shown_so_before_anything_more_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("p");
    let mut source = Source::new(path.clone());
    let tally = tally();
    append(&path, "+ a\n");
    source.look(&tally, 1).unwrap();
    std::fs::write(&path, "").unwrap();

    assert_eq!(source.look(&tally, 2).unwrap(), Look::Said);
    assert_eq!(shown(&tally)["done"], 0);
    assert_eq!(source.look(&tally, 3).unwrap(), Look::Nothing);
}

#[test]
fn a_file_emptied_or_replaced_starts_the_count_over() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("p");
    let mut source = Source::new(path.clone());
    let tally = tally();
    append(&path, "total 9\n+ a\n! b\n+ partial");
    source.look(&tally, 1).unwrap();
    std::fs::write(&path, "+ c\n").unwrap();
    source.look(&tally, 2).unwrap();
    assert_eq!(
        shown(&tally),
        json!({"done":1,"failed":0,"total":9,"now":null,"startedAt":0,"at":2})
    );

    let other = dir.path().join("other");
    append(&other, "+ d\n+ e\n+ f\n");
    std::fs::rename(&other, &path).unwrap();
    source.look(&tally, 3).unwrap();
    assert_eq!(shown(&tally)["done"], 3);
}

#[test]
fn only_a_regular_file_is_read_and_a_pipe_is_not_waited_on() {
    use std::os::unix::ffi::OsStrExt;
    let dir = tempfile::tempdir().unwrap();
    let secret = dir.path().join("secret");
    append(&secret, "+ a\n");
    let link = dir.path().join("link");
    std::os::unix::fs::symlink(&secret, &link).unwrap();
    let pipe = dir.path().join("pipe");
    let name = std::ffi::CString::new(pipe.as_os_str().as_bytes()).unwrap();
    assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o600) }, 0);
    let folder = dir.path().join("folder");
    std::fs::create_dir(&folder).unwrap();

    for path in [&link, &pipe, &folder, &PathBuf::from("/dev/zero")] {
        let tally = tally();
        let look = Source::new(path.clone()).look(&tally, 1).unwrap();
        assert_eq!(look, Look::Nothing, "{}", path.display());
        assert_eq!(shown(&tally)["done"], 0, "{}", path.display());
    }
    // As when one takes the file's place between the look and the opening.
    assert!(open(&link).is_err());
    assert!(open(&pipe).unwrap().is_none());
}

#[test]
fn one_look_reads_only_so_much_of_a_file() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("p");
    append(&path, "+ a\n".repeat(1 << 20));
    let tally = tally();
    let mut source = Source::new(path);

    source.look(&tally, 1).unwrap();
    assert_eq!(shown(&tally)["done"], 1 << 18);
    for _ in 0..3 {
        source.look(&tally, 1).unwrap();
    }
    assert_eq!(shown(&tally)["done"], 1 << 20);
}

#[test]
fn a_row_followed_for_ten_hours_leaves_most_of_the_log_to_the_conversation() {
    let mut tally = Tally::new("Convert".into(), Some(100_000), 0);
    for n in 0..100 {
        tally.take(&format!("! images/holiday-{n}.png"));
    }
    let mut passed = Duration::ZERO;
    assert_eq!(tally.pause(), Duration::from_millis(500));
    while passed < Duration::from_secs(36_000) {
        update("row", &mut tally);
        assert!(tally.pause() <= Duration::from_secs(10));
        passed += tally.pause();
    }
    assert!(tally.logged < 16 << 20, "{} bytes", tally.logged);
}

type Told = tokio::sync::mpsc::UnboundedReceiver<String>;

fn start(rows: &mut Rows, file: &Path, total: Option<u64>) -> (Result<Shown, String>, Told) {
    let (tell, told) = tokio::sync::mpsc::unbounded_channel();
    let started = rows.start("Convert", file.into(), total, move |id| {
        tell.send(id).is_ok()
    });
    (started.map(|(shown, _)| shown), told)
}

async fn next(told: &mut Told) -> String {
    tokio::time::timeout(Duration::from_secs(10), told.recv())
        .await
        .expect("the row is shown in time")
        .expect("the row runs")
}

#[tokio::test]
async fn naming_a_running_row_s_file_again_changes_that_row() {
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("p");
    let mut rows = Rows::new(SILENCE);
    let (first, mut told) = start(&mut rows, &file, Some(3));
    let first = first.unwrap();
    let started = lock(&rows.rows[&first.id].tally).fields();
    let started = progress(&started)["startedAt"].clone();
    append(&file, "+ a\n");
    next(&mut told).await;

    let (again, update) = rows
        .start("Resize", file.clone(), None, |_| unreachable!())
        .unwrap();
    assert_eq!((again.id, again.updated), (first.id.clone(), true));
    assert_eq!(update.fields["title"], "Resize");
    assert_eq!(progress(&update.fields)["total"], 3);
    assert_eq!(progress(&update.fields)["done"], 1);

    append(&file, "done\n");
    next(&mut told).await;
    let ended = rows.show(&first.id).unwrap().fields;
    assert_eq!(ended["status"], "completed");
    assert!(started.as_u64().unwrap() > 0);
    assert_eq!(progress(&ended)["startedAt"], started);
    assert!(rows.show(&first.id).is_none(), "it is let go");
    let (new, _told) = start(&mut rows, &file, None);
    assert!(!new.unwrap().updated);
}

#[tokio::test]
async fn a_row_whose_file_stays_silent_is_stopped() {
    let dir = tempfile::tempdir().unwrap();
    let mut rows = Rows::new(Duration::from_millis(300));
    let (shown, mut told) = start(&mut rows, &dir.path().join("never"), None);
    let id = next(&mut told).await;
    assert_eq!(id, shown.unwrap().id);
    let fields = rows.show(&id).unwrap().fields;
    assert_eq!(fields["status"], "failed");
    assert_eq!(progress(&fields)["stopped"], true);
}

#[tokio::test]
async fn only_so_many_rows_run_at_once_and_unusable_ones_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let mut rows = Rows::new(SILENCE);
    for (title, file, total) in [
        (" \n", dir.path().join("p"), None),
        ("Convert", PathBuf::from("p"), None),
        ("Convert", dir.path().join("p"), Some(0)),
    ] {
        assert!(rows.start(title, file, total, |_| true).is_err());
    }
    for n in 0..8 {
        assert!(
            start(&mut rows, &dir.path().join(n.to_string()), None)
                .0
                .is_ok()
        );
    }
    let refused = start(&mut rows, &dir.path().join("8"), None).0.unwrap_err();
    assert!(refused.contains("once one ends"), "{refused}");
    assert!(
        start(&mut rows, &dir.path().join("3"), None)
            .0
            .unwrap()
            .updated
    );

    let ended = rows.end();
    assert_eq!(ended.len(), 8);
    assert!(
        ended
            .iter()
            .all(|row| progress(&row.fields)["stopped"] == true)
    );
    assert!(start(&mut rows, &dir.path().join("8"), None).0.is_ok());
}
