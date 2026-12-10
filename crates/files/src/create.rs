//! Creating a name under the folder the user chose.

use std::path::Path;

use adroit_protocol::file::FileReply;

/// Makes a new entry, creating its parent directories without following links
/// within the name or replacing an existing entry. Reading and writing block.
pub fn create(folder: &Path, name: &str, directory: bool) -> FileReply {
    match make(folder, name, directory || name.ends_with('/')) {
        Ok(path) => FileReply::Created {
            path: path.display().to_string(),
            directory: directory || name.ends_with('/'),
        },
        Err(reason) => FileReply::Refused { reason },
    }
}

#[cfg(unix)]
fn make(folder: &Path, name: &str, directory: bool) -> Result<std::path::PathBuf, String> {
    use std::ffi::CString;
    use std::fs::{File, OpenOptions};
    use std::os::fd::{AsRawFd, FromRawFd};
    use std::os::unix::fs::OpenOptionsExt;

    if !folder.is_absolute() {
        return Err("the destination folder must be an absolute path".into());
    }
    if name.starts_with('/') {
        return Err("the new name must be relative to the selected folder".into());
    }
    let mut path = folder.to_path_buf();
    let parts = name
        .split('/')
        .filter(|part| !part.is_empty())
        .map(|part| {
            if part == "." || part == ".." {
                return Err("the new name cannot contain . or ..".to_owned());
            }
            let component =
                CString::new(part).map_err(|_| "the new name cannot contain NUL".to_owned())?;
            path.push(part);
            Ok(component)
        })
        .collect::<Result<Vec<_>, String>>()?;
    let Some((leaf, parents)) = parts.split_last() else {
        return Err("a new name is required".into());
    };
    let mut parent = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY | libc::O_CLOEXEC)
        .open(folder)
        .map_err(|error| error.to_string())?;
    for part in parents {
        // SAFETY: parent is an open directory and part is NUL-terminated.
        if unsafe { libc::mkdirat(parent.as_raw_fd(), part.as_ptr(), 0o777) } != 0 {
            let error = std::io::Error::last_os_error();
            if error.kind() != std::io::ErrorKind::AlreadyExists {
                return Err(error.to_string());
            }
        }
        // Keep the directory open: changing a link while creating a nested
        // name must not redirect the remaining operations.
        // SAFETY: parent is open and part is NUL-terminated.
        let next = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                part.as_ptr(),
                libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
            )
        };
        if next < 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        // SAFETY: openat returned a new owned descriptor.
        parent = unsafe { File::from_raw_fd(next) };
    }
    if directory {
        // SAFETY: parent is an open directory and leaf is NUL-terminated.
        if unsafe { libc::mkdirat(parent.as_raw_fd(), leaf.as_ptr(), 0o777) } != 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
    } else {
        // SAFETY: parent is open, leaf is NUL-terminated, and a creation mode
        // is supplied. O_EXCL leaves every existing entry untouched.
        let file = unsafe {
            libc::openat(
                parent.as_raw_fd(),
                leaf.as_ptr(),
                libc::O_WRONLY | libc::O_CREAT | libc::O_EXCL | libc::O_NOFOLLOW | libc::O_CLOEXEC,
                0o666,
            )
        };
        if file < 0 {
            return Err(std::io::Error::last_os_error().to_string());
        }
        // SAFETY: openat returned a new owned descriptor.
        drop(unsafe { File::from_raw_fd(file) });
    }
    Ok(path)
}

#[cfg(not(unix))]
fn make(_: &Path, _: &str, _: bool) -> Result<std::path::PathBuf, String> {
    Err("creating entries is not supported on this platform".into())
}
