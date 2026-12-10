use std::fs;

use adroit_files::create;
use adroit_protocol::file::FileReply;

#[test]
fn a_nested_file_is_created_empty_below_the_chosen_folder() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("new/日本語.md");
    assert_eq!(
        create(dir.path(), "new/日本語.md", false),
        FileReply::Created {
            path: path.display().to_string(),
            directory: false,
        }
    );
    assert!(path.is_file());
    assert_eq!(fs::read(path).unwrap(), b"");
}

#[test]
fn a_directory_is_requested_explicitly_or_by_a_trailing_slash() {
    let dir = tempfile::tempdir().unwrap();
    for (name, directory) in [("explicit", true), ("nested/trailing/", false)] {
        assert!(matches!(
            create(dir.path(), name, directory),
            FileReply::Created {
                directory: true,
                ..
            }
        ));
        assert!(dir.path().join(name).is_dir());
    }
}

#[test]
fn existing_files_and_directories_are_never_overwritten() {
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("keep"), b"original bytes").unwrap();
    fs::create_dir(dir.path().join("folder")).unwrap();
    for (name, directory) in [
        ("keep", false),
        ("keep", true),
        ("folder", true),
        ("keep/child", false),
    ] {
        assert!(matches!(
            create(dir.path(), name, directory),
            FileReply::Refused { .. }
        ));
    }
    assert_eq!(
        fs::read(dir.path().join("keep")).unwrap(),
        b"original bytes"
    );
    assert!(dir.path().join("folder").is_dir());
}

#[test]
fn invalid_names_are_refused_before_any_parent_directory_is_made() {
    let dir = tempfile::tempdir().unwrap();
    for name in [
        "",
        ".",
        "..",
        "../outside",
        "/absolute",
        "safe/../../outside",
        "safe/./child",
        "safe/\0bad",
    ] {
        assert!(
            matches!(create(dir.path(), name, false), FileReply::Refused { .. }),
            "{name:?}"
        );
        assert!(!dir.path().join("safe").exists());
    }
    assert!(matches!(
        create(std::path::Path::new("relative"), "new", false),
        FileReply::Refused { .. }
    ));
}

#[cfg(unix)]
#[test]
fn links_within_a_name_cannot_redirect_creation() {
    use std::os::unix::fs::symlink;
    let dir = tempfile::tempdir().unwrap();
    let outside = tempfile::tempdir().unwrap();
    fs::write(outside.path().join("keep"), b"outside original").unwrap();
    symlink(outside.path(), dir.path().join("link")).unwrap();
    symlink(outside.path().join("keep"), dir.path().join("leaf")).unwrap();
    for name in ["link/new", "leaf"] {
        assert!(matches!(
            create(dir.path(), name, false),
            FileReply::Refused { .. }
        ));
    }
    assert!(!outside.path().join("new").exists());
    assert_eq!(
        fs::read(outside.path().join("keep")).unwrap(),
        b"outside original"
    );
    assert!(
        fs::symlink_metadata(dir.path().join("leaf"))
            .unwrap()
            .is_symlink()
    );
}

#[cfg(unix)]
#[test]
fn a_folder_selected_through_a_link_is_itself_an_allowed_destination() {
    let dir = tempfile::tempdir().unwrap();
    let selected = tempfile::tempdir().unwrap();
    let link = dir.path().join("selected");
    std::os::unix::fs::symlink(selected.path(), &link).unwrap();
    assert!(matches!(
        create(&link, "new", false),
        FileReply::Created { .. }
    ));
    assert!(selected.path().join("new").is_file());
}
