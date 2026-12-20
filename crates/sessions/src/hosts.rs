//! The copies of the program session hosts run from.
//!
//! A session host runs from a copy of the program kept in the state folder,
//! one per version, named by its contents; never from where the program is
//! installed. Updating the program replaces it where it is installed, and a
//! host running from there would lose the file it runs from, so a session
//! goes on with the version it started with, and the next one starts with
//! the new.

use std::collections::BTreeSet;
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

/// Copies `program` into `hosts` unless a copy of it is there already, and
/// returns the copy's path.
pub fn install(program: &Path, hosts: &Path) -> io::Result<PathBuf> {
    // Hashed as it is read: the program is large, and every server that
    // starts reads it before it listens.
    let digest = {
        let mut file = std::fs::File::open(program)?;
        let mut digest = Sha256::new();
        let mut chunk = vec![0; 1 << 20];
        loop {
            match file.read(&mut chunk)? {
                0 => break digest,
                read => digest.update(&chunk[..read]),
            }
        }
    };
    let name = program
        .file_name()
        .ok_or_else(|| io::Error::other("the program has no file name"))?;
    // Long enough that two versions never share a folder.
    let version = hex::encode(&digest.finalize()[..16]);
    let folder = hosts.join(version);
    let copy = folder.join(name);
    if copy.exists() {
        return Ok(copy);
    }
    std::fs::create_dir_all(hosts)?;
    // Made aside and renamed into place, so a copy that exists is whole,
    // even when two servers install at once.
    let aside = tempfile::tempdir_in(hosts)?;
    std::fs::copy(program, aside.path().join(name))?;
    match std::fs::rename(aside.path(), &folder) {
        Ok(()) => {
            // Renamed away: there is nothing left for the guard to remove.
            let _ = aside.keep();
        }
        Err(_) if copy.exists() => {}
        Err(e) => return Err(e),
    }
    Ok(copy)
}

/// Removes every copy in `hosts` but those in `keep`, whose paths may lead
/// there through a link.
pub fn sweep(hosts: &Path, keep: &BTreeSet<PathBuf>) -> io::Result<()> {
    // One that is gone needs no keeping.
    let keep: BTreeSet<PathBuf> = keep
        .iter()
        .filter_map(|copy| copy.parent()?.canonicalize().ok())
        .collect();
    let entries = match std::fs::read_dir(hosts) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    for entry in entries {
        let folder = entry?.path();
        if !keep.contains(&folder.canonicalize()?) {
            std::fs::remove_dir_all(&folder)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use std::collections::BTreeSet;
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    fn program(dir: &Path, content: &str) -> PathBuf {
        let path = dir.join("adroit");
        std::fs::write(&path, content).unwrap();
        std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
        path
    }

    #[test]
    fn the_copy_holds_the_program_and_can_be_run() {
        let dir = tempfile::tempdir().unwrap();
        let hosts = dir.path().join("hosts");
        let original = program(dir.path(), "#!/bin/sh\necho host\n");

        let copy = install(&original, &hosts).unwrap();

        assert!(copy.starts_with(&hosts));
        assert_eq!(copy.file_name(), original.file_name());
        assert_eq!(
            std::fs::read(&copy).unwrap(),
            std::fs::read(&original).unwrap()
        );
        let mode = std::fs::metadata(&copy).unwrap().permissions().mode();
        assert_eq!(mode & 0o111, 0o111);
        let ran = std::process::Command::new(&copy).output().unwrap();
        assert_eq!(ran.stdout, b"host\n");
    }

    #[test]
    fn the_same_program_installs_to_the_same_copy() {
        let dir = tempfile::tempdir().unwrap();
        let hosts = dir.path().join("hosts");
        let original = program(dir.path(), "one");

        assert_eq!(
            install(&original, &hosts).unwrap(),
            install(&original, &hosts).unwrap()
        );
    }

    #[test]
    fn an_updated_program_gets_a_copy_of_its_own_beside_the_old_one() {
        let dir = tempfile::tempdir().unwrap();
        let hosts = dir.path().join("hosts");
        let old = install(&program(dir.path(), "one"), &hosts).unwrap();

        let new = install(&program(dir.path(), "two"), &hosts).unwrap();

        assert_ne!(old, new);
        assert_eq!(std::fs::read(&old).unwrap(), b"one");
        assert_eq!(std::fs::read(&new).unwrap(), b"two");
    }

    #[test]
    fn a_sweep_removes_every_copy_no_host_runs() {
        let dir = tempfile::tempdir().unwrap();
        let hosts = dir.path().join("hosts");
        let old = install(&program(dir.path(), "one"), &hosts).unwrap();
        let running = install(&program(dir.path(), "two"), &hosts).unwrap();
        let new = install(&program(dir.path(), "three"), &hosts).unwrap();

        sweep(&hosts, &BTreeSet::from([running.clone(), new.clone()])).unwrap();

        assert!(!old.exists());
        assert!(!old.parent().unwrap().exists());
        assert!(running.exists());
        assert!(new.exists());
    }

    #[test]
    fn a_sweep_keeps_a_copy_named_through_a_link() {
        let dir = tempfile::tempdir().unwrap();
        let hosts = dir.path().join("now/hosts");
        std::os::unix::fs::symlink("now", dir.path().join("before")).unwrap();
        let running = install(&program(dir.path(), "one"), &hosts).unwrap();
        let named = dir
            .path()
            .join("before")
            .join(running.strip_prefix(dir.path().join("now")).unwrap());

        sweep(&hosts, &BTreeSet::from([named])).unwrap();

        assert!(running.exists());
    }

    #[test]
    fn a_sweep_of_a_folder_that_does_not_exist_does_nothing() {
        let dir = tempfile::tempdir().unwrap();

        sweep(&dir.path().join("hosts"), &BTreeSet::new()).unwrap();
    }
}
