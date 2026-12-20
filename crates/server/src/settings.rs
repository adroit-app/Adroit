//! The `settings` stream: the settings of the extensions a machine runs, as a
//! window sees and changes them.

use adroit_extension::{SettingValue, SubjectKind};
use adroit_extension_host::Host;
use adroit_protocol::extension::{
    Configured, DeclaredSection, MachineChange, MachineSettings, SettingKind, SettingShown,
    SettingsReply, SettingsRequest, ThemeFile,
};
use serde_json::Value;

/// Keeps a setting a window changed, so the machine starts with it again.
pub trait KeepSettings: Send + Sync {
    /// Keeps `key` of `extension` as `value`, or says why it could not.
    fn keep(&self, extension: &str, key: &str, value: &Value) -> Result<(), String>;

    /// The machine's own settings, as the file holds them.
    fn machine(&self) -> Result<MachineSettings, String>;

    /// Keeps `change` to the machine's own settings, or says why it could not.
    fn keep_machine(&self, change: &MachineChange) -> Result<(), String>;

    /// Where the machine's themes folder is, as the user would write it, and
    /// the themes in it.
    fn themes(&self) -> Result<(String, Vec<ThemeFile>), String>;
}

/// Answers `asked` of the extensions `extensions` runs; a change is kept by
/// `kept`, and refused when nothing keeps one.
pub(crate) fn answer(
    asked: SettingsRequest,
    extensions: &Host,
    kept: Option<&dyn KeepSettings>,
) -> SettingsReply {
    match asked {
        SettingsRequest::List => SettingsReply::Listed {
            extensions: listed(extensions),
        },
        SettingsRequest::Set {
            extension,
            key,
            value,
        } => {
            let Some(kept) = kept else {
                return no_file();
            };
            let keep = || kept.keep(&extension, &key, &value);
            match extensions.set(&extension, &key, value.clone(), keep) {
                Ok(()) => SettingsReply::Set,
                Err(error) => SettingsReply::Refused {
                    reason: error.to_string(),
                },
            }
        }
        SettingsRequest::Machine => match kept.map(KeepSettings::machine) {
            Some(Ok(settings)) => SettingsReply::Machine { settings },
            Some(Err(reason)) => SettingsReply::Refused { reason },
            None => no_file(),
        },
        SettingsRequest::SetMachine { change } => match kept.map(|kept| kept.keep_machine(&change))
        {
            Some(Ok(())) => SettingsReply::Set,
            Some(Err(reason)) => SettingsReply::Refused { reason },
            None => no_file(),
        },
        SettingsRequest::Themes => match kept.map(KeepSettings::themes) {
            Some(Ok((folder, themes))) => SettingsReply::Themes { folder, themes },
            Some(Err(reason)) => SettingsReply::Refused { reason },
            None => no_file(),
        },
    }
}

fn no_file() -> SettingsReply {
    SettingsReply::Refused {
        reason: "this machine keeps no settings file".into(),
    }
}

fn listed(extensions: &Host) -> Vec<Configured> {
    extensions
        .configured()
        .into_iter()
        .map(|(manifest, values)| Configured {
            id: manifest.id.clone(),
            sections: manifest
                .contributes
                .details
                .iter()
                .filter(|declared| declared.subjects.contains(&SubjectKind::Worktree))
                .map(|declared| DeclaredSection {
                    id: declared.id.clone(),
                    title: declared.title.clone(),
                })
                .collect(),
            settings: manifest
                .contributes
                .settings
                .iter()
                .map(|setting| SettingShown {
                    key: setting.key.clone(),
                    title: setting.title.clone(),
                    kind: match &setting.value {
                        SettingValue::Boolean { .. } => SettingKind::Boolean,
                        SettingValue::Number { .. } => SettingKind::Number,
                        SettingValue::String { .. } => SettingKind::String,
                        SettingValue::Choice { of, .. } => SettingKind::Choice { of: of.clone() },
                    },
                    value: values
                        .get(&setting.key)
                        .cloned()
                        .unwrap_or_else(|| setting.value.default()),
                })
                .collect(),
        })
        .filter(|one| !one.settings.is_empty() || !one.sections.is_empty())
        .collect()
}
