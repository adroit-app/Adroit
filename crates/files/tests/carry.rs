use std::fs;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};

use adroit_files::{Receiver, send};
use adroit_protocol::file::{Carried, CarriedMessage, Failure, FileReply};

struct Machines {
    _dir: tempfile::TempDir,
    from: PathBuf,
    to: PathBuf,
}

fn machines() -> Machines {
    let dir = tempfile::tempdir().unwrap();
    let (from, to) = (dir.path().join("from"), dir.path().join("to"));
    fs::create_dir(&from).unwrap();
    fs::create_dir(&to).unwrap();
    Machines {
        _dir: dir,
        from,
        to,
    }
}

fn sent(paths: &[PathBuf]) -> Vec<Vec<u8>> {
    let mut messages = Vec::new();
    send(paths, None, |message| {
        messages.push(message);
        true
    });
    messages
}

fn receive(to: &Path, messages: &[Vec<u8>]) -> FileReply {
    let (mut receiver, _) = Receiver::begin(to, &[]).unwrap();
    for message in messages {
        receiver.take(message).unwrap();
    }
    receiver.finish()
}

fn held(folder: &Path) -> Vec<String> {
    let mut names: Vec<_> = fs::read_dir(folder)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().into_string().unwrap())
        .collect();
    names.sort();
    names
}

fn mode(path: PathBuf) -> u32 {
    fs::metadata(path).unwrap().permissions().mode() & 0o777
}

#[test]
fn files_folders_and_links_arrive_as_they_were() {
    let Machines { from, to, .. } = &machines();
    fs::create_dir_all(from.join("docs/空")).unwrap();
    let large: Vec<u8> = (0..3_000_000u32).map(|n| (n % 251) as u8).collect();
    fs::write(from.join("docs/large"), &large).unwrap();
    fs::write(from.join("run.sh"), "#!/bin/sh\n").unwrap();
    fs::set_permissions(from.join("run.sh"), fs::Permissions::from_mode(0o777)).unwrap();
    fs::write(from.join("empty"), "").unwrap();
    symlink("nowhere/at all", from.join("docs/link")).unwrap();

    let reply = receive(
        to,
        &sent(&[from.join("docs"), from.join("run.sh"), from.join("empty")]),
    );

    assert_eq!(
        reply,
        FileReply::Transferred {
            paths: ["docs", "run.sh", "empty"]
                .map(|name| to.join(name).display().to_string())
                .to_vec(),
            skipped: vec![],
            failed: vec![],
        }
    );
    assert!(fs::read(to.join("docs/large")).unwrap() == large);
    assert!(to.join("docs/空").is_dir());
    assert_eq!(
        fs::read_link(to.join("docs/link")).unwrap(),
        Path::new("nowhere/at all")
    );
    assert_eq!(mode(to.join("run.sh")), 0o777);
    assert_eq!(fs::read(to.join("empty")).unwrap(), b"");
    assert_eq!(held(to), ["docs", "empty", "run.sh"]);
}

#[test]
fn a_folder_kept_from_writing_arrives_with_its_contents() {
    let Machines { from, to, .. } = &machines();
    fs::create_dir_all(from.join("fixed/inner")).unwrap();
    fs::write(from.join("fixed/inner/a"), "a").unwrap();
    for path in ["fixed/inner", "fixed"] {
        fs::set_permissions(from.join(path), fs::Permissions::from_mode(0o555)).unwrap();
    }

    receive(to, &sent(&[from.join("fixed")]));

    let modes = ["fixed", "fixed/inner"].map(|path| mode(to.join(path)));
    let text = fs::read_to_string(to.join("fixed/inner/a")).unwrap();
    for folder in [from, to] {
        for path in ["fixed", "fixed/inner"] {
            fs::set_permissions(folder.join(path), fs::Permissions::from_mode(0o755)).unwrap();
        }
    }
    assert_eq!(text, "a");
    assert_eq!(modes, [0o555, 0o555]);
}

#[test]
fn a_name_taken_in_the_folder_is_told_first_and_never_overwritten() {
    let Machines { from, to, .. } = &machines();
    fs::write(from.join("a"), "new").unwrap();
    fs::write(to.join("a"), "kept").unwrap();

    let (_, taken) = Receiver::begin(to, &["a".into(), "b".into()]).unwrap();
    let reply = receive(to, &sent(&[from.join("a")]));

    assert_eq!(taken, ["a"]);
    assert_eq!(
        reply,
        FileReply::Transferred {
            paths: vec![],
            skipped: vec!["a".into()],
            failed: vec![],
        }
    );
    assert_eq!(fs::read_to_string(to.join("a")).unwrap(), "kept");
}

#[test]
fn an_entry_that_cannot_be_read_whole_is_left_out_and_the_rest_arrive() {
    let Machines { from, to, .. } = &machines();
    fs::create_dir(from.join("mixed")).unwrap();
    fs::write(from.join("mixed/a"), "a").unwrap();
    let made = std::process::Command::new("mkfifo")
        .arg(from.join("mixed/pipe"))
        .status()
        .unwrap();
    assert!(made.success());
    fs::write(from.join("b"), "b").unwrap();

    let reply = receive(
        to,
        &sent(&[from.join("mixed"), from.join("gone"), from.join("b")]),
    );

    let FileReply::Transferred { paths, failed, .. } = reply else {
        panic!("{reply:?}");
    };
    assert_eq!(paths, [to.join("b").display().to_string()]);
    let failed: Vec<_> = failed.iter().map(|Failure { path, .. }| path).collect();
    assert_eq!(failed, ["mixed", "gone"]);
    assert_eq!(held(to), ["b"]);
}

#[test]
fn what_did_not_come_whole_leaves_nothing_behind() {
    let Machines { from, to, .. } = &machines();
    fs::create_dir(from.join("docs")).unwrap();
    fs::write(from.join("docs/a"), "a").unwrap();
    fs::write(from.join("first"), "first").unwrap();
    let mut messages = sent(&[from.join("first"), from.join("docs")]);
    messages.pop();

    let reply = receive(to, &messages);

    assert!(
        matches!(reply, FileReply::Transferred { ref paths, .. } if paths.len() == 1),
        "{reply:?}"
    );
    assert_eq!(held(to), ["first"]);
}

#[test]
fn sending_ends_once_nobody_takes_it() {
    let Machines { from, .. } = &machines();
    fs::write(from.join("a"), "a").unwrap();
    fs::write(from.join("b"), "b").unwrap();
    let mut told = 0;

    send(&[from.join("a"), from.join("b")], None, |_| {
        told += 1;
        false
    });

    assert_eq!(told, 1);
}

#[test]
fn nothing_received_is_written_out_of_the_folder() {
    let Machines { to, .. } = &machines();
    let outside = tempfile::tempdir().unwrap();
    let file = |path: &str| {
        CarriedMessage::header(&Carried::File {
            path: path.into(),
            mode: 0o644,
        })
    };
    for path in ["../a", "/a", "d/../../a", "", "d/a", ".."] {
        let (mut receiver, _) = Receiver::begin(to, &[]).unwrap();
        assert!(receiver.take(&file(path)).is_err(), "{path}");
    }

    let (mut receiver, _) = Receiver::begin(to, &[]).unwrap();
    receiver
        .take(&CarriedMessage::header(&Carried::Directory {
            path: "d".into(),
            mode: 0o755,
        }))
        .unwrap();
    receiver
        .take(&CarriedMessage::header(&Carried::Link {
            path: "d/link".into(),
            target: outside.path().display().to_string(),
        }))
        .unwrap();
    assert!(receiver.take(&file("d/link/a")).is_err());
    drop(receiver);
    assert!(held(outside.path()).is_empty());
    assert!(held(to).is_empty());
}

#[test]
fn a_folder_sent_into_itself_ends() {
    let Machines { from, .. } = &machines();
    fs::write(from.join("a"), "a").unwrap();
    let inside = from.join("inside");
    fs::create_dir(&inside).unwrap();
    let (mut receiver, _) = Receiver::begin(&inside, &[]).unwrap();

    let stage = receiver.stage();
    send(std::slice::from_ref(from), Some(&stage), |message| {
        receiver.take(&message).unwrap();
        true
    });

    assert!(
        matches!(receiver.finish(), FileReply::Transferred { ref paths, .. } if paths.len() == 1)
    );
    assert_eq!(fs::read_to_string(inside.join("from/a")).unwrap(), "a");
    assert_eq!(held(&inside.join("from/inside")), [""; 0]);
}
