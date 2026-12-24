//! Copying, moving and trashing what the user chose in a file tree.

use std::path::{Path, PathBuf};

use adroit_protocol::file::{Failure, FileReply};

/// Copies each of `paths`, or moves it with `moving`, into `folder` under its
/// own name. A name taken there is skipped, never overwritten; links are
/// carried as links. One that cannot be done is told and the rest still go.
/// Reading and writing block.
pub fn transfer(paths: &[PathBuf], folder: &Path, moving: bool) -> FileReply {
    let (into, sources) = match planned(paths, folder) {
        Ok(planned) => planned,
        Err(reason) => return FileReply::Refused { reason },
    };
    let (mut done, mut skipped, mut failed) = (Vec::new(), Vec::new(), Vec::new());
    for (path, source, name) in sources {
        let result = if moving {
            platform::moved(&source, &into, &name)
        } else {
            platform::copied(&source, &into, &name)
        };
        match result {
            Ok(()) => done.push(placed(folder, &name)),
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                skipped.push(path.display().to_string())
            }
            Err(error) => failed.push(Failure {
                path: path.display().to_string(),
                reason: error.to_string(),
            }),
        }
    }
    FileReply::Transferred {
        paths: done,
        skipped,
        failed,
    }
}

/// Moves each of `paths` to the user's trash, where the system keeps what
/// is thrown away. Reading and writing block.
pub fn trash(paths: &[PathBuf]) -> FileReply {
    if let Some(path) = paths.iter().find(|path| !path.is_absolute()) {
        return FileReply::Refused {
            reason: format!("{} is not an absolute path", path.display()),
        };
    }
    // One at a time: a folder and something inside it may both be chosen,
    // and one that fails must not keep the rest from going.
    let (mut done, mut failed) = (Vec::new(), Vec::new());
    for path in paths {
        match trash::delete(path) {
            Ok(()) => done.push(path.display().to_string()),
            Err(error) => failed.push(Failure {
                path: path.display().to_string(),
                reason: error.to_string(),
            }),
        }
    }
    FileReply::Trashed {
        paths: done,
        failed,
    }
}

/// `folder` with its links resolved, and held open so a link put in its place
/// later cannot redirect what is written.
pub(crate) fn into_folder(folder: &Path) -> Result<(PathBuf, std::fs::File), String> {
    if !folder.is_absolute() {
        return Err("the destination folder must be an absolute path".into());
    }
    let inside = folder.canonicalize().map_err(|e| e.to_string())?;
    let into = platform::folder(&inside).map_err(|e| e.to_string())?;
    Ok((inside, into))
}

fn placed(folder: &Path, name: &std::ffi::OsStr) -> String {
    folder.join(name).display().to_string()
}

type Planned<'a> = (
    std::fs::File,
    Vec<(&'a PathBuf, PathBuf, std::ffi::OsString)>,
);

/// The destination, and each source with the name it takes there.
fn planned<'a>(paths: &'a [PathBuf], folder: &Path) -> Result<Planned<'a>, String> {
    let (inside, into) = into_folder(folder)?;
    let mut sources = Vec::with_capacity(paths.len());
    for path in paths {
        if !path.is_absolute() {
            return Err(format!("{} is not an absolute path", path.display()));
        }
        let name = path
            .file_name()
            .ok_or_else(|| format!("{} names nothing to copy", path.display()))?;
        // Resolve the parent only: the entry itself may be a link to carry.
        let parent = path
            .parent()
            .and_then(|parent| parent.canonicalize().ok())
            .ok_or_else(|| format!("{} cannot be found", path.display()))?;
        let source = parent.join(name);
        if inside.starts_with(&source) {
            return Err(format!("{} cannot go inside itself", path.display()));
        }
        sources.push((path, source, name.to_owned()));
    }
    Ok((into, sources))
}

#[cfg(unix)]
pub(crate) mod platform {
    use std::ffi::{CStr, CString, OsStr};
    use std::fs::{self, File, OpenOptions};
    use std::io;
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::ffi::OsStrExt;
    use std::os::unix::fs::{DirBuilderExt, OpenOptionsExt, PermissionsExt};
    use std::path::Path;

    fn c(name: &OsStr) -> io::Result<CString> {
        CString::new(name.as_bytes()).map_err(|_| io::Error::other("a name holds NUL"))
    }

    fn checked(done: libc::c_int) -> io::Result<()> {
        if done == 0 {
            Ok(())
        } else {
            Err(io::Error::last_os_error())
        }
    }

    pub fn folder(path: &Path) -> io::Result<File> {
        OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_DIRECTORY | libc::O_CLOEXEC)
            .open(path)
    }

    /// Opened without waiting: something put in its place since it was looked
    /// at, a pipe, must not hold the reader forever.
    pub fn file(path: &Path) -> io::Result<File> {
        OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC)
            .open(path)
    }

    pub fn new_file(path: &Path, mode: u32) -> io::Result<File> {
        let file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path)?;
        // Not as it is made, which the user's umask would narrow.
        file.set_permissions(fs::Permissions::from_mode(mode))?;
        Ok(file)
    }

    pub fn new_folder(path: &Path) -> io::Result<()> {
        fs::DirBuilder::new().mode(0o700).create(path)
    }

    pub fn new_link(target: &str, path: &Path) -> io::Result<()> {
        std::os::unix::fs::symlink(target, path)
    }

    pub fn set_mode(path: &Path, mode: u32) -> io::Result<()> {
        fs::set_permissions(path, fs::Permissions::from_mode(mode))
    }

    fn folder_at(parent: &File, name: &CStr) -> io::Result<File> {
        // SAFETY: parent is an open directory and name is NUL-terminated.
        let fd = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: openat returned a new owned descriptor.
        Ok(unsafe { File::from_raw_fd(fd) })
    }

    /// Copies `source` as `name` into the open folder `parent`, down through
    /// folders, each written through the folder it was made in.
    pub fn copied(source: &Path, parent: &File, name: &OsStr) -> io::Result<()> {
        let name = c(name)?;
        let kind = fs::symlink_metadata(source)?;
        let mode = kind.permissions().mode() & 0o7777;
        let what = kind.file_type();
        if what.is_symlink() {
            let points = c(fs::read_link(source)?.as_os_str())?;
            // SAFETY: both are NUL-terminated and parent is an open directory.
            return checked(unsafe {
                libc::symlinkat(points.as_ptr(), parent.as_raw_fd(), name.as_ptr())
            });
        }
        if what.is_dir() {
            // SAFETY: parent is an open directory and name is NUL-terminated.
            checked(unsafe { libc::mkdirat(parent.as_raw_fd(), name.as_ptr(), 0o700) })?;
            let made = folder_at(parent, &name)?;
            for entry in fs::read_dir(source)? {
                let entry = entry?;
                copied(&entry.path(), &made, &entry.file_name())?;
            }
            // Its own mode last: one kept from writing would refuse its contents.
            // SAFETY: made is an open descriptor.
            return checked(unsafe { libc::fchmod(made.as_raw_fd(), mode as libc::mode_t) });
        }
        if !what.is_file() {
            return Err(io::Error::other(
                "it is neither a file, a directory nor a link",
            ));
        }
        let mut from = file(source)?;
        if !from.metadata()?.is_file() {
            return Err(io::Error::other("it is no longer a file"));
        }
        // SAFETY: parent is open, name is NUL-terminated, and a mode is given.
        let fd = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                name.as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                mode as libc::c_uint,
            )
        };
        if fd < 0 {
            return Err(io::Error::last_os_error());
        }
        // SAFETY: openat returned a new owned descriptor.
        let mut to = unsafe { File::from_raw_fd(fd) };
        io::copy(&mut from, &mut to)?;
        Ok(())
    }

    /// Moves `source` as `name` into the open folder `parent`, failing rather
    /// than replacing what is there: renamed in place, or copied and then
    /// removed when it lies on another file system.
    pub fn moved(source: &Path, parent: &File, name: &OsStr) -> io::Result<()> {
        match renamed(source, parent, &c(name)?) {
            Err(error) if error.kind() == io::ErrorKind::CrossesDevices => {
                copied(source, parent, name)?;
                if fs::symlink_metadata(source)?.is_dir() {
                    fs::remove_dir_all(source)
                } else {
                    fs::remove_file(source)
                }
            }
            other => other,
        }
    }

    // A plain rename replaces what is there, and a check before one could
    // come too late.
    fn renamed(source: &Path, parent: &File, name: &CStr) -> io::Result<()> {
        let from = c(source.as_os_str())?;
        // SAFETY: both are NUL-terminated and parent is an open directory.
        #[cfg(target_os = "linux")]
        let done = unsafe {
            libc::renameat2(
                libc::AT_FDCWD,
                from.as_ptr(),
                parent.as_raw_fd(),
                name.as_ptr(),
                libc::RENAME_NOREPLACE,
            )
        };
        // SAFETY: both are NUL-terminated and parent is an open directory.
        #[cfg(target_os = "macos")]
        let done = unsafe {
            libc::renameatx_np(
                libc::AT_FDCWD,
                from.as_ptr(),
                parent.as_raw_fd(),
                name.as_ptr(),
                libc::RENAME_EXCL,
            )
        };
        #[cfg(not(any(target_os = "linux", target_os = "macos")))]
        let done = {
            let _ = (from, parent, name);
            return Err(io::Error::other("moving is not supported on this platform"));
        };
        checked(done)
    }
}

#[cfg(not(unix))]
pub(crate) mod platform {
    use std::ffi::OsStr;
    use std::fs::File;
    use std::io;
    use std::path::Path;

    pub fn folder(_: &Path) -> io::Result<File> {
        Err(io::Error::other(
            "copying entries is not supported on this platform",
        ))
    }

    pub fn copied(_: &Path, _: &File, _: &OsStr) -> io::Result<()> {
        Err(io::Error::other(
            "copying entries is not supported on this platform",
        ))
    }

    pub fn moved(_: &Path, _: &File, _: &OsStr) -> io::Result<()> {
        Err(io::Error::other(
            "moving entries is not supported on this platform",
        ))
    }

    pub fn file(path: &Path) -> io::Result<File> {
        File::open(path)
    }

    pub fn new_file(path: &Path, _: u32) -> io::Result<File> {
        File::create_new(path)
    }

    pub fn new_folder(path: &Path) -> io::Result<()> {
        std::fs::create_dir(path)
    }

    pub fn new_link(_: &str, _: &Path) -> io::Result<()> {
        Err(io::Error::other(
            "making links is not supported on this platform",
        ))
    }

    pub fn set_mode(_: &Path, _: u32) -> io::Result<()> {
        Ok(())
    }
}
