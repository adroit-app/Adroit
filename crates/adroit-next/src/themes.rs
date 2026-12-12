//! The themes folder: themes of the user's own, beside the settings file, each
//! a file in Ghostty's theme format named as the theme. Windows read and draw
//! them; the machine only hands over what the files hold.

use std::path::{Path, PathBuf};

use adroit_protocol::extension::ThemeFile;

/// Larger than any theme; a file over it is not one.
const LARGEST: u64 = 64 * 1024;

/// The themes folder beside the settings file at `settings`.
pub fn folder(settings: &Path) -> PathBuf {
    settings
        .parent()
        .map_or_else(|| PathBuf::from("themes"), |dir| dir.join("themes"))
}

/// The themes in `dir`, by name; none when it does not exist. Hidden files,
/// folders, and files too large or not text are passed over.
pub fn read(dir: &Path) -> Result<Vec<ThemeFile>, String> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(format!("{}: {error}", dir.display())),
    };
    let mut themes: Vec<ThemeFile> = entries
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let name = entry.file_name().into_string().ok()?;
            if name.starts_with('.') {
                return None;
            }
            let meta = std::fs::metadata(entry.path()).ok()?;
            if !meta.is_file() || meta.len() > LARGEST {
                return None;
            }
            let text = std::fs::read_to_string(entry.path()).ok()?;
            Some(ThemeFile { name, text })
        })
        .collect();
    themes.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(themes)
}

/// `path` as the user would write it: under `~/` when it is in `home`.
pub fn shown(path: &Path, home: Option<&Path>) -> String {
    match home.and_then(|home| path.strip_prefix(home).ok()) {
        Some(rest) => format!("~/{}", rest.display()),
        None => path.display().to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_folder_is_beside_the_settings_file() {
        assert_eq!(
            folder(Path::new("/home/me/.config/adroit-next/settings.toml")),
            PathBuf::from("/home/me/.config/adroit-next/themes"),
        );
    }

    #[test]
    fn each_file_is_a_theme_by_its_name_in_order() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("Zen"), "background = #000000\n").unwrap();
        std::fs::write(dir.path().join("Mine Light"), "background = #ffffff\n").unwrap();

        let themes = read(dir.path()).unwrap();

        assert_eq!(
            themes,
            [
                ThemeFile {
                    name: "Mine Light".into(),
                    text: "background = #ffffff\n".into(),
                },
                ThemeFile {
                    name: "Zen".into(),
                    text: "background = #000000\n".into(),
                },
            ]
        );
    }

    #[test]
    fn hidden_files_folders_and_what_is_not_a_theme_are_passed_over() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(".DS_Store"), "x").unwrap();
        std::fs::create_dir(dir.path().join("old")).unwrap();
        std::fs::write(dir.path().join("Binary"), [0xff, 0xfe, 0x00]).unwrap();
        std::fs::write(dir.path().join("Huge"), vec![b'a'; 64 * 1024 + 1]).unwrap();

        assert_eq!(read(dir.path()).unwrap(), []);
    }

    #[test]
    fn a_missing_folder_holds_no_theme() {
        let dir = tempfile::tempdir().unwrap();

        assert_eq!(read(&dir.path().join("themes")).unwrap(), []);
    }

    #[test]
    fn a_folder_in_the_home_folder_is_shown_under_the_tilde() {
        let home = Path::new("/home/me");
        assert_eq!(
            shown(Path::new("/home/me/.config/adroit-next/themes"), Some(home)),
            "~/.config/adroit-next/themes",
        );
        assert_eq!(shown(Path::new("/etc/themes"), Some(home)), "/etc/themes");
    }
}
