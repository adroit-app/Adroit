//! The `file` stream: the machine's folders and files as a client looks
//! through them, one request and its answer per stream. Opening a file is
//! the exception: its ticket lasts while the stream does, so the client
//! keeps the stream open while it shows the file and ends it to close it.

use serde::{Deserialize, Serialize};

/// What a client asks on a `file` stream. Paths are absolute on the machine.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum FileRequest {
    /// Locates scratch, creating it only for a session or terminal start.
    Scratch {
        #[serde(default)]
        create: bool,
    },
    /// What lies in the folder `path`, or in the user's home folder with no
    /// path.
    List {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        path: Option<String>,
        /// Lists the entries whose names start with a dot too.
        #[serde(default)]
        hidden: bool,
    },
    /// Opens the file `path` to be shown: its contents are then read on
    /// `blob` streams through the ticket the answer carries, never by path.
    Open { path: String },
    /// Opens the folder `path` for the files within it to be shown, as the
    /// images a Markdown document drawn from that folder names: each is read
    /// on `blob` streams through the ticket the answer carries and its path.
    /// With `temp`, the ticket reads the files within the machine's
    /// temporary folders too, where agents keep what they make to show.
    OpenFolder {
        path: String,
        #[serde(default)]
        temp: bool,
    },
    /// Creates a new relative name below a chosen existing folder.
    Create {
        folder: String,
        name: String,
        #[serde(default)]
        directory: bool,
    },
    /// Copies each of `paths` into `folder`, or moves it with `moving`, under
    /// its own name; a name taken there is skipped.
    Transfer {
        paths: Vec<String>,
        folder: String,
        #[serde(default)]
        moving: bool,
    },
    /// Sends each of `paths`, for another machine to receive: no reply comes,
    /// but [`CarriedMessage`]s until the stream ends. What is named `stage`, as
    /// the other machine told, is left out.
    Send {
        paths: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        stage: Option<String>,
    },
    /// Takes into `folder` what another machine sends under `names`. Answered
    /// with [`FileReply::Receiving`]; the client then passes on the messages
    /// sent and ends its side, and is answered with [`FileReply::Transferred`].
    Receive { folder: String, names: Vec<String> },
    /// Moves each of `paths` to the machine's trash.
    Trash { paths: Vec<String> },
    /// The repositories ghq keeps, to choose a session's folder among.
    Repositories,
    /// The roots and directories offered when choosing where to work.
    Places,
    /// A repository that can be cloned, when ghq is offered and does not keep it.
    CloneOffer { target: String },
    /// Choices a machine's extensions offer for the repository query.
    RepositoryChoices { query: String },
    /// Starts an interactive ghq clone in a terminal on this machine.
    Clone {
        target: String,
        cols: u16,
        rows: u16,
    },
    /// Checks whether the clone still runs and where ghq kept it.
    Cloned { target: String, after: String },
    /// The files of the repository holding the folder `path`, to find one
    /// by name: those git tracks or would track.
    Find { path: String },
    /// The text of the file `path`, whole, to be edited.
    ReadText { path: String },
    /// Writes `text` to the file `path`, only where it holds what `over`
    /// says.
    WriteText {
        path: String,
        text: String,
        over: Over,
    },
}

/// What a file may hold when its text is written over it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "snake_case")]
pub enum Over {
    /// Whatever it holds, as the user chose to.
    Any,
    /// There is no such file yet.
    Nothing,
    /// The version the text was made from.
    Version { version: String },
}

/// The largest text read or written, in bytes.
pub const MAX_TEXT: usize = 4 << 20;

/// One thing in a listed folder.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Entry {
    pub name: String,
    /// A folder, or a link to one.
    pub directory: bool,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct CloneOffer {
    /// The exact address ghq receives, preserving its transport.
    pub target: String,
    /// The repository's name under a ghq root.
    pub path: String,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepositoryChoices {
    /// A provider owns this nonempty query; ordinary local matches are left out.
    pub handled: bool,
    pub choices: Vec<RepositoryChoice>,
    pub truncated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub problem: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum RepositoryChoice {
    Query {
        title: String,
        query: String,
    },
    Clone {
        #[serde(flatten)]
        repository: CloneOffer,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        description: Option<String>,
    },
}

pub const MAX_REPOSITORY_CHOICES: usize = 200;

/// What the machine answers on a `file` stream.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum FileReply {
    Created {
        path: String,
        directory: bool,
    },
    Scratch {
        path: String,
    },
    /// Where each was put, those skipped as their name was taken, and those
    /// that could not be: the rest still went. What came from another machine
    /// and was not put is told by the name it was sent under.
    Transferred {
        paths: Vec<String>,
        skipped: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        failed: Vec<Failure>,
    },
    /// Ready for what another machine sends, but for the names `taken` in the
    /// folder, which are not to be sent. What comes is kept in the folder under
    /// `stage` until it is whole.
    Receiving {
        taken: Vec<String>,
        stage: String,
    },
    /// Those moved to the trash, and those that could not be.
    Trashed {
        paths: Vec<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        failed: Vec<Failure>,
    },
    /// The folder listed, folders first and then by name.
    Listed {
        /// The folder, absolute and with no `.` or `..` in it.
        path: String,
        /// The folder it lies in; none for the root.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        parent: Option<String>,
        entries: Vec<Entry>,
        /// More lay in the folder than were listed.
        truncated: bool,
    },
    /// The file opened: `ticket` reads its contents until the stream ends.
    Opened {
        ticket: String,
        /// Its name, with no folder.
        name: String,
        /// Its type, as its name says.
        mime_type: String,
        size: u64,
    },
    /// The folder opened: `ticket` reads the files within it until the
    /// stream ends.
    OpenedFolder {
        ticket: String,
        /// The folder, absolute and with no `.` or `..` in it.
        path: String,
    },
    /// The repositories ghq keeps, by path; none when ghq is not installed.
    Repositories {
        paths: Vec<String>,
    },
    Places {
        roots: Vec<String>,
        folders: Vec<String>,
        repositories: Vec<String>,
        clones: bool,
        truncated: bool,
    },
    CloneOffer {
        repository: Option<CloneOffer>,
    },
    RepositoryChoices {
        #[serde(flatten)]
        found: RepositoryChoices,
    },
    Cloning {
        terminal: crate::terminals::Terminal,
    },
    Cloned {
        running: bool,
        path: Option<String>,
    },
    /// The files found, relative to the repository's `root`, as many as are
    /// listed at once.
    Found {
        root: String,
        files: Vec<String>,
        /// More were there than were listed.
        truncated: bool,
    },
    /// The text of a file, and the version that names it: the same wherever
    /// the same text is.
    Text {
        text: String,
        version: String,
    },
    /// The file holds the text now, which is `version`.
    Written {
        version: String,
    },
    /// The file holds something else than the write said, and was left.
    Changed,
    Refused {
        reason: String,
    },
}

/// One of what was asked that could not be done, and why.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Failure {
    pub path: String,
    pub reason: String,
}

/// What one machine sends of the files another receives. Paths are relative,
/// parted by `/`, and begin with the name of one of the entries asked for; a
/// directory comes before what it holds.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "is", rename_all = "snake_case")]
pub enum Carried {
    /// A file, whose bytes follow until the next header.
    File {
        path: String,
        mode: u32,
    },
    Directory {
        path: String,
        mode: u32,
    },
    Link {
        path: String,
        target: String,
    },
    /// All there is of the entry `name` was sent.
    Whole {
        name: String,
    },
    /// The entry `name` could not be sent whole, and is to be left out.
    Failed {
        name: String,
        reason: String,
    },
}

/// One message of files carried: a byte that says which it is, then a header
/// as JSON or bytes of the file last headed.
#[derive(Debug, PartialEq, Eq)]
pub enum CarriedMessage<'a> {
    Header(Carried),
    Bytes(&'a [u8]),
}

impl<'a> CarriedMessage<'a> {
    const HEADER: u8 = 0;
    const BYTES: u8 = 1;

    pub fn header(carried: &Carried) -> Vec<u8> {
        let mut message = vec![Self::HEADER];
        serde_json::to_writer(&mut message, carried).expect("a header is plain JSON");
        message
    }

    /// A message to append bytes of a file to.
    pub fn bytes() -> Vec<u8> {
        vec![Self::BYTES]
    }

    pub fn parse(message: &'a [u8]) -> Result<Self, String> {
        match message.split_first() {
            Some((&Self::HEADER, header)) => serde_json::from_slice(header)
                .map(Self::Header)
                .map_err(|e| format!("a header does not read: {e}")),
            Some((&Self::BYTES, bytes)) => Ok(Self::Bytes(bytes)),
            _ => Err("a message is neither a header nor bytes".into()),
        }
    }
}

/// The most entries one listing carries.
pub const MAX_ENTRIES: usize = 2000;

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn scratch_can_be_located_without_creating_the_folder() {
        for create in [false, true] {
            let wire = json!({"op":"scratch", "create":create});
            let parsed: FileRequest = serde_json::from_value(wire.clone()).unwrap();
            assert_eq!(serde_json::to_value(parsed).unwrap(), wire);
        }
        let wire = json!({"op":"scratch", "path":"/data/adroit/scratch"});
        let parsed: FileReply = serde_json::from_value(wire.clone()).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), wire);
    }

    #[test]
    fn repository_search_can_offer_a_narrower_query_or_an_address_to_clone() {
        let request = json!({"op":"repository_choices", "query":"github:team/"});
        let parsed: FileRequest = serde_json::from_value(request.clone()).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), request);
        let reply = json!({"op":"repository_choices", "handled":true,
            "choices":[{"kind":"query", "title":"team", "query":"github:team/"},
                       {"kind":"clone", "target":"github.com/team/api", "path":"github.com/team/api", "description":"An API"}],
            "truncated":false});
        let parsed: FileReply = serde_json::from_value(reply.clone()).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), reply);
    }

    #[test]
    fn cloning_names_the_repository_and_the_terminal_to_wait_for() {
        for request in [
            json!({"op":"clone_offer", "target":"https://github.com/o/r"}),
            json!({"op":"clone", "target":"github.com/o/r", "cols":80, "rows":24}),
            json!({"op":"cloned", "target":"github.com/o/r", "after":"t1"}),
        ] {
            let parsed: FileRequest = serde_json::from_value(request.clone()).unwrap();
            assert_eq!(serde_json::to_value(parsed).unwrap(), request);
        }
        for reply in [
            json!({"op":"clone_offer", "repository":null}),
            json!({"op":"clone_offer", "repository":{"target":"https://github.com/o/r", "path":"github.com/o/r"}}),
            json!({"op":"cloned", "running":true, "path":null}),
            json!({"op":"cloned", "running":false, "path":"/ghq/github.com/o/r"}),
        ] {
            let parsed: FileReply = serde_json::from_value(reply.clone()).unwrap();
            assert_eq!(serde_json::to_value(parsed).unwrap(), reply);
        }
    }

    #[test]
    fn picker_sources_name_the_roots_and_the_folders_they_offer() {
        let request = json!({"op":"places"});
        let parsed: FileRequest = serde_json::from_value(request.clone()).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), request);
        let reply = json!({"op":"places", "roots":["/work"], "folders":["/work/api"],
            "repositories":["/ghq/github.com/o/r"], "clones":true, "truncated":false});
        let parsed: FileReply = serde_json::from_value(reply.clone()).unwrap();
        assert_eq!(serde_json::to_value(parsed).unwrap(), reply);
    }

    #[test]
    fn the_files_of_a_folder_s_repository_are_found_relative_to_its_root() {
        let request: FileRequest =
            serde_json::from_value(json!({"op": "find", "path": "/src/api/docs"})).unwrap();
        let reply = FileReply::Found {
            root: "/src/api".into(),
            files: vec!["docs/a.md".into()],
            truncated: false,
        };

        assert_eq!(
            request,
            FileRequest::Find {
                path: "/src/api/docs".into()
            }
        );
        assert_eq!(
            serde_json::to_value(&reply).unwrap(),
            json!({"op": "found", "root": "/src/api", "files": ["docs/a.md"], "truncated": false})
        );
    }

    #[test]
    fn a_text_is_written_over_a_version_nothing_or_anything() {
        for over in [
            json!({"is": "any"}),
            json!({"is": "nothing"}),
            json!({"is": "version", "version": "v1"}),
        ] {
            let wire = json!({"op": "write_text", "path": "/w/a.rs", "text": "a", "over": over});
            let request: FileRequest = serde_json::from_value(wire.clone()).unwrap();
            assert_eq!(serde_json::to_value(request).unwrap(), wire);
        }
        assert_eq!(
            serde_json::to_value(FileReply::Changed).unwrap(),
            json!({"op": "changed"})
        );
    }

    #[test]
    fn copies_moves_and_trashing_name_what_they_take_and_where_it_went() {
        let copy: FileRequest = serde_json::from_value(
            json!({"op": "transfer", "paths": ["/w/a.md"], "folder": "/w/docs"}),
        )
        .unwrap();
        let trash: FileRequest =
            serde_json::from_value(json!({"op": "trash", "paths": ["/w/a.md"]})).unwrap();

        assert_eq!(
            copy,
            FileRequest::Transfer {
                paths: vec!["/w/a.md".into()],
                folder: "/w/docs".into(),
                moving: false,
            }
        );
        assert_eq!(
            trash,
            FileRequest::Trash {
                paths: vec!["/w/a.md".into()]
            }
        );
        assert_eq!(
            serde_json::to_value(FileReply::Transferred {
                paths: vec!["/w/docs/a.md".into()],
                skipped: vec!["/w/b.md".into()],
                failed: vec![Failure {
                    path: "/w/pipe".into(),
                    reason: "not a file".into(),
                }],
            })
            .unwrap(),
            json!({"op": "transferred", "paths": ["/w/docs/a.md"], "skipped": ["/w/b.md"],
                "failed": [{"path": "/w/pipe", "reason": "not a file"}]})
        );
        assert_eq!(
            serde_json::to_value(FileReply::Trashed {
                paths: vec!["/w/a.md".into()],
                failed: Vec::new(),
            })
            .unwrap(),
            json!({"op": "trashed", "paths": ["/w/a.md"]})
        );
    }

    #[test]
    fn files_carried_between_machines_are_asked_for_and_come_as_headers_and_bytes() {
        for wire in [
            json!({"op": "send", "paths": ["/w/a.md"]}),
            json!({"op": "send", "paths": ["/w/a.md"], "stage": ".s"}),
            json!({"op": "receive", "folder": "/w", "names": ["a.md"]}),
        ] {
            let request: FileRequest = serde_json::from_value(wire.clone()).unwrap();
            assert_eq!(serde_json::to_value(request).unwrap(), wire);
        }
        assert_eq!(
            serde_json::to_value(FileReply::Receiving {
                taken: vec!["a.md".into()],
                stage: ".s".into(),
            })
            .unwrap(),
            json!({"op": "receiving", "taken": ["a.md"], "stage": ".s"})
        );
        let header = Carried::File {
            path: "d/a.md".into(),
            mode: 0o644,
        };
        let message = CarriedMessage::header(&header);
        assert_eq!(message[0], 0);
        assert_eq!(
            serde_json::from_slice::<serde_json::Value>(&message[1..]).unwrap(),
            json!({"is": "file", "path": "d/a.md", "mode": 420})
        );
        assert_eq!(
            CarriedMessage::parse(&message),
            Ok(CarriedMessage::Header(header))
        );
        assert_eq!(
            CarriedMessage::parse(&[1, 7, 8]),
            Ok(CarriedMessage::Bytes(&[7, 8]))
        );
        assert!(CarriedMessage::parse(&[]).is_err());
        assert!(CarriedMessage::parse(&[2]).is_err());
    }

    #[test]
    fn the_repositories_ghq_keeps_are_asked_for_and_answered_by_path() {
        let request: FileRequest = serde_json::from_value(json!({"op": "repositories"})).unwrap();
        let reply = FileReply::Repositories {
            paths: vec!["/src/github.com/o/api".into()],
        };

        assert_eq!(request, FileRequest::Repositories);
        assert_eq!(
            serde_json::to_value(&reply).unwrap(),
            json!({"op": "repositories", "paths": ["/src/github.com/o/api"]})
        );
    }

    #[test]
    fn a_listing_with_no_path_asks_for_the_home_folder() {
        let request: FileRequest = serde_json::from_value(json!({"op": "list"})).unwrap();

        assert_eq!(
            request,
            FileRequest::List {
                path: None,
                hidden: false
            }
        );
    }

    #[test]
    fn a_listing_names_its_folder_its_parent_and_its_entries() {
        let reply = FileReply::Listed {
            path: "/src/api".into(),
            parent: Some("/src".into()),
            entries: vec![Entry {
                name: "docs".into(),
                directory: true,
            }],
            truncated: false,
        };

        assert_eq!(
            serde_json::to_value(&reply).unwrap(),
            json!({
                "op": "listed",
                "path": "/src/api",
                "parent": "/src",
                "entries": [{"name": "docs", "directory": true}],
                "truncated": false
            })
        );
    }

    #[test]
    fn opening_names_the_file_and_is_answered_with_a_ticket() {
        assert_eq!(
            serde_json::from_value::<FileRequest>(json!({"op": "open", "path": "/src/a.png"}))
                .unwrap(),
            FileRequest::Open {
                path: "/src/a.png".into()
            }
        );
        assert_eq!(
            serde_json::to_value(FileReply::Opened {
                ticket: "t1".into(),
                name: "a.png".into(),
                mime_type: "image/png".into(),
                size: 42,
            })
            .unwrap(),
            json!({"op": "opened", "ticket": "t1", "name": "a.png", "mime_type": "image/png", "size": 42})
        );
    }

    #[test]
    fn opening_a_folder_is_answered_with_a_ticket_and_the_folder_as_it_lies() {
        assert_eq!(
            serde_json::from_value::<FileRequest>(
                json!({"op": "open_folder", "path": "/src/./docs"})
            )
            .unwrap(),
            FileRequest::OpenFolder {
                path: "/src/./docs".into(),
                temp: false,
            }
        );
        assert_eq!(
            serde_json::to_value(FileReply::OpenedFolder {
                ticket: "t1".into(),
                path: "/src/docs".into(),
            })
            .unwrap(),
            json!({"op": "opened_folder", "ticket": "t1", "path": "/src/docs"})
        );
    }

    #[test]
    fn a_folder_may_be_opened_with_the_temporary_folders() {
        assert_eq!(
            serde_json::from_value::<FileRequest>(
                json!({"op": "open_folder", "path": "/src", "temp": true})
            )
            .unwrap(),
            FileRequest::OpenFolder {
                path: "/src".into(),
                temp: true,
            }
        );
    }
}
