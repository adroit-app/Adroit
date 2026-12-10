use std::fs;

use adroit_files::{transfer, trash};
use adroit_protocol::file::FileReply;

fn names(paths: &[String]) -> Vec<String> {
    paths
        .iter()
        .map(|path| {
            std::path::Path::new(path)
                .file_name()
                .unwrap()
                .to_string_lossy()
                .into_owned()
        })
        .collect()
}

#[test]
fn files_and_folders_are_copied_whole_into_the_chosen_folder() {
    let dir = tempfile::tempdir().unwrap();
    let (from, to) = (dir.path().join("from"), dir.path().join("to"));
    fs::create_dir_all(from.join("docs/deep")).unwrap();
    fs::create_dir(&to).unwrap();
    fs::write(from.join("note.md"), "note").unwrap();
    fs::write(from.join("docs/deep/日本語.md"), "deep").unwrap();

    let reply = transfer(&[from.join("note.md"), from.join("docs")], &to, false);

    let FileReply::Transferred { paths, skipped, .. } = reply else {
        panic!("{reply:?}");
    };
    assert_eq!(names(&paths), ["note.md", "docs"]);
    assert!(skipped.is_empty());
    assert_eq!(
        fs::read_to_string(to.join("docs/deep/日本語.md")).unwrap(),
        "deep"
    );
    assert!(from.join("note.md").exists(), "a copy leaves its source");
}

#[test]
fn a_move_takes_the_source_away() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("to")).unwrap();
    fs::write(dir.path().join("note.md"), "note").unwrap();

    let reply = transfer(&[dir.path().join("note.md")], &dir.path().join("to"), true);

    assert!(matches!(reply, FileReply::Transferred { ref skipped, .. } if skipped.is_empty()));
    assert!(!dir.path().join("note.md").exists());
    assert_eq!(
        fs::read_to_string(dir.path().join("to/note.md")).unwrap(),
        "note"
    );
}

#[test]
fn a_name_taken_in_the_folder_is_skipped_and_never_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("to")).unwrap();
    fs::write(dir.path().join("note.md"), "new").unwrap();
    fs::write(dir.path().join("to/note.md"), "kept").unwrap();

    for moving in [false, true] {
        let reply = transfer(
            &[dir.path().join("note.md")],
            &dir.path().join("to"),
            moving,
        );
        let FileReply::Transferred { paths, skipped, .. } = reply else {
            panic!("{reply:?}");
        };
        assert!(paths.is_empty());
        assert_eq!(names(&skipped), ["note.md"]);
    }
    assert_eq!(
        fs::read_to_string(dir.path().join("to/note.md")).unwrap(),
        "kept"
    );
    assert!(dir.path().join("note.md").exists());
}

#[test]
fn a_folder_is_never_put_inside_itself() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir_all(dir.path().join("a/b")).unwrap();

    for moving in [false, true] {
        let reply = transfer(&[dir.path().join("a")], &dir.path().join("a/b"), moving);
        assert!(matches!(reply, FileReply::Refused { .. }), "{reply:?}");
    }
    assert!(dir.path().join("a/b").is_dir());
    assert!(!dir.path().join("a/b/a").exists());
}

#[test]
fn a_link_is_copied_as_a_link_and_not_followed() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("to")).unwrap();
    fs::write(dir.path().join("target"), "secret").unwrap();
    std::os::unix::fs::symlink(dir.path().join("target"), dir.path().join("link")).unwrap();

    transfer(&[dir.path().join("link")], &dir.path().join("to"), false);

    let copied = dir.path().join("to/link");
    assert!(
        fs::symlink_metadata(&copied)
            .unwrap()
            .file_type()
            .is_symlink()
    );
    assert_eq!(fs::read_link(copied).unwrap(), dir.path().join("target"));
}

#[test]
fn relative_paths_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    assert!(matches!(
        transfer(&["note.md".into()], dir.path(), false),
        FileReply::Refused { .. }
    ));
    assert!(matches!(
        transfer(&[dir.path().join("x")], std::path::Path::new("to"), false),
        FileReply::Refused { .. }
    ));
    assert!(matches!(
        trash(&["note.md".into()]),
        FileReply::Refused { .. }
    ));
}

#[test]
fn a_folder_kept_from_writing_is_copied_with_its_contents_and_its_mode() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir_all(dir.path().join("kept")).unwrap();
    fs::create_dir(dir.path().join("to")).unwrap();
    fs::write(dir.path().join("kept/note.md"), "note").unwrap();
    fs::set_permissions(dir.path().join("kept"), fs::Permissions::from_mode(0o555)).unwrap();

    let reply = transfer(&[dir.path().join("kept")], &dir.path().join("to"), false);

    let copied = dir.path().join("to/kept");
    let mode = fs::metadata(&copied).map(|m| m.permissions().mode() & 0o777);
    for folder in [dir.path().join("kept"), copied.clone()] {
        let _ = fs::set_permissions(folder, fs::Permissions::from_mode(0o755));
    }
    assert!(
        matches!(reply, FileReply::Transferred { ref failed, .. } if failed.is_empty()),
        "{reply:?}"
    );
    assert_eq!(mode.unwrap(), 0o555);
    assert_eq!(fs::read_to_string(copied.join("note.md")).unwrap(), "note");
}

#[test]
fn what_is_neither_a_file_a_folder_nor_a_link_fails_alone_and_the_rest_goes_on() {
    let dir = tempfile::tempdir().unwrap();
    fs::create_dir(dir.path().join("to")).unwrap();
    let fifo = dir.path().join("pipe");
    let name = std::ffi::CString::new(fifo.to_str().unwrap()).unwrap();
    // SAFETY: name is a NUL-terminated path.
    assert_eq!(unsafe { libc::mkfifo(name.as_ptr(), 0o644) }, 0);
    fs::write(dir.path().join("note.md"), "note").unwrap();

    let reply = transfer(
        &[fifo.clone(), dir.path().join("note.md")],
        &dir.path().join("to"),
        false,
    );

    let FileReply::Transferred { paths, failed, .. } = reply else {
        panic!("{reply:?}");
    };
    assert_eq!(names(&paths), ["note.md"]);
    assert_eq!(
        failed
            .iter()
            .map(|one| one.path.clone())
            .collect::<Vec<_>>(),
        [fifo.display().to_string()]
    );
    assert!(!dir.path().join("to/pipe").exists());
}
