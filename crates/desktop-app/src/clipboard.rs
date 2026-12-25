//! Files on the system's clipboard, as the page's file trees put them there
//! and take them.

use std::path::PathBuf;

use serde::Serialize;
use tauri::State;

pub use system::Clipboard;

/// What the clipboard holds.
#[derive(Debug, PartialEq, Serialize)]
pub struct Held {
    /// None when it holds something else.
    files: Vec<PathBuf>,
    /// Tells one time something was put there from another, even of the same
    /// files; none where the system does not say.
    change: Option<i64>,
}

/// Puts the files at `paths`, on this computer, on the clipboard, and gives
/// what it holds then.
#[tauri::command]
pub fn clipboard_write_files(
    clipboard: State<'_, Clipboard>,
    paths: Vec<PathBuf>,
) -> Result<Held, String> {
    clipboard.write(&paths)
}

#[tauri::command]
pub fn clipboard_read_files(clipboard: State<'_, Clipboard>) -> Result<Held, String> {
    clipboard.read()
}

// Not arboard here: it puts what a link leads to in place of the link, leaves
// out one that leads nowhere, and does not give the count of changes.
#[cfg(target_os = "macos")]
mod system {
    use std::fs;
    use std::path::PathBuf;

    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::ProtocolObject;
    use objc2::{ClassType, Message};
    use objc2_app_kit::{NSPasteboard, NSPasteboardURLReadingFileURLsOnlyKey, NSPasteboardWriting};
    use objc2_foundation::{NSArray, NSDictionary, NSNumber, NSString, NSURL};

    use super::Held;

    #[derive(Default)]
    pub struct Clipboard {}

    impl Clipboard {
        pub fn write(&self, paths: &[PathBuf]) -> Result<Held, String> {
            write(&NSPasteboard::generalPasteboard(), paths)
        }

        pub fn read(&self) -> Result<Held, String> {
            Ok(read(&NSPasteboard::generalPasteboard()))
        }
    }

    fn write(pasteboard: &NSPasteboard, paths: &[PathBuf]) -> Result<Held, String> {
        autoreleasepool(|_| {
            let mut urls = Vec::with_capacity(paths.len());
            for path in paths {
                let named =
                    |reason: &dyn std::fmt::Display| format!("{}: {reason}", path.display());
                let meta = fs::symlink_metadata(path).map_err(|e| named(&e))?;
                let text = path.to_str().ok_or_else(|| named(&"it is not UTF-8"))?;
                let url =
                    NSURL::fileURLWithPath_isDirectory(&NSString::from_str(text), meta.is_dir());
                let url: Retained<ProtocolObject<dyn NSPasteboardWriting>> =
                    ProtocolObject::from_retained(url);
                urls.push(url);
            }
            let change = pasteboard.clearContents();
            if !pasteboard.writeObjects(&NSArray::from_retained_slice(&urls)) {
                return Err("the clipboard did not take the files".into());
            }
            Ok(Held {
                files: paths.to_vec(),
                change: Some(change as i64),
            })
        })
    }

    fn read(pasteboard: &NSPasteboard) -> Held {
        autoreleasepool(|_| {
            // Before the files: what is put there in between then counts as new.
            let change = pasteboard.changeCount();
            let only_files = NSNumber::new_bool(true);
            // SAFETY: the option takes a boolean, and the class asked for is
            // one that is read from a pasteboard.
            let objects = unsafe {
                pasteboard.readObjectsForClasses_options(
                    &NSArray::from_slice(&[NSURL::class()]),
                    Some(&NSDictionary::from_slices(
                        &[NSPasteboardURLReadingFileURLsOnlyKey],
                        &[only_files.as_ref()],
                    )),
                )
            };
            let files = objects
                .iter()
                .flat_map(|objects| objects.iter())
                .filter_map(|object| object.retain().downcast::<NSURL>().ok())
                .filter_map(|url| url.path())
                .map(|path| PathBuf::from(path.to_string()))
                .collect();
            Held {
                files,
                change: Some(change as i64),
            }
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        #[test]
        fn links_go_on_the_clipboard_as_links_and_each_write_is_told_apart() {
            let folder = std::env::temp_dir().join(format!("adroit-clip-{}", std::process::id()));
            let (link, nowhere) = (folder.join("リンク"), folder.join("nowhere"));
            fs::create_dir_all(folder.join("d")).unwrap();
            std::os::unix::fs::symlink("d", &link).unwrap();
            std::os::unix::fs::symlink("gone", &nowhere).unwrap();
            let paths = [folder.join("d"), link, nowhere];

            // One of its own: the user's is not to be touched.
            let pasteboard = NSPasteboard::pasteboardWithUniqueName();
            let first = write(&pasteboard, &paths);
            let seen = read(&pasteboard);
            let second = write(&pasteboard, &paths);
            let missing = write(&pasteboard, &[folder.join("missing")]);
            let kept = read(&pasteboard);
            fs::remove_dir_all(&folder).unwrap();

            assert_eq!(seen.files, paths);
            assert_eq!(first.unwrap(), seen);
            let second = second.unwrap();
            assert_ne!(second.change, seen.change);
            assert!(missing.unwrap_err().contains("missing"));
            assert_eq!(kept, second);
        }
    }
}

#[cfg(not(target_os = "macos"))]
mod system {
    use std::path::PathBuf;
    use std::sync::Mutex;

    use super::Held;

    /// Held as long as the app runs: on Linux what is copied is gone once the
    /// program that copied it lets go of it.
    #[derive(Default)]
    pub struct Clipboard(Mutex<Option<arboard::Clipboard>>);

    impl Clipboard {
        pub fn write(&self, paths: &[PathBuf]) -> Result<Held, String> {
            self.with(|clipboard| {
                clipboard.set().file_list(paths)?;
                held(clipboard)
            })
        }

        pub fn read(&self) -> Result<Held, String> {
            self.with(held)
        }

        fn with<T>(
            &self,
            act: impl FnOnce(&mut arboard::Clipboard) -> Result<T, arboard::Error>,
        ) -> Result<T, String> {
            let mut kept = self.0.lock().unwrap();
            let clipboard = match &mut *kept {
                Some(clipboard) => clipboard,
                None => kept.insert(arboard::Clipboard::new().map_err(|e| e.to_string())?),
            };
            act(clipboard).map_err(|e| e.to_string())
        }
    }

    fn held(clipboard: &mut arboard::Clipboard) -> Result<Held, arboard::Error> {
        let files = match clipboard.get().file_list() {
            Err(arboard::Error::ContentNotAvailable) => Vec::new(),
            read => read?,
        };
        Ok(Held {
            files,
            change: None,
        })
    }
}
