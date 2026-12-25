//! Carrying what the user chose to another machine: one machine sends it as
//! messages, a window passes them on, and the other machine takes them in.

use std::collections::HashSet;
use std::fs::{self, File, Metadata};
use std::io::{self, Read, Write};
use std::path::{Component, Path, PathBuf};

use adroit_protocol::blob::BLOB_PIECE;
use adroit_protocol::file::{Carried, CarriedMessage, Failure, FileReply};

use crate::transfer::{into_folder, platform};

/// Where what arrives is kept until it is whole, beside where it goes.
const STAGE: &str = ".adroit-carry-";

enum Stop {
    /// Nobody takes the messages any more.
    Gone,
    Failed(String),
}

impl From<io::Error> for Stop {
    fn from(error: io::Error) -> Self {
        Self::Failed(error.to_string())
    }
}

/// Gives `put` each of `paths` as messages, down through folders, with links
/// as links, until it returns false. One that cannot be read is told and the
/// rest still go. What is named `stage` is left out: the folder the other
/// machine takes them into, which on the same disk would be sent as it grows.
/// Reading blocks.
pub fn send(paths: &[PathBuf], stage: Option<&str>, mut put: impl FnMut(Vec<u8>) -> bool) {
    for path in paths {
        let name = path
            .file_name()
            .unwrap_or(path.as_os_str())
            .to_string_lossy()
            .into_owned();
        let sent = if path.is_absolute() && path.file_name().is_some() {
            text(path.file_name().unwrap_or_default())
                .and_then(|name| send_entry(path, name, stage, &mut put))
        } else {
            Err(Stop::Failed("it is not an absolute path".into()))
        };
        let end = match sent {
            Ok(()) => Carried::Whole { name },
            Err(Stop::Failed(reason)) => Carried::Failed { name, reason },
            Err(Stop::Gone) => return,
        };
        if !put(CarriedMessage::header(&end)) {
            return;
        }
    }
}

fn text(name: &std::ffi::OsStr) -> Result<String, Stop> {
    name.to_str()
        .map(str::to_owned)
        .ok_or_else(|| Stop::Failed(format!("{} is not UTF-8", name.to_string_lossy())))
}

fn send_entry(
    source: &Path,
    path: String,
    stage: Option<&str>,
    put: &mut impl FnMut(Vec<u8>) -> bool,
) -> Result<(), Stop> {
    let mut tell = |message: Vec<u8>| {
        if put(message) {
            Ok(())
        } else {
            Err(Stop::Gone)
        }
    };
    let named = |error: io::Error| Stop::Failed(format!("{}: {error}", source.display()));
    let meta = fs::symlink_metadata(source).map_err(named)?;
    let what = meta.file_type();
    if what.is_symlink() {
        let target = text(fs::read_link(source).map_err(named)?.as_os_str())?;
        return tell(CarriedMessage::header(&Carried::Link { path, target }));
    }
    if what.is_dir() {
        tell(CarriedMessage::header(&Carried::Directory {
            path: path.clone(),
            mode: mode(&meta),
        }))?;
        for entry in fs::read_dir(source).map_err(named)? {
            let entry = entry.map_err(named)?;
            let name = text(&entry.file_name())?;
            if Some(name.as_str()) == stage {
                continue;
            }
            send_entry(&entry.path(), format!("{path}/{name}"), stage, put)?;
        }
        return Ok(());
    }
    if !what.is_file() {
        return Err(Stop::Failed(format!(
            "{} is neither a file, a directory nor a link",
            source.display()
        )));
    }
    let file = platform::file(source).map_err(named)?;
    let meta = file.metadata().map_err(named)?;
    if !meta.is_file() {
        return Err(Stop::Failed(format!(
            "{} is no longer a file",
            source.display()
        )));
    }
    tell(CarriedMessage::header(&Carried::File {
        path,
        mode: mode(&meta),
    }))?;
    // No more than it held when opened: one that is written to all the while
    // would never end.
    let mut left = file.take(meta.len());
    loop {
        let mut message = CarriedMessage::bytes();
        let read = left
            .by_ref()
            .take(BLOB_PIECE as u64)
            .read_to_end(&mut message)
            .map_err(named)?;
        if read == 0 {
            return Ok(());
        }
        tell(message)?;
    }
}

/// Takes in, in a folder, what [`send`] sent on another machine. Each of the
/// entries sent is put in the folder once it came whole; what did not is gone
/// when this is dropped.
pub struct Receiver {
    folder: PathBuf,
    /// `folder` with its links resolved as this began.
    inside: PathBuf,
    into: File,
    stage: tempfile::TempDir,
    current: Option<Current>,
    done: Vec<String>,
    skipped: Vec<String>,
    failed: Vec<Failure>,
}

/// The entry being taken in, of those that were sent.
struct Current {
    name: String,
    /// The directories made for it. Nothing is written but in these, so that
    /// a link sent before cannot lead a later path out of them.
    directories: Vec<(PathBuf, u32)>,
    known: HashSet<PathBuf>,
    file: Option<File>,
    problem: Option<String>,
}

impl Receiver {
    /// Takes in what comes into `folder`. Also gives those of `names` taken
    /// there, which need not be sent. Reading and writing block.
    pub fn begin(folder: &Path, names: &[String]) -> Result<(Self, Vec<String>), String> {
        let (inside, into) = into_folder(folder)?;
        let taken = names
            .iter()
            .filter(|name| fs::symlink_metadata(inside.join(name)).is_ok())
            .cloned()
            .collect();
        let stage = tempfile::Builder::new()
            .prefix(STAGE)
            .rand_bytes(16)
            .tempdir_in(&inside)
            .map_err(|e| e.to_string())?;
        Ok((
            Self {
                folder: folder.to_path_buf(),
                inside,
                into,
                stage,
                current: None,
                done: Vec::new(),
                skipped: Vec::new(),
                failed: Vec::new(),
            },
            taken,
        ))
    }

    /// The name of the folder what comes is kept in until it is whole.
    pub fn stage(&self) -> String {
        self.stage
            .path()
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    }

    /// Takes in the next message; refused when it is not one [`send`] makes.
    /// Writing blocks.
    pub fn take(&mut self, message: &[u8]) -> Result<(), String> {
        match CarriedMessage::parse(message)? {
            CarriedMessage::Bytes(bytes) => {
                let current = self.current.as_mut().ok_or("bytes came for no file")?;
                if current.problem.is_none() {
                    let file = current.file.as_mut().ok_or("bytes came for no file")?;
                    if let Err(error) = file.write_all(bytes) {
                        current.fail(error);
                    }
                }
                Ok(())
            }
            CarriedMessage::Header(Carried::Whole { name }) => {
                let current = self.ended(&name)?.ok_or("nothing came of what ended")?;
                self.place(current);
                Ok(())
            }
            CarriedMessage::Header(Carried::Failed { name, reason }) => {
                if self.ended(&name)?.is_some() {
                    discard(&self.stage.path().join(&name));
                }
                self.failed.push(Failure { path: name, reason });
                Ok(())
            }
            CarriedMessage::Header(Carried::File { path, mode }) => {
                self.make(&path, |current, at, _| {
                    current.file = Some(platform::new_file(at, mode & 0o777)?);
                    Ok(())
                })
            }
            CarriedMessage::Header(Carried::Directory { path, mode }) => {
                self.make(&path, |current, at, path| {
                    platform::new_folder(at)?;
                    current.directories.push((path.to_path_buf(), mode & 0o777));
                    current.known.insert(path.to_path_buf());
                    Ok(())
                })
            }
            CarriedMessage::Header(Carried::Link { path, target }) => {
                self.make(&path, |_, at, _| platform::new_link(&target, at))
            }
        }
    }

    /// What was put in the folder, with those not put there by the names they
    /// were sent under.
    pub fn finish(self) -> FileReply {
        FileReply::Transferred {
            paths: self.done,
            skipped: self.skipped,
            failed: self.failed,
        }
    }

    fn make(
        &mut self,
        path: &str,
        making: impl FnOnce(&mut Current, &Path, &Path) -> io::Result<()>,
    ) -> Result<(), String> {
        let path = Path::new(path);
        let mut parts = path.components();
        let name = match parts.next() {
            Some(Component::Normal(name)) => name.to_string_lossy().into_owned(),
            _ => return Err(format!("{} leads out of the folder", path.display())),
        };
        if parts.any(|part| !matches!(part, Component::Normal(_))) {
            return Err(format!("{} leads out of the folder", path.display()));
        }
        let first = path.parent().is_none_or(|parent| parent == Path::new(""));
        if first && self.current.is_none() {
            self.current = Some(Current {
                name: name.clone(),
                directories: Vec::new(),
                known: HashSet::new(),
                file: None,
                problem: None,
            });
        } else if first {
            return Err(format!("{name} came before the last one ended"));
        }
        let current = self
            .current
            .as_mut()
            .filter(|current| current.name == name)
            .ok_or_else(|| format!("{} came for nothing begun", path.display()))?;
        current.file = None;
        if current.problem.is_some() {
            return Ok(());
        }
        if !first
            && path
                .parent()
                .is_none_or(|parent| !current.known.contains(parent))
        {
            return Err(format!("{} came before its directory", path.display()));
        }
        let at = self.stage.path().join(path);
        if let Err(error) = making(current, &at, path) {
            current.fail(error);
        }
        Ok(())
    }

    fn ended(&mut self, name: &str) -> Result<Option<Current>, String> {
        match self.current.take() {
            Some(current) if current.name != name => {
                Err(format!("{name} ended in the midst of {}", current.name))
            }
            current => Ok(current),
        }
    }

    fn place(&mut self, current: Current) {
        let Current {
            name,
            directories,
            problem,
            file,
            ..
        } = current;
        drop(file);
        let staged = self.stage.path().join(&name);
        let placed = match problem {
            Some(reason) => Err(reason),
            None => match platform::moved(&staged, &self.into, name.as_ref()) {
                Ok(()) => Ok(true),
                Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Ok(false),
                Err(error) => Err(error.to_string()),
            },
        };
        match placed {
            Ok(true) => {
                self.done
                    .push(self.folder.join(&name).display().to_string());
                // Their own modes last: one kept from writing refuses its
                // contents, and refuses being moved too.
                for (path, mode) in directories.iter().rev() {
                    if let Err(error) = platform::set_mode(&self.inside.join(path), *mode) {
                        self.failed.push(Failure {
                            path: name,
                            reason: format!("its permissions were not kept: {error}"),
                        });
                        break;
                    }
                }
            }
            Ok(false) => {
                discard(&staged);
                self.skipped.push(name);
            }
            Err(reason) => {
                discard(&staged);
                self.failed.push(Failure { path: name, reason });
            }
        }
    }
}

impl Current {
    fn fail(&mut self, error: io::Error) {
        self.file = None;
        self.problem = Some(error.to_string());
    }
}

/// Frees the disk at once of what will not be placed; dropping the stage takes
/// what is left.
fn discard(staged: &Path) {
    let _ = fs::remove_file(staged).or_else(|_| fs::remove_dir_all(staged));
}

#[cfg(unix)]
fn mode(meta: &Metadata) -> u32 {
    use std::os::unix::fs::PermissionsExt;
    meta.permissions().mode() & 0o777
}

#[cfg(not(unix))]
fn mode(meta: &Metadata) -> u32 {
    if meta.is_dir() { 0o755 } else { 0o644 }
}
