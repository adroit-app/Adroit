//! The `settings` stream: the settings of the extensions a machine runs, as a
//! window sees and changes them.

use adroit_extension::SettingValue;
use adroit_extension_host::Host;
use adroit_protocol::extension::{
    Configured, SettingKind, SettingShown, SettingsReply, SettingsRequest,
};
use serde_json::Value;

/// Keeps a setting a window changed, so the machine starts with it again.
pub trait KeepSettings: Send + Sync {
    /// Keeps `key` of `extension` as `value`, or says why it could not.
    fn keep(&self, extension: &str, key: &str, value: &Value) -> Result<(), String>;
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
                return SettingsReply::Refused {
                    reason: "this machine keeps no settings file".into(),
                };
            };
            let keep = || kept.keep(&extension, &key, &value);
            match extensions.set(&extension, &key, value.clone(), keep) {
                Ok(()) => SettingsReply::Set,
                Err(error) => SettingsReply::Refused {
                    reason: error.to_string(),
                },
            }
        }
    }
}

fn listed(extensions: &Host) -> Vec<Configured> {
    extensions
        .configured()
        .into_iter()
        .filter(|(manifest, _)| !manifest.contributes.settings.is_empty())
        .map(|(manifest, values)| Configured {
            id: manifest.id.clone(),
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
        .collect()
}
