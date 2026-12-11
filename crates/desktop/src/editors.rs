//! The editors the app writes prompts in: adroit.nvim, run beside the app
//! as a window extension.

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use adroit_extension::{Entry, Manifest};
use adroit_extension_host::{Extension, Host};

/// The extension that provides the app's editor.
pub const NVIM: &str = "adroit.nvim";

/// Runs adroit.nvim from `program`, the `adroit-next` program, with its
/// default settings.
pub fn start(program: &Path) -> Result<Host, String> {
    let mut manifest = Manifest::parse(adroit_nvim::MANIFEST, true).map_err(|e| e.to_string())?;
    manifest.entry = Entry {
        command: vec![
            program.display().to_string(),
            "extension".into(),
            "nvim".into(),
        ],
        on: BTreeMap::new(),
    };
    let settings = manifest
        .settings(&Default::default())
        .map_err(|e| e.to_string())?;
    Ok(Host::start([Extension { manifest, settings }]))
}

/// The `adroit-next` program beside the app's own, as a bundle puts it, or
/// else the one on the search path.
pub fn program() -> PathBuf {
    std::env::current_exe()
        .ok()
        .map(|app| app.with_file_name("adroit-next"))
        .filter(|beside| beside.is_file())
        .unwrap_or_else(|| PathBuf::from("adroit-next"))
}
