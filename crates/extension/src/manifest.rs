//! The manifest an extension comes with, `extension.toml`: what a host reads
//! before it runs the extension.

use std::collections::{BTreeMap, BTreeSet};

use adroit_protocol::extension::ClientKind;
pub use adroit_protocol::extension::Runs;
use semver::{Version, VersionReq};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::rpc::PROTOCOL;

/// The prefix of the ids only Adroit's own extensions may take.
pub const RESERVED: &str = "adroit.";
/// The keys an extension's table in the settings file holds for the host:
/// whether it is on, where its manifest is, and the repository it was
/// installed from.
const OWN_KEYS: [&str; 3] = ["enabled", "manifest", "from"];

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Manifest {
    /// `publisher.name`, each part of lower-case letters, digits and `-`.
    pub id: String,
    pub version: Version,
    /// What the user calls it; its id's own name when left out.
    #[serde(default)]
    pub name: Option<String>,
    /// What it does, in a sentence.
    #[serde(default)]
    pub about: Option<String>,
    pub engines: Engines,
    pub runs: Runs,
    /// The kinds of client its contributions are for; every kind when left
    /// out.
    #[serde(default)]
    pub clients: Option<BTreeSet<ClientKind>>,
    /// What it asks to reach of what the core mediates.
    #[serde(default)]
    pub permissions: BTreeSet<String>,
    /// Carried for a store to check; no host checks it yet.
    #[serde(default)]
    pub signature: Option<String>,
    pub entry: Entry,
    #[serde(default)]
    pub contributes: Contributes,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Engines {
    /// The versions of the extension protocol it speaks.
    pub adroit: VersionReq,
}

/// The command that runs it, and the commands that replace it on particular
/// operating systems, named as Rust names them (`macos`, `linux`).
#[derive(Clone, Debug, PartialEq, Deserialize)]
pub struct Entry {
    pub command: Vec<String>,
    #[serde(flatten)]
    pub on: BTreeMap<String, OsEntry>,
}

#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct OsEntry {
    pub command: Vec<String>,
}

impl Entry {
    /// The command to run it with on the operating system `os`.
    pub fn command_on(&self, os: &str) -> &[String] {
        self.on
            .get(os)
            .map_or(&self.command, |entry| &entry.command)
    }
}

#[derive(Clone, Debug, Default, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Contributes {
    #[serde(default)]
    pub status: Vec<Declared>,
    #[serde(default)]
    pub details: Vec<Declared>,
    #[serde(default)]
    pub commands: Vec<Declared>,
    #[serde(default)]
    pub settings: Vec<Setting>,
    #[serde(default)]
    pub providers: Vec<Provides>,
}

/// A part of the core's work the extension does, such as reading
/// repositories as a `vcs`.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Provides {
    pub kind: String,
    /// Of several providers of one kind, the one of the highest rank is
    /// preferred where both would do.
    #[serde(default)]
    pub rank: i64,
}

/// A contribution an extension may make.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Declared {
    pub id: String,
    pub title: String,
    /// The kinds of subject it is made about.
    pub subjects: BTreeSet<SubjectKind>,
    /// Narrows the extension's own clients for this contribution.
    #[serde(default)]
    pub clients: Option<BTreeSet<ClientKind>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SubjectKind {
    Machine,
    Workspace,
    Worktree,
    Session,
    Account,
}

/// A setting the user gives the extension; the core draws it and keeps its
/// value in the extension's table of the settings file.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(try_from = "RawSetting")]
pub struct Setting {
    pub key: String,
    pub title: String,
    pub value: SettingValue,
}

/// A setting as the manifest writes it, its type beside its other fields.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RawSetting {
    key: String,
    title: String,
    #[serde(rename = "type")]
    kind: String,
    default: toml::Value,
    #[serde(default)]
    of: Option<Vec<String>>,
}

impl TryFrom<RawSetting> for Setting {
    type Error = String;

    fn try_from(raw: RawSetting) -> Result<Self, String> {
        let wrong = || format!("the default of {} is not a {}", raw.key, raw.kind);
        let value = match (raw.kind.as_str(), &raw.default, raw.of) {
            ("boolean", toml::Value::Boolean(default), None) => {
                SettingValue::Boolean { default: *default }
            }
            ("number", toml::Value::Float(default), None) if !default.is_finite() => {
                return Err(format!("the default of {} is not a finite number", raw.key));
            }
            ("number", toml::Value::Integer(default), None) => SettingValue::Number {
                default: *default as f64,
            },
            ("number", toml::Value::Float(default), None) => {
                SettingValue::Number { default: *default }
            }
            ("string", toml::Value::String(default), None) => SettingValue::String {
                default: default.clone(),
            },
            ("choice", toml::Value::String(default), Some(of)) => SettingValue::Choice {
                of,
                default: default.clone(),
            },
            ("boolean" | "number" | "string" | "choice", _, _) => return Err(wrong()),
            (kind, _, _) => return Err(format!("{kind} is no type of setting")),
        };
        Ok(Self {
            key: raw.key,
            title: raw.title,
            value,
        })
    }
}

#[derive(Clone, Debug, PartialEq)]
pub enum SettingValue {
    Boolean {
        default: bool,
    },
    Number {
        default: f64,
    },
    String {
        default: String,
    },
    /// Any of the strings `of`.
    Choice {
        of: Vec<String>,
        default: String,
    },
}

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum ManifestError {
    #[error("the manifest does not read: {0}")]
    Unreadable(String),
    #[error("{0} is no extension id: it is publisher.name, of lower-case letters, digits and -")]
    Id(String),
    #[error("{0} is reserved for Adroit's own extensions")]
    Reserved(String),
    #[error("{id} speaks the extension protocol {wants}, and this host speaks {PROTOCOL}")]
    Engine { id: String, wants: VersionReq },
    #[error("{0} declares no command to run it with")]
    NoCommand(String),
    #[error("{0} runs for the desktop app, which shows nothing it adds: it can only provide")]
    Shown(String),
    #[error("{id} declares {what} {name} twice")]
    Twice {
        id: String,
        what: &'static str,
        name: String,
    },
    #[error("{id}: {key} is a key of the settings file's own, not a setting")]
    OwnKey { id: String, key: String },
    #[error("{id}: the default of {key} is not one of its choices")]
    Choice { id: String, key: String },
    #[error("{id} has no setting {key}")]
    NoSetting { id: String, key: String },
    #[error("{id}: {key} is {wants}")]
    Setting {
        id: String,
        key: String,
        wants: String,
    },
}

impl Manifest {
    /// Reads `text` as a manifest a host may run; `official` lets the id take
    /// the prefix reserved for Adroit's own extensions.
    pub fn parse(text: &str, official: bool) -> Result<Self, ManifestError> {
        let manifest: Self =
            toml::from_str(text).map_err(|e| ManifestError::Unreadable(e.to_string()))?;
        manifest.check(official)?;
        Ok(manifest)
    }

    fn check(&self, official: bool) -> Result<(), ManifestError> {
        let id = &self.id;
        if !is_id(id) {
            return Err(ManifestError::Id(id.clone()));
        }
        if id.starts_with(RESERVED) && !official {
            return Err(ManifestError::Reserved(id.clone()));
        }
        let protocol = Version::parse(PROTOCOL).expect("the protocol's version parses");
        if !self.engines.adroit.matches(&protocol) {
            return Err(ManifestError::Engine {
                id: id.clone(),
                wants: self.engines.adroit.clone(),
            });
        }
        let runnable =
            |command: &[String]| command.first().is_some_and(|program| !program.is_empty());
        if !runnable(&self.entry.command) || !self.entry.on.values().all(|on| runnable(&on.command))
        {
            return Err(ManifestError::NoCommand(id.clone()));
        }
        let contributes = &self.contributes;
        let shows = [
            &contributes.status,
            &contributes.details,
            &contributes.commands,
        ];
        if self.runs == Runs::Window && shows.iter().any(|declared| !declared.is_empty()) {
            return Err(ManifestError::Shown(id.clone()));
        }
        for (what, declared) in [
            ("the status", &contributes.status),
            ("the details", &contributes.details),
            ("the command", &contributes.commands),
        ] {
            once(id, what, declared.iter().map(|one| &one.id))?;
        }
        once(
            id,
            "the provider",
            contributes.providers.iter().map(|one| &one.kind),
        )?;
        once(
            id,
            "the setting",
            contributes.settings.iter().map(|one| &one.key),
        )?;
        for setting in &contributes.settings {
            if OWN_KEYS.contains(&setting.key.as_str()) {
                return Err(ManifestError::OwnKey {
                    id: id.clone(),
                    key: setting.key.clone(),
                });
            }
            if let SettingValue::Choice { of, default } = &setting.value
                && !of.contains(default)
            {
                return Err(ManifestError::Choice {
                    id: id.clone(),
                    key: setting.key.clone(),
                });
            }
        }
        Ok(())
    }

    /// The settings to hand the extension: those `given`, each of the type it
    /// declares, and the default of each not given.
    pub fn settings(
        &self,
        given: &Map<String, Value>,
    ) -> Result<Map<String, Value>, ManifestError> {
        let mut settings = Map::new();
        for (key, value) in given {
            let declared = self
                .contributes
                .settings
                .iter()
                .find(|setting| &setting.key == key)
                .ok_or_else(|| ManifestError::NoSetting {
                    id: self.id.clone(),
                    key: key.clone(),
                })?;
            if !declared.value.holds(value) {
                return Err(ManifestError::Setting {
                    id: self.id.clone(),
                    key: key.clone(),
                    wants: declared.value.wants(),
                });
            }
            settings.insert(key.clone(), value.clone());
        }
        for setting in &self.contributes.settings {
            settings
                .entry(setting.key.clone())
                .or_insert_with(|| setting.value.default());
        }
        Ok(settings)
    }

    /// What it declares it provides as `kind`, if anything.
    pub fn provides(&self, kind: &str) -> Option<&Provides> {
        self.contributes
            .providers
            .iter()
            .find(|provides| provides.kind == kind)
    }

    /// Whether what it declares as `declared` is for the client `kind`; with
    /// no kind, whether it is for every kind.
    pub fn is_for(&self, declared: &Declared, kind: Option<&ClientKind>) -> bool {
        let allows = |clients: &Option<BTreeSet<ClientKind>>| {
            clients
                .as_ref()
                .is_none_or(|clients| kind.is_some_and(|kind| clients.contains(kind)))
        };
        allows(&self.clients) && allows(&declared.clients)
    }
}

impl SettingValue {
    fn holds(&self, value: &Value) -> bool {
        match (self, value) {
            (Self::Boolean { .. }, Value::Bool(_))
            | (Self::Number { .. }, Value::Number(_))
            | (Self::String { .. }, Value::String(_)) => true,
            (Self::Choice { of, .. }, Value::String(chosen)) => of.contains(chosen),
            _ => false,
        }
    }

    fn wants(&self) -> String {
        match self {
            Self::Boolean { .. } => "true or false".into(),
            Self::Number { .. } => "a number".into(),
            Self::String { .. } => "a string".into(),
            Self::Choice { of, .. } => format!("one of {}", of.join(", ")),
        }
    }

    /// What it is when the user gives nothing.
    pub fn default(&self) -> Value {
        match self {
            Self::Boolean { default } => Value::Bool(*default),
            Self::Number { default } => json!(default),
            Self::String { default } | Self::Choice { default, .. } => {
                Value::String(default.clone())
            }
        }
    }
}

fn is_id(id: &str) -> bool {
    let part = |part: &str| {
        !part.is_empty()
            && part
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    };
    matches!(id.split_once('.'), Some((publisher, name)) if part(publisher) && part(name))
}

fn once<'a>(
    id: &str,
    what: &'static str,
    names: impl Iterator<Item = &'a String>,
) -> Result<(), ManifestError> {
    let mut seen = BTreeSet::new();
    for name in names {
        if !seen.insert(name) {
            return Err(ManifestError::Twice {
                id: id.to_string(),
                what,
                name: name.clone(),
            });
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    const RESOURCES: &str = r#"
id = "adroit.resources"
version = "0.1.0"
name = "Resources"
about = "Processor, graphics, memory and storage of the machine."
runs = "machine"
clients = ["desktop", "web"]
permissions = ["machine.resources"]

[engines]
adroit = "^0.1"

[entry]
command = ["adroit-next", "extension", "resources"]

[entry.macos]
command = ["adroit-next", "extension", "resources", "--mac"]

[[contributes.status]]
id = "memory"
title = "Memory"
subjects = ["machine"]
clients = ["desktop"]

[[contributes.settings]]
key = "every"
title = "Seconds between readings"
type = "number"
default = 5
"#;

    fn with(text: &str, replaced: &str, by: &str) -> String {
        assert!(text.contains(replaced), "{replaced}");
        text.replacen(replaced, by, 1)
    }

    #[test]
    fn a_manifest_names_the_extension_where_it_runs_and_what_it_adds() {
        let manifest = Manifest::parse(RESOURCES, true).unwrap();

        assert_eq!(manifest.id, "adroit.resources");
        assert_eq!(manifest.version, Version::new(0, 1, 0));
        assert_eq!(manifest.runs, Runs::Machine);
        assert_eq!(manifest.contributes.status[0].id, "memory");
        assert_eq!(
            manifest.contributes.status[0].subjects,
            [SubjectKind::Machine].into()
        );
        assert_eq!(
            manifest.contributes.settings[0].value,
            SettingValue::Number { default: 5.0 }
        );
    }

    #[test]
    fn the_command_is_the_one_for_the_operating_system_when_it_names_one() {
        let manifest = Manifest::parse(RESOURCES, true).unwrap();

        assert_eq!(manifest.entry.command_on("macos").last().unwrap(), "--mac");
        assert_eq!(
            manifest.entry.command_on("linux").last().unwrap(),
            "resources"
        );
    }

    #[test]
    fn an_id_is_a_publisher_and_a_name_in_lower_case() {
        for bad in [
            "resources",
            "Adroit.resources",
            "a.",
            ".b",
            "a.b c",
            "a_b.c",
        ] {
            let text = with(RESOURCES, "\"adroit.resources\"", &format!("{bad:?}"));
            assert_eq!(
                Manifest::parse(&text, true),
                Err(ManifestError::Id(bad.into())),
                "{bad}"
            );
        }
        let text = with(RESOURCES, "\"adroit.resources\"", "\"me.res-2\"");
        assert!(Manifest::parse(&text, false).is_ok());
    }

    #[test]
    fn only_adroit_s_own_extensions_take_the_reserved_prefix() {
        assert_eq!(
            Manifest::parse(RESOURCES, false),
            Err(ManifestError::Reserved("adroit.resources".into()))
        );
    }

    #[test]
    fn an_extension_for_another_version_of_the_protocol_is_not_run() {
        let text = with(RESOURCES, "\"^0.1\"", "\"^2\"");

        assert!(matches!(
            Manifest::parse(&text, true),
            Err(ManifestError::Engine { .. })
        ));
    }

    #[test]
    fn an_extension_needs_a_command_to_run_with() {
        let text = with(
            RESOURCES,
            "command = [\"adroit-next\", \"extension\", \"resources\"]\n",
            "command = []\n",
        );

        assert_eq!(
            Manifest::parse(&text, true),
            Err(ManifestError::NoCommand("adroit.resources".into()))
        );
    }

    #[test]
    fn a_command_names_a_program() {
        let text = with(
            RESOURCES,
            "command = [\"adroit-next\", \"extension\", \"resources\", \"--mac\"]",
            "command = [\"\"]",
        );

        assert_eq!(
            Manifest::parse(&text, true),
            Err(ManifestError::NoCommand("adroit.resources".into()))
        );
    }

    #[test]
    fn a_number_s_default_is_finite() {
        let text = with(RESOURCES, "default = 5", "default = nan");

        assert!(matches!(
            Manifest::parse(&text, true),
            Err(ManifestError::Unreadable(why)) if why.contains("not a finite number")
        ));
    }

    #[test]
    fn an_extension_may_provide_part_of_the_core_s_work() {
        let text = format!("{RESOURCES}\n[[contributes.providers]]\nkind = \"vcs\"\nrank = 10\n");

        let manifest = Manifest::parse(&text, true).unwrap();

        assert_eq!(
            manifest.contributes.providers,
            [Provides {
                kind: "vcs".into(),
                rank: 10
            }]
        );
        assert_eq!(manifest.provides("vcs").map(|one| one.rank), Some(10));
        assert_eq!(manifest.provides("editor"), None);
    }

    #[test]
    fn a_provider_is_declared_once_for_a_kind() {
        let text = format!(
            "{RESOURCES}\n[[contributes.providers]]\nkind = \"vcs\"\n\n[[contributes.providers]]\nkind = \"vcs\"\n"
        );

        assert_eq!(
            Manifest::parse(&text, true),
            Err(ManifestError::Twice {
                id: "adroit.resources".into(),
                what: "the provider",
                name: "vcs".into(),
            })
        );
    }

    #[test]
    fn a_contribution_or_setting_is_declared_once() {
        let text = format!(
            "{RESOURCES}\n[[contributes.status]]\nid = \"memory\"\ntitle = \"Again\"\nsubjects = [\"machine\"]\n"
        );

        assert_eq!(
            Manifest::parse(&text, true),
            Err(ManifestError::Twice {
                id: "adroit.resources".into(),
                what: "the status",
                name: "memory".into(),
            })
        );
    }

    #[test]
    fn a_setting_is_not_named_as_the_settings_file_names_its_own_keys() {
        for key in ["manifest", "enabled"] {
            let text = format!(
                "{RESOURCES}\n[[contributes.settings]]\nkey = \"{key}\"\ntitle = \"T\"\ntype = \"string\"\ndefault = \"\"\n"
            );

            assert_eq!(
                Manifest::parse(&text, true),
                Err(ManifestError::OwnKey {
                    id: "adroit.resources".into(),
                    key: key.into(),
                })
            );
        }
    }

    #[test]
    fn a_choice_defaults_to_one_of_its_choices() {
        let text = format!(
            "{RESOURCES}\n[[contributes.settings]]\nkey = \"unit\"\ntitle = \"Unit\"\ntype = \"choice\"\nof = [\"GB\", \"GiB\"]\ndefault = \"MB\"\n"
        );

        assert_eq!(
            Manifest::parse(&text, true),
            Err(ManifestError::Choice {
                id: "adroit.resources".into(),
                key: "unit".into(),
            })
        );
    }

    #[test]
    fn a_setting_s_default_is_of_its_type() {
        let text = with(RESOURCES, "default = 5", "default = \"five\"");

        assert!(matches!(
            Manifest::parse(&text, true),
            Err(ManifestError::Unreadable(why)) if why.contains("the default of every is not a number")
        ));
    }

    #[test]
    fn one_for_the_desktop_app_provides_and_adds_nothing_to_show() {
        let window = with(RESOURCES, "runs = \"machine\"", "runs = \"window\"");
        let shows = window.split("[[contributes.status]]").next().unwrap();
        let provides = format!("{shows}\n[[contributes.providers]]\nkind = \"editor\"\n");

        assert!(matches!(
            Manifest::parse(&window, true),
            Err(ManifestError::Shown(_))
        ));
        assert!(Manifest::parse(&provides, true).is_ok());
    }

    #[test]
    fn a_field_the_manifest_does_not_know_is_refused() {
        let text = format!("color = \"red\"\n{RESOURCES}");

        assert!(matches!(
            Manifest::parse(&text, true),
            Err(ManifestError::Unreadable(_))
        ));
    }

    #[test]
    fn a_contribution_is_for_the_clients_both_it_and_its_extension_name() {
        let manifest = Manifest::parse(RESOURCES, true).unwrap();
        let memory = &manifest.contributes.status[0];

        assert!(manifest.is_for(memory, Some(&ClientKind::new("desktop"))));
        assert!(!manifest.is_for(memory, Some(&ClientKind::new("web"))));
        assert!(!manifest.is_for(memory, Some(&ClientKind::new("ios"))));
    }

    #[test]
    fn the_settings_handed_over_are_those_given_and_the_defaults_of_the_rest() {
        let text = format!(
            "{RESOURCES}\n[[contributes.settings]]\nkey = \"unit\"\ntitle = \"Unit\"\ntype = \"choice\"\nof = [\"GB\", \"GiB\"]\ndefault = \"GB\"\n"
        );
        let manifest = Manifest::parse(&text, true).unwrap();
        let given = |value: Value| value.as_object().unwrap().clone();

        assert_eq!(
            manifest.settings(&given(json!({"unit": "GiB"}))),
            Ok(given(json!({"unit": "GiB", "every": 5.0})))
        );
        assert_eq!(
            manifest.settings(&given(json!({"colour": "red"}))),
            Err(ManifestError::NoSetting {
                id: "adroit.resources".into(),
                key: "colour".into()
            })
        );
        assert_eq!(
            manifest.settings(&given(json!({"every": "often"}))),
            Err(ManifestError::Setting {
                id: "adroit.resources".into(),
                key: "every".into(),
                wants: "a number".into()
            })
        );
        assert!(manifest.settings(&given(json!({"unit": "MB"}))).is_err());
    }

    #[test]
    fn a_window_that_names_no_kind_is_shown_only_what_is_for_every_kind() {
        let manifest = Manifest::parse(RESOURCES, true).unwrap();
        let text = with(RESOURCES, "clients = [\"desktop\", \"web\"]\n", "");
        let text = with(&text, "clients = [\"desktop\"]\n", "");
        let open = Manifest::parse(&text, true).unwrap();

        assert!(!manifest.is_for(&manifest.contributes.status[0], None));
        assert!(open.is_for(&open.contributes.status[0], None));
    }

    #[test]
    fn leaving_the_clients_out_is_for_every_kind_even_one_yet_to_come() {
        let text = with(RESOURCES, "clients = [\"desktop\", \"web\"]\n", "");
        let text = with(&text, "clients = [\"desktop\"]\n", "");
        let manifest = Manifest::parse(&text, true).unwrap();

        assert!(manifest.is_for(
            &manifest.contributes.status[0],
            Some(&ClientKind::new("android"))
        ));
    }
}
