//! The extensions a machine runs: Adroit's own, built into this program and
//! on unless the settings turn one off, and those the settings name.

use std::collections::BTreeMap;
use std::path::Path;

use adroit_extension::{Entry, Manifest, Runs};
use adroit_extension_host::Extension;
use serde_json::{Map, Value};

/// Adroit's own extensions: each id, its manifest, and the subcommand of
/// `extension` that runs it.
pub const BUNDLED: &[(&str, &str, &str)] = &[
    ("adroit.resources", adroit_resources::MANIFEST, "resources"),
    ("adroit.git", adroit_vcs_provider::GIT_MANIFEST, "git"),
    ("adroit.jj", adroit_vcs_provider::JJ_MANIFEST, "jj"),
    ("adroit.github", adroit_github::MANIFEST, "github"),
    (
        "adroit.usage-limits",
        adroit_usage_limits::MANIFEST,
        "usage-limits",
    ),
    ("adroit.neovim", adroit_editors::NEOVIM_MANIFEST, "neovim"),
    ("adroit.helix", adroit_editors::HELIX_MANIFEST, "helix"),
    ("adroit.emacs", adroit_editors::EMACS_MANIFEST, "emacs"),
    (
        "adroit.other-editor",
        adroit_editors::OTHER_MANIFEST,
        "other-editor",
    ),
];

/// The extensions to run, from `tables`, the `extensions` tables of the
/// settings file in `folder`; Adroit's own run from `program`.
pub fn turned_on(
    tables: &BTreeMap<String, toml::Table>,
    folder: &Path,
    program: &Path,
) -> Result<Vec<Extension>, String> {
    let mut extensions = Vec::new();
    for (id, manifest, subcommand) in BUNDLED {
        let mut table = tables.get(*id).cloned().unwrap_or_default();
        if !enabled(id, &mut table)? {
            continue;
        }
        let mut manifest =
            Manifest::parse(manifest, true).map_err(|e| format!("extensions.{id}: {e}"))?;
        manifest.entry = Entry {
            command: vec![
                program.display().to_string(),
                "extension".into(),
                (*subcommand).into(),
            ],
            on: BTreeMap::new(),
        };
        extensions.push(extension(id, manifest, &table)?);
    }
    for (id, table) in tables {
        if BUNDLED.iter().any(|(bundled, ..)| bundled == id) {
            continue;
        }
        let mut table = table.clone();
        let Some(toml::Value::String(path)) = table.remove("manifest") else {
            return Err(format!(
                "extensions.{id}: no extension of Adroit's own; name its manifest"
            ));
        };
        if !enabled(id, &mut table)? {
            continue;
        }
        let path = folder.join(path);
        let text = std::fs::read_to_string(&path)
            .map_err(|e| format!("extensions.{id}: {}: {e}", path.display()))?;
        let mut manifest = Manifest::parse(&text, false)
            .map_err(|e| format!("extensions.{id}: {}: {e}", path.display()))?;
        if manifest.runs != Runs::Machine {
            return Err(format!(
                "extensions.{id}: it runs beside the desktop app, not on a machine"
            ));
        }
        if &manifest.id != id {
            return Err(format!(
                "extensions.{id}: {} is the manifest of {}",
                path.display(),
                manifest.id
            ));
        }
        let beside = path.parent().unwrap_or(folder);
        resolve(&mut manifest.entry.command, beside);
        for on in manifest.entry.on.values_mut() {
            resolve(&mut on.command, beside);
        }
        extensions.push(extension(id, manifest, &table)?);
    }
    Ok(extensions)
}

/// Whether the extension is on, taking `enabled` out of its table.
fn enabled(id: &str, table: &mut toml::Table) -> Result<bool, String> {
    match table.remove("enabled") {
        None => Ok(true),
        Some(toml::Value::Boolean(enabled)) => Ok(enabled),
        Some(_) => Err(format!("extensions.{id}.enabled is true or false")),
    }
}

fn extension(id: &str, manifest: Manifest, table: &toml::Table) -> Result<Extension, String> {
    let given: Map<String, Value> = match serde_json::to_value(table) {
        Ok(Value::Object(given)) => given,
        _ => return Err(format!("extensions.{id}: the settings do not read")),
    };
    let settings = manifest
        .settings(&given)
        .map_err(|e| format!("extensions.{id}: {e}"))?;
    Ok(Extension { manifest, settings })
}

/// Takes a program named by a relative path, such as `bin/load`, from the
/// manifest's folder; a bare name is looked up on `PATH` as it is.
fn resolve(command: &mut [String], beside: &Path) {
    if let Some(program) = command.first_mut()
        && program.contains('/')
        && Path::new(program).is_relative()
    {
        *program = beside.join(&*program).display().to_string();
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::*;

    fn tables(text: &str) -> BTreeMap<String, toml::Table> {
        toml::from_str(text).unwrap()
    }

    const LOAD: &str = r#"
id = "me.load"
version = "1.0.0"
runs = "machine"

[engines]
adroit = "^0.1"

[entry]
command = ["bin/load", "--serve"]

[[contributes.settings]]
key = "every"
title = "Every"
type = "number"
default = 5
"#;

    #[test]
    fn adroit_s_own_run_from_this_program_unless_turned_off() {
        let on = turned_on(
            &BTreeMap::new(),
            Path::new("/c"),
            Path::new("/p/adroit-next"),
        )
        .unwrap();

        assert_eq!(on.len(), BUNDLED.len());
        assert_eq!(on[0].manifest.id, "adroit.resources");
        assert_eq!(
            on[0].manifest.entry.command,
            ["/p/adroit-next", "extension", "resources"]
        );
        assert_eq!(
            on[0].settings,
            json!({"every": 5.0}).as_object().unwrap().clone()
        );

        let off = tables("[\"adroit.resources\"]\nenabled = false\n");
        let on = turned_on(&off, Path::new("/c"), Path::new("/p")).unwrap();
        assert_eq!(on.len(), BUNDLED.len() - 1);
        assert!(on.iter().all(|one| one.manifest.id != "adroit.resources"));
    }

    #[test]
    fn the_settings_of_one_are_handed_to_it() {
        let given = tables("[\"adroit.resources\"]\nevery = 30\n");

        let on = turned_on(&given, Path::new("/c"), Path::new("/p")).unwrap();

        assert_eq!(on[0].settings["every"], json!(30));
    }

    #[test]
    fn a_setting_it_does_not_declare_or_of_the_wrong_type_is_refused() {
        for text in [
            "[\"adroit.resources\"]\ncolour = \"red\"\n",
            "[\"adroit.resources\"]\nevery = \"often\"\n",
            "[\"adroit.resources\"]\nenabled = \"yes\"\n",
        ] {
            let refused = turned_on(&tables(text), Path::new("/c"), Path::new("/p"));
            assert!(refused.is_err(), "{text}");
        }
    }

    #[test]
    fn another_runs_from_its_manifest_its_program_beside_it() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::create_dir(dir.path().join("load")).unwrap();
        std::fs::write(dir.path().join("load/extension.toml"), LOAD).unwrap();
        let given = tables("[\"me.load\"]\nmanifest = \"load/extension.toml\"\nevery = 2\n");

        let on = turned_on(&given, dir.path(), Path::new("/p")).unwrap();
        let on: Vec<_> = on
            .into_iter()
            .filter(|one| one.manifest.id == "me.load")
            .collect();

        assert_eq!(on.len(), 1);
        assert_eq!(
            on[0].manifest.entry.command,
            [
                dir.path().join("load/bin/load").display().to_string(),
                "--serve".into()
            ]
        );
        assert_eq!(on[0].settings["every"], json!(2));
    }

    #[test]
    fn one_that_runs_beside_the_desktop_app_is_not_run_on_a_machine() {
        let dir = tempfile::tempdir().unwrap();
        let window = LOAD.replace("runs = \"machine\"", "runs = \"window\"");
        std::fs::write(dir.path().join("extension.toml"), window).unwrap();
        let given = tables("[\"me.load\"]\nmanifest = \"extension.toml\"\n");

        let refused = turned_on(&given, dir.path(), Path::new("/p"));

        assert!(refused.is_err_and(|e| e.contains("desktop app")));
    }

    #[test]
    fn another_needs_a_manifest_of_its_own_id() {
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join("extension.toml"), LOAD).unwrap();

        let unnamed = tables("[\"me.load\"]\nevery = 2\n");
        let other = tables("[\"me.other\"]\nmanifest = \"extension.toml\"\n");

        assert!(turned_on(&unnamed, dir.path(), Path::new("/p")).is_err());
        assert!(turned_on(&other, dir.path(), Path::new("/p")).is_err());
    }
}
