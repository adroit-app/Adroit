//! adroit.neovim, adroit.helix, adroit.emacs and adroit.other-editor: each an
//! editor run in a terminal, provided to the core in the terms of
//! [`adroit_extension::editor`].

use std::io;

use adroit_extension::editor::{KIND, Offered, Opened, Request};
use adroit_extension::{Event, Link, RpcError};
use serde_json::{Map, Value};

/// adroit.neovim's manifest. The host replaces the program each names with
/// the one it runs from.
pub const NEOVIM_MANIFEST: &str = r#"
id = "adroit.neovim"
version = "0.1.0"
name = "Neovim"
about = "Opens files in nvim, with your own configuration."
runs = "window"

[engines]
adroit = "^0.1"

[entry]
command = ["adroit-next", "extension", "neovim"]

[[contributes.providers]]
kind = "editor"
rank = 30
"#;

pub const HELIX_MANIFEST: &str = r#"
id = "adroit.helix"
version = "0.1.0"
name = "Helix"
about = "Opens files in hx, with your own configuration."
runs = "window"

[engines]
adroit = "^0.1"

[entry]
command = ["adroit-next", "extension", "helix"]

[[contributes.providers]]
kind = "editor"
rank = 20
"#;

pub const EMACS_MANIFEST: &str = r#"
id = "adroit.emacs"
version = "0.1.0"
name = "Emacs"
about = "Opens files in emacs, with your own configuration."
runs = "window"

[engines]
adroit = "^0.1"

[entry]
command = ["adroit-next", "extension", "emacs"]

[[contributes.providers]]
kind = "editor"
rank = 10
"#;

/// adroit.other-editor's manifest: whichever program the user names.
pub const OTHER_MANIFEST: &str = r#"
id = "adroit.other-editor"
version = "0.1.0"
name = "Other editor"
about = "Opens files in any editor that runs in a terminal."
runs = "window"

[engines]
adroit = "^0.1"

[entry]
command = ["adroit-next", "extension", "other-editor"]

[[contributes.providers]]
kind = "editor"

[[contributes.settings]]
key = "command"
title = "Another editor's command, run in a terminal with the file after it"
type = "string"
default = ""
"#;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Editor {
    Neovim,
    Helix,
    Emacs,
    Other,
}

impl Editor {
    /// Its name and the command the file is named after; none while the user
    /// has named none.
    fn runs(self, settings: &Map<String, Value>) -> Option<(String, Vec<String>)> {
        let (name, command) = match self {
            Editor::Neovim => ("Neovim", vec!["nvim"]),
            Editor::Helix => ("Helix", vec!["hx"]),
            Editor::Emacs => ("Emacs", vec!["emacs", "-nw"]),
            Editor::Other => {
                let command: Vec<&str> = settings
                    .get("command")
                    .and_then(Value::as_str)
                    .unwrap_or_default()
                    .split_whitespace()
                    .collect();
                let program = command.first()?;
                (program.rsplit('/').next()?, command)
            }
        };
        Some((
            name.into(),
            command.into_iter().map(str::to_owned).collect(),
        ))
    }

    fn answer(self, settings: &Map<String, Value>, asked: Value) -> Result<Value, RpcError> {
        let refused = |message: String| RpcError {
            code: RpcError::INVALID_PARAMS,
            message,
        };
        let request: Request =
            serde_json::from_value(asked).map_err(|error| refused(error.to_string()))?;
        let runs = self.runs(settings);
        let answer = match request {
            Request::Offer => {
                let offered = runs.map(|(name, command)| Offered {
                    name,
                    program: command[0].clone(),
                });
                serde_json::to_value(offered)
            }
            Request::Open { path } => {
                let (_, mut command) =
                    runs.ok_or_else(|| refused("no editor's command is set".into()))?;
                command.push(path);
                serde_json::to_value(Opened { command })
            }
        };
        Ok(answer.expect("an answer serializes"))
    }
}

/// Serves its host on standard input and output until the host is done.
pub async fn run(editor: Editor) -> io::Result<()> {
    let (mut link, settings) = Link::stdio().await?;
    loop {
        match link.next().await {
            Event::Provide {
                request,
                provider,
                asked,
            } => {
                let answer = if provider == KIND {
                    editor.answer(&settings, asked)
                } else {
                    Err(RpcError {
                        code: RpcError::METHOD_NOT_FOUND,
                        message: format!("it provides no {provider}"),
                    })
                };
                link.replier().provided(&request, answer).await?;
            }
            Event::Shutdown { request } => link.let_go(&request).await?,
            Event::End => return Ok(()),
            Event::Watch(_) | Event::Unwatch(_) | Event::Command { .. } => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use adroit_extension::Manifest;
    use serde_json::json;

    use super::*;

    #[test]
    fn each_manifest_reads_and_provides_an_editor() {
        for manifest in [
            NEOVIM_MANIFEST,
            HELIX_MANIFEST,
            EMACS_MANIFEST,
            OTHER_MANIFEST,
        ] {
            let manifest = Manifest::parse(manifest, true).unwrap();
            assert!(manifest.provides(KIND).is_some(), "{}", manifest.id);
        }
    }

    #[test]
    fn an_editor_is_run_with_the_file_after_its_command() {
        let open = json!({"call": "open", "path": "/w/a b.rs"});
        assert_eq!(
            Editor::Emacs.answer(&Map::new(), open.clone()).unwrap(),
            json!({"command": ["emacs", "-nw", "/w/a b.rs"]})
        );
        let set = json!({"command": "/opt/bin/micro -clipboard off"});
        assert_eq!(
            Editor::Other
                .answer(set.as_object().unwrap(), open)
                .unwrap(),
            json!({"command": ["/opt/bin/micro", "-clipboard", "off", "/w/a b.rs"]})
        );
    }

    #[test]
    fn another_editor_is_offered_once_its_command_is_set() {
        let offer = json!({"call": "offer"});
        let set = json!({"command": "/opt/bin/micro"});

        let none = Editor::Other.answer(&Map::new(), offer.clone()).unwrap();
        let offered = Editor::Other.answer(set.as_object().unwrap(), offer);

        assert_eq!(none, Value::Null);
        assert_eq!(
            offered.unwrap(),
            json!({"name": "micro", "program": "/opt/bin/micro"})
        );
    }
}
