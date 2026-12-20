//! The `settings` stream: the extensions of a machine and its settings, as a
//! window sees and changes them.

use adroit_protocol::extension::{
    MachineChange, MachineSettings, SettingsReply, SettingsRequest, ThemeFile,
};
use serde_json::Value;

use crate::extensions::Extensions;
use crate::terminals::Terminals;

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

/// Answers `asked` of `extensions`, whose programs `terminals` would find; a
/// change is kept by `kept`, and refused when nothing keeps one.
pub(crate) async fn answer(
    asked: SettingsRequest,
    extensions: &Extensions,
    terminals: &Terminals,
    kept: Option<&dyn KeepSettings>,
) -> SettingsReply {
    match asked {
        SettingsRequest::List => match extensions.listed(|name| terminals.finds(name)).await {
            Ok(extensions) => SettingsReply::Listed { extensions },
            Err(reason) => SettingsReply::Refused { reason },
        },
        SettingsRequest::Enable { extension, on } => done(extensions.turn(&extension, on).await),
        SettingsRequest::Inspect { from } => match extensions.inspect(from).await {
            Ok(extension) => SettingsReply::Inspected {
                extension: Box::new(extension),
            },
            Err(reason) => SettingsReply::Refused { reason },
        },
        SettingsRequest::Install { from } => done(extensions.install(from).await),
        SettingsRequest::Uninstall { extension } => done(extensions.uninstall(&extension).await),
        SettingsRequest::Set {
            extension,
            key,
            value,
        } => {
            let Some(kept) = kept else {
                return no_file();
            };
            done(extensions.set(&extension, &key, value, kept).await)
        }
        SettingsRequest::Machine => match kept.map(KeepSettings::machine) {
            Some(Ok(settings)) => SettingsReply::Machine { settings },
            Some(Err(reason)) => SettingsReply::Refused { reason },
            None => no_file(),
        },
        SettingsRequest::SetMachine { change } => match kept {
            Some(kept) => done(kept.keep_machine(&change)),
            None => no_file(),
        },
        SettingsRequest::Themes => match kept.map(KeepSettings::themes) {
            Some(Ok((folder, themes))) => SettingsReply::Themes { folder, themes },
            Some(Err(reason)) => SettingsReply::Refused { reason },
            None => no_file(),
        },
    }
}

fn done(kept: Result<(), String>) -> SettingsReply {
    match kept {
        Ok(()) => SettingsReply::Set,
        Err(reason) => SettingsReply::Refused { reason },
    }
}

fn no_file() -> SettingsReply {
    SettingsReply::Refused {
        reason: "this machine keeps no settings file".into(),
    }
}
