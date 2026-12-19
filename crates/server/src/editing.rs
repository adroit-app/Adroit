//! Opening files in the editors extensions provide, and the copies of other
//! machines' files being edited here.
//!
//! Each copy has a folder of its own: the file as its editor opened it, and
//! `copy.json`, the record of what it is a copy of.

use std::io;
use std::path::{Path, PathBuf};

use adroit_extension::editor::{KIND, Offered, Opened, Request};
use adroit_extension_host::Host;
use adroit_protocol::editing::{Copy, Edited, EditingReply, EditingRequest, Editor};
use adroit_protocol::file::{FileReply, MAX_TEXT};
use adroit_protocol::terminals::{Editing, Terminal};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};

use crate::terminals::{Terminals, editing_tags};

const RECORD: &str = "copy.json";
/// The folder in a copy's that holds the file, apart from the record, which
/// the file may be named as.
const HELD: &str = "file";

/// What a copy is of, and how far it was carried back.
#[derive(Clone, Debug, Serialize, Deserialize)]
struct Record {
    terminal: String,
    machine: String,
    path: String,
    carried: String,
}

/// The copies of other machines' files an environment keeps. One whose editor
/// has ended stays until what was saved in it is carried back.
pub(crate) struct Copies {
    dir: PathBuf,
}

impl Copies {
    pub(crate) fn open(dir: PathBuf) -> io::Result<Self> {
        crate::serve::private_dir(&dir)?;
        let copies = Self { dir };
        // One with no record was never opened: the server ended meanwhile.
        for folder in copies.folders()? {
            if !folder.join(RECORD).exists() {
                std::fs::remove_dir_all(folder)?;
            }
        }
        Ok(copies)
    }

    fn folders(&self) -> io::Result<Vec<PathBuf>> {
        std::fs::read_dir(&self.dir)?
            .map(|entry| Ok(entry?.path()))
            .collect()
    }

    /// Makes a copy holding `text` of the file at `path`, and gives its
    /// folder and the file in it.
    fn make(&self, path: &str, text: &str) -> io::Result<(PathBuf, PathBuf)> {
        let name = Path::new(path)
            .file_name()
            .ok_or_else(|| io::Error::other(format!("{path} names no file")))?;
        let folder = tempfile::tempdir_in(&self.dir)?.keep();
        let held = folder.join(HELD);
        crate::serve::private_dir(&folder)?;
        std::fs::create_dir(&held)?;
        let file = held.join(name);
        std::fs::write(&file, text)?;
        Ok((folder, file))
    }

    fn record(folder: &Path, record: &Record) -> io::Result<()> {
        let part = folder.join(format!("{RECORD}.part"));
        std::fs::write(&part, serde_json::to_vec(record)?)?;
        std::fs::rename(part, folder.join(RECORD))
    }

    fn records(&self) -> Vec<(PathBuf, Record)> {
        let folders = self.folders().unwrap_or_default();
        let mut records: Vec<_> = folders
            .into_iter()
            .filter_map(|folder| {
                let record = std::fs::read(folder.join(RECORD)).ok()?;
                Some((folder, serde_json::from_slice(&record).ok()?))
            })
            .collect();
        records.sort_by(|one, other| one.0.cmp(&other.0));
        records
    }

    fn of(&self, terminal: &str) -> Result<(PathBuf, Record), String> {
        self.records()
            .into_iter()
            .find(|(_, record)| record.terminal == terminal)
            .ok_or_else(|| format!("no copy is edited in the terminal {terminal}"))
    }

    /// Every copy, those let go left out: their editor has ended and what it
    /// saved is carried back.
    fn read(&self, records: Vec<(PathBuf, Record)>, runs: impl Fn(&str) -> bool) -> Vec<Copy> {
        let mut copies = Vec::new();
        for (folder, record) in records {
            let running = runs(&record.terminal);
            // An editor that saves by renaming leaves no file for a moment.
            let saved = std::fs::read(held(&folder, &record))
                .map(|text| adroit_files::version(&text))
                .unwrap_or_else(|_| record.carried.clone());
            if !running && saved == record.carried {
                let _ = std::fs::remove_dir_all(folder);
                continue;
            }
            copies.push(Copy {
                terminal: record.terminal,
                machine: record.machine,
                path: record.path,
                carried: record.carried,
                saved,
                running,
            });
        }
        copies
    }

    pub(crate) async fn listed(&self, terminals: &Terminals) -> EditingReply {
        // The records first, so the terminal of each is already listed; and
        // the files last, so nothing an ended editor saved is missed.
        let records = self.records();
        if records.is_empty() {
            return EditingReply::Copies { copies: Vec::new() };
        }
        match terminals.list().await {
            Ok(terminals) => EditingReply::Copies {
                copies: self.read(records, |id| runs(&terminals, id)),
            },
            Err(reason) => EditingReply::Refused { reason },
        }
    }
}

fn runs(terminals: &[Terminal], id: &str) -> bool {
    terminals.iter().any(|one| one.id == id && one.running)
}

fn held(folder: &Path, record: &Record) -> PathBuf {
    let name = Path::new(&record.path).file_name().unwrap_or_default();
    folder.join(HELD).join(name)
}

pub(crate) async fn answer(
    request: EditingRequest,
    copies: &Copies,
    extensions: &Host,
    terminals: &Terminals,
) -> EditingReply {
    let answered = match request {
        EditingRequest::Editors => Ok(EditingReply::Editors {
            editors: editors(extensions, terminals).await,
        }),
        EditingRequest::Open {
            editor,
            file,
            cols,
            rows,
        } => open(copies, extensions, terminals, &editor, file, (cols, rows))
            .await
            .map(|terminal| EditingReply::Opened {
                terminal: Box::new(terminal),
            }),
        EditingRequest::Watch => Ok(copies.listed(terminals).await),
        EditingRequest::Read { terminal } => copies.of(&terminal).and_then(|(folder, record)| {
            match adroit_files::read_text(&held(&folder, &record)) {
                FileReply::Text { text, version } => Ok(EditingReply::Text {
                    text,
                    version,
                    carried: record.carried,
                }),
                FileReply::Refused { reason } => Err(reason),
                _ => unreachable!("a read gives the text or refuses"),
            }
        }),
        EditingRequest::Carried { terminal, version } => {
            copies.of(&terminal).and_then(|(folder, mut record)| {
                record.carried = version;
                Copies::record(&folder, &record)
                    .map(|()| EditingReply::Done)
                    .map_err(|error| error.to_string())
            })
        }
        EditingRequest::Discard { terminal } => discard(copies, terminals, &terminal).await,
    };
    answered.unwrap_or_else(|reason| EditingReply::Refused { reason })
}

async fn discard(
    copies: &Copies,
    terminals: &Terminals,
    terminal: &str,
) -> Result<EditingReply, String> {
    let (folder, _) = copies.of(terminal)?;
    if runs(&terminals.list().await?, terminal) {
        return Err("its editor still runs".into());
    }
    std::fs::remove_dir_all(folder).map_err(|error| error.to_string())?;
    Ok(EditingReply::Done)
}

async fn asked<Answer: DeserializeOwned>(
    extensions: &Host,
    editor: &str,
    request: &Request,
) -> Result<Answer, String> {
    let request = serde_json::to_value(request).map_err(|error| error.to_string())?;
    let answer = extensions
        .provide(editor, KIND, request)
        .await
        .map_err(|error| error.to_string())?;
    serde_json::from_value(answer).map_err(|error| format!("{editor} answered wrongly: {error}"))
}

async fn offered(
    extensions: &Host,
    terminals: &Terminals,
    editor: &str,
) -> Result<Option<Offered>, String> {
    let offered: Option<Offered> = asked(extensions, editor, &Request::Offer).await?;
    Ok(offered.filter(|offered| terminals.finds(&offered.program)))
}

async fn editors(extensions: &Host, terminals: &Terminals) -> Vec<Editor> {
    let mut editors = Vec::new();
    for id in extensions.providers(KIND) {
        // One that does not answer offers nothing; its own state says why.
        if let Ok(Some(Offered { name, .. })) = offered(extensions, terminals, &id).await {
            editors.push(Editor { id, name });
        }
    }
    editors
}

async fn open(
    copies: &Copies,
    extensions: &Host,
    terminals: &Terminals,
    editor: &str,
    file: Edited,
    (cols, rows): (u16, u16),
) -> Result<Terminal, String> {
    let name = offered(extensions, terminals, editor)
        .await?
        .ok_or_else(|| format!("the program of {editor} is not found on this machine"))?
        .name;
    let (path, machine, copy, text) = match file {
        Edited::Here { path } => {
            if !Path::new(&path).is_absolute() {
                return Err(format!("{path} is not an absolute path"));
            }
            (path, None, None, String::new())
        }
        Edited::Elsewhere {
            machine,
            path,
            text,
        } => {
            if text.len() > MAX_TEXT {
                return Err(format!("{path} is too large to edit"));
            }
            let copy = copies
                .make(&path, &text)
                .map_err(|error| format!("{path} could not be copied here: {error}"))?;
            (path, Some(machine), Some(copy), text)
        }
    };
    let started = async {
        let opened = match &copy {
            Some((_, file)) => file.as_path(),
            None => Path::new(&path),
        };
        let cwd = opened.parent().unwrap_or(Path::new("/"));
        let run: Opened = asked(
            extensions,
            editor,
            &Request::Open {
                path: opened.display().to_string(),
            },
        )
        .await?;
        if run.command.is_empty() {
            return Err(format!("{editor} gave no command to run"));
        }
        let tags = editing_tags(&Editing {
            editor: name,
            machine: machine.clone(),
            path: path.clone(),
        });
        let cwd = cwd.display().to_string();
        let terminal = terminals
            .start_tagged(&cwd, run.command, cols, rows, tags)
            .await?;
        if let (Some((folder, _)), Some(machine)) = (&copy, machine) {
            let record = Record {
                terminal: terminal.id.clone(),
                machine,
                path: path.clone(),
                carried: adroit_files::version(text.as_bytes()),
            };
            if let Err(error) = Copies::record(folder, &record) {
                // Nothing would carry back what is saved in it.
                let _ = terminals.stop(&terminal.id).await;
                return Err(error.to_string());
            }
        }
        Ok(terminal)
    }
    .await;
    if let (Err(_), Some((folder, _))) = (&started, &copy) {
        let _ = std::fs::remove_dir_all(folder);
    }
    started
}

#[cfg(test)]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    fn kept(dir: &Path, name: &str) -> (Copies, PathBuf, PathBuf) {
        let copies = Copies::open(dir.join("edits")).unwrap();
        let (folder, file) = copies.make(&format!("/w/{name}"), "one").unwrap();
        let record = Record {
            terminal: "t1".into(),
            machine: "m1".into(),
            path: format!("/w/{name}"),
            carried: adroit_files::version(b"one"),
        };
        Copies::record(&folder, &record).unwrap();
        (copies, folder, file)
    }

    #[test]
    fn a_copy_keeps_the_file_s_name_in_a_folder_of_the_user_s_alone() {
        let dir = tempfile::tempdir().unwrap();
        let (copies, folder, file) = kept(dir.path(), RECORD);

        assert_eq!(file.file_name().unwrap(), RECORD);
        assert_eq!(std::fs::read_to_string(&file).unwrap(), "one");
        let mode = std::fs::metadata(&folder).unwrap().permissions().mode();
        assert_eq!(mode & 0o777, 0o700);
        assert!(copies.make("/", "").is_err());
        assert!(copies.make("/w/..", "").is_err());
    }

    #[test]
    fn what_is_saved_is_kept_until_it_is_carried_back_though_the_editor_ended() {
        let dir = tempfile::tempdir().unwrap();
        let (copies, folder, file) = kept(dir.path(), "a.rs");
        std::fs::write(&file, "two").unwrap();

        let listed = copies.read(copies.records(), |_| false);
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].saved, adroit_files::version(b"two"));
        assert_eq!(listed[0].carried, adroit_files::version(b"one"));
        assert!(!listed[0].running);

        let (_, mut record) = copies.of("t1").unwrap();
        record.carried = listed[0].saved.clone();
        Copies::record(&folder, &record).unwrap();
        assert_eq!(copies.read(copies.records(), |_| true).len(), 1);
        assert_eq!(copies.read(copies.records(), |_| false), []);
        assert!(!folder.exists());
    }

    #[test]
    fn a_copy_outlives_the_server_and_one_never_opened_does_not() {
        let dir = tempfile::tempdir().unwrap();
        let (copies, folder, _) = kept(dir.path(), "a.rs");
        let (never, _) = copies.make("/w/b.rs", "b").unwrap();

        let copies = Copies::open(dir.path().join("edits")).unwrap();

        assert!(folder.exists() && copies.of("t1").is_ok());
        assert!(!never.exists());
    }
}
