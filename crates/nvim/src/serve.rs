//! The extension's side: editors opened, typed in and read as windows ask,
//! and what each draws told back.

use std::collections::HashMap;
use std::io;

use adroit_extension::editor::{EditorRequest, EditorText};
use adroit_extension::{Event, Link, RpcError};
use serde_json::{Map, Value};
use tokio::io::AsyncWrite;
use tokio::process::Command;
use tokio::sync::mpsc;

use crate::editor::{Editor, Start, Told};

/// The kind of provider it is.
const EDITOR: &str = "editor";

/// What Neovim the user writes prompts in: the program, and the name its
/// configuration is kept under.
pub const MANIFEST: &str = r#"
id = "adroit.nvim"
version = "0.1.0"
runs = "window"
clients = ["desktop"]

[engines]
adroit = "^0.1"

[entry]
command = ["adroit-next", "extension", "nvim"]

[[contributes.providers]]
kind = "editor"

[[contributes.settings]]
key = "program"
title = "Neovim program"
type = "string"
default = "nvim"

[[contributes.settings]]
key = "appname"
title = "Configuration name (NVIM_APPNAME)"
type = "string"
default = "adroit-next-prompt"
"#;

/// Neovim as `settings` name it.
pub fn neovim(settings: &Map<String, Value>) -> Command {
    let setting = |key: &str, default: &str| {
        settings
            .get(key)
            .and_then(Value::as_str)
            .filter(|value| !value.is_empty())
            .unwrap_or(default)
            .to_string()
    };
    let mut command = Command::new(setting("program", "nvim"));
    command.env("NVIM_APPNAME", setting("appname", "adroit-next-prompt"));
    command
}

/// Runs as the host runs it, over standard input and output.
pub async fn run() -> io::Result<()> {
    let (link, settings) = Link::stdio().await?;
    serve(link, move || neovim(&settings)).await
}

/// Serves the host on `link`, opening each editor with what `neovim` makes.
pub async fn serve<W: AsyncWrite + Unpin + Send + 'static>(
    mut link: Link<W>,
    neovim: impl Fn() -> Command,
) -> io::Result<()> {
    let replier = link.replier();
    let (told, mut telling) = mpsc::unbounded_channel::<(String, Told)>();
    tokio::spawn({
        let replier = replier.clone();
        async move {
            while let Some((editor, told)) = telling.recv().await {
                let sent = match told {
                    Told::Draw(frame) => replier.draw(editor, frame).await,
                    Told::Act(action) => replier.act(editor, action).await,
                    Told::Complete { word, column } => replier.complete(editor, word, column).await,
                };
                if sent.is_err() {
                    return;
                }
            }
        }
    });
    let mut editors: HashMap<String, Editor> = HashMap::new();
    loop {
        match link.next().await {
            Event::Provide {
                request,
                provider,
                asked,
            } => {
                let outcome = if provider == EDITOR {
                    match serde_json::from_value(asked) {
                        Ok(asked) => answer(&mut editors, asked, &neovim, &told).await,
                        Err(e) => Err(refused(format!("not an editor's request: {e}"))),
                    }
                } else {
                    Err(refused(format!("it provides no {provider}")))
                };
                replier.provided(&request, outcome).await?;
            }
            Event::Command { request, id, .. } => {
                replier
                    .answer(&request, Err(refused(format!("no command {id}"))))
                    .await?;
            }
            Event::Shutdown { request } => {
                editors.clear();
                link.let_go(&request).await?;
            }
            Event::End => return Ok(()),
            Event::Watch(_) | Event::Unwatch(_) => {}
        }
    }
}

fn refused(message: String) -> RpcError {
    RpcError {
        code: -32000,
        message,
    }
}

async fn answer(
    editors: &mut HashMap<String, Editor>,
    asked: EditorRequest,
    neovim: &impl Fn() -> Command,
    told: &mpsc::UnboundedSender<(String, Told)>,
) -> Result<Value, RpcError> {
    let failed = |e: crate::editor::Error| refused(e.to_string());
    let name = asked.editor().to_string();
    if let EditorRequest::Open {
        text,
        columns,
        rows,
        read,
        background,
        ..
    } = &asked
    {
        // Opened afresh, an open editor's Neovim ends with it.
        editors.remove(&name);
        let (sent, mut drawn) = mpsc::unbounded_channel();
        let start = Start {
            read: *read,
            background: *background,
        };
        let editor = Editor::start(neovim(), text, *columns, *rows, sent, start)
            .await
            .map_err(failed)?;
        let told = told.clone();
        let named = name.clone();
        tokio::spawn(async move {
            while let Some(one) = drawn.recv().await {
                if told.send((named.clone(), one)).is_err() {
                    return;
                }
            }
        });
        editors.insert(name, editor);
        return Ok(Value::Null);
    }
    if let EditorRequest::Close { .. } = asked {
        let editor = editors
            .remove(&name)
            .ok_or_else(|| refused(format!("no editor {name} is open")))?;
        let text = editor.text().await.map_err(failed)?;
        return Ok(serde_json::json!(EditorText { text }));
    }
    let editor = editors
        .get(&name)
        .ok_or_else(|| refused(format!("no editor {name} is open")))?;
    match asked {
        EditorRequest::Keys { keys, .. } => editor.keys(&keys).await.map_err(failed)?,
        EditorRequest::Paste { text, .. } => editor.paste(&text).await.map_err(failed)?,
        EditorRequest::Resize { columns, rows, .. } => {
            editor.resize(columns, rows).await.map_err(failed)?
        }
        EditorRequest::Text { .. } => {
            let text = editor.text().await.map_err(failed)?;
            return Ok(serde_json::json!(EditorText { text }));
        }
        EditorRequest::Set { text, .. } => editor.set(&text).await.map_err(failed)?,
        EditorRequest::Offer {
            word,
            column,
            items,
            ..
        } => editor.offer(&word, column, &items).await.map_err(failed)?,
        EditorRequest::Open { .. } | EditorRequest::Close { .. } => {}
    }
    Ok(Value::Null)
}

#[cfg(test)]
mod tests {
    use adroit_extension::{Manifest, Runs};

    use super::*;

    #[test]
    fn it_runs_beside_the_desktop_app_and_provides_an_editor() {
        let manifest = Manifest::parse(MANIFEST, true).unwrap();
        assert_eq!(manifest.runs, Runs::Window);
        assert!(manifest.provides(EDITOR).is_some());
    }

    #[test]
    fn neovim_is_the_program_and_configuration_the_settings_name() {
        let settings = serde_json::json!({"program": "/opt/nvim", "appname": "mine"});
        let command = neovim(settings.as_object().unwrap());
        let command = command.as_std();
        assert_eq!(command.get_program(), "/opt/nvim");
        assert!(
            command
                .get_envs()
                .any(|(key, value)| key == "NVIM_APPNAME" && value == Some("mine".as_ref()))
        );
    }
}
