//! Trashing goes to the user's own trash, so it is tried only where that
//! trash can be pointed at a folder of the test's: under freedesktop.org's
//! layout, through `XDG_DATA_HOME`. Alone in its file, the test is alone in
//! its process to change the environment.
#![cfg(target_os = "linux")]

use std::fs;

use adroit_files::trash;
use adroit_protocol::file::FileReply;

#[test]
fn trashed_entries_leave_their_folder_for_the_trash_one_by_one() {
    let dir = tempfile::tempdir().unwrap();
    let data = dir.path().join("data");
    fs::create_dir(&data).unwrap();
    // SAFETY: this file's only test runs alone in its process.
    unsafe { std::env::set_var("XDG_DATA_HOME", &data) };
    fs::create_dir(dir.path().join("work")).unwrap();
    let (note, folder) = (
        dir.path().join("work/note.md"),
        dir.path().join("work/docs"),
    );
    fs::write(&note, "note").unwrap();
    fs::create_dir(&folder).unwrap();

    let missing = dir.path().join("work/gone.md");
    let reply = trash(&[note.clone(), missing.clone(), folder.clone()]);

    let FileReply::Trashed { paths, failed } = reply else {
        panic!("{reply:?}");
    };
    assert_eq!(
        paths,
        [note.display().to_string(), folder.display().to_string()]
    );
    assert_eq!(
        failed
            .iter()
            .map(|one| one.path.clone())
            .collect::<Vec<_>>(),
        [missing.display().to_string()],
        "one that cannot go keeps none of the rest back"
    );
    assert!(!note.exists() && !folder.exists());
    assert_eq!(
        fs::read_to_string(data.join("Trash/files/note.md")).unwrap(),
        "note"
    );
    assert!(data.join("Trash/info/note.md.trashinfo").is_file());
}
