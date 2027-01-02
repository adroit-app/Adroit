//! What extensions add, as a window is shown it on the work stream.

use std::path::Path;
use std::time::Duration;

use adroit_extension::Manifest;
use adroit_extension_host::Extension;
use adroit_link::{Connection, Identity, byte_stream, connect, local};
use adroit_protocol::editing::{EditingReply, EditingRequest};
use adroit_protocol::extension::{ClientKind, CommandReply, CommandRequest, Contribution, Subject};
use adroit_protocol::extension::{
    MachineChange, MachineSettings, PickerSettings, SettingKind, SettingShown, SettingsReply,
    SettingsRequest, ThemeFile,
};
use adroit_protocol::work::{Sight, WorkChange, WorkMessage};
use adroit_server::environments::Opening;
use adroit_server::extensions::{KeepExtensions, Known};
use adroit_server::serve::{Config, serve};
use adroit_server::settings::KeepSettings;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};
use tokio::net::UnixStream;

/// The extension host's stand-in extension, its meter `load` narrowed to
/// desktops.
fn fake(log: &Path) -> Extension {
    let script = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../extension-host/tests/fake-extension.pl")
        .display()
        .to_string();
    let command = ["perl".to_string(), script, format!("log={}", log.display())];
    let manifest = format!(
        r#"
id = "me.fake"
version = "1.0.0"
runs = "machine"

[engines]
adroit = "^0.1"

[entry]
command = {command:?}

[[contributes.status]]
id = "load"
title = "Load"
subjects = ["machine"]
clients = ["desktop"]

[[contributes.commands]]
id = "refresh"
title = "Read again"
subjects = ["machine"]

[[contributes.details]]
id = "folders"
title = "Largest folders"
subjects = ["worktree"]

[[contributes.details]]
id = "disks"
title = "Disks"
subjects = ["machine"]

[[contributes.settings]]
key = "unit"
title = "Unit"
type = "choice"
of = ["GB", "GiB"]
default = "GB"
"#
    );
    let manifest = Manifest::parse(&manifest, false).unwrap();
    let settings = manifest.settings(&Default::default()).unwrap();
    Extension { manifest, settings }
}

/// Keeps what a window sets in memory, as the settings file would.
#[derive(Default)]
struct Kept(
    Mutex<Vec<(String, String, Value)>>,
    Mutex<Vec<MachineChange>>,
);

impl KeepSettings for Kept {
    fn keep(&self, extension: &str, key: &str, value: &Value) -> Result<(), String> {
        let kept = (extension.into(), key.into(), value.clone());
        self.0.lock().unwrap().push(kept);
        Ok(())
    }

    fn machine(&self) -> Result<MachineSettings, String> {
        Ok(MachineSettings {
            keep_awake: true,
            scratch_dir: String::new(),
            picker: PickerSettings {
                ghq: true,
                roots: Vec::new(),
            },
            shell: Default::default(),
            neovim: Default::default(),
            serve_page: false,
            sites_address: String::new(),
            announce: false,
            delegation: Default::default(),
        })
    }

    fn keep_machine(&self, change: &MachineChange) -> Result<(), String> {
        if *change == MachineChange::ScratchDir("relative".into()) {
            return Err("scratch_dir: relative is not an absolute path".into());
        }
        self.1.lock().unwrap().push(change.clone());
        Ok(())
    }

    fn themes(&self) -> Result<(String, Vec<ThemeFile>), String> {
        Ok((
            "~/.config/adroit/themes".into(),
            vec![ThemeFile {
                name: "Mine".into(),
                text: "background = #101010\n".into(),
            }],
        ))
    }
}

async fn start(dir: &Path) -> Connection {
    start_keeping(dir, None).await
}

async fn start_keeping(dir: &Path, keep_settings: Option<Arc<dyn KeepSettings>>) -> Connection {
    start_with(dir, keep_settings, None).await
}

async fn start_with(
    dir: &Path,
    keep_settings: Option<Arc<dyn KeepSettings>>,
    keep_extensions: Option<Arc<dyn KeepExtensions>>,
) -> Connection {
    let state = dir.join("state");
    tokio::spawn(serve(Config {
        default: Opening {
            default_profile: None,
            variables: None,
            profile_source: None,
            profile_settings: None,
            host: vec![],
            agents: Default::default(),
            max_entry: 1 << 20,
            sessions_kept: Duration::from_secs(60),
            extensions: vec![fake(&dir.join("log"))],
            keep_extensions,
            keep_settings,
            places: None,
            requests: None,
            scratch: Some(state.join("scratch")),
        },
        environments: None,
        state: state.clone(),
        terminal_host: vec![],
        link: Default::default(),
        tcp: None,
        announce: None,
        web: None,
        sites: None,
        tailscale: Vec::new(),
        page: None,
        service: false,
        installed: None,
    }));
    let socket = state.join(local::SOCKET_FILE);
    for _ in 0..250 {
        if socket.exists() {
            break;
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    let server = local::server_in(&state).unwrap();
    let (read, write) = byte_stream(UnixStream::connect(&socket).await.unwrap());
    connect(read, write, &Identity::generate(), server)
        .await
        .unwrap()
}

async fn look(stream: &mut adroit_link::Stream, sight: &Sight) {
    stream
        .send(serde_json::to_vec(sight).unwrap())
        .await
        .unwrap();
}

async fn recv(stream: &mut adroit_link::Stream) -> Vec<WorkChange> {
    let message = tokio::time::timeout(Duration::from_secs(10), stream.recv())
        .await
        .expect("the work stream said nothing")
        .unwrap()
        .expect("the work stream ended");
    let WorkMessage::Patch { changes } = serde_json::from_slice(&message).unwrap();
    changes
}

fn added(contributions: Vec<Contribution>) -> WorkChange {
    WorkChange::Added {
        extension: "me.fake".into(),
        subject: Subject::Machine,
        contributions,
    }
}

#[tokio::test]
async fn a_window_is_shown_what_extensions_add_to_what_it_looks_at_until_it_looks_away() {
    let dir = tempfile::tempdir().unwrap();
    let connection = start(dir.path()).await;
    let mut stream = connection.open("work").unwrap();
    let desktop = Sight {
        subjects: [Subject::Machine].into(),
        client: Some(ClientKind::new("desktop")),
        ..Sight::default()
    };

    look(&mut stream, &desktop).await;

    let load = vec![Contribution::Status {
        id: "load".into(),
        title: Some("Load".into()),
        text: "busy".into(),
        level: None,
        tone: None,
        note: None,
        icon: None,
    }];
    assert_eq!(recv(&mut stream).await, vec![added(load)]);

    look(&mut stream, &Sight::default()).await;

    assert_eq!(recv(&mut stream).await, vec![added(vec![])]);
}

#[tokio::test]
async fn a_window_is_not_shown_what_is_not_for_its_kind() {
    let dir = tempfile::tempdir().unwrap();
    let connection = start(dir.path()).await;
    let mut web = connection.open("work").unwrap();
    let mut desktop = connection.open("work").unwrap();
    let looking = |kind: &str| Sight {
        subjects: [Subject::Machine].into(),
        client: Some(ClientKind::new(kind)),
        ..Sight::default()
    };

    look(&mut web, &looking("web")).await;
    look(&mut desktop, &looking("desktop")).await;

    assert_eq!(recv(&mut desktop).await.len(), 1);
    let nothing = tokio::time::timeout(Duration::from_millis(500), web.recv()).await;
    assert!(nothing.is_err(), "the web window was told {nothing:?}");
}

async fn command(connection: &Connection, id: &str) -> CommandReply {
    let mut stream = connection.open("command").unwrap();
    let asked = CommandRequest {
        extension: "me.fake".into(),
        id: id.into(),
        subject: Subject::Machine,
        argument: serde_json::Value::Null,
    };
    stream
        .send(serde_json::to_vec(&asked).unwrap())
        .await
        .unwrap();
    let reply = tokio::time::timeout(Duration::from_secs(10), stream.recv())
        .await
        .expect("the command stream said nothing")
        .unwrap()
        .expect("the command stream ended");
    serde_json::from_slice(&reply).unwrap()
}

#[tokio::test]
async fn a_window_runs_a_command_an_extension_declares_and_is_told_how_it_went() {
    let dir = tempfile::tempdir().unwrap();
    let connection = start(dir.path()).await;

    let ran = command(&connection, "refresh").await;
    let unknown = command(&connection, "delete").await;

    assert_eq!(
        ran,
        CommandReply::Done {
            message: Some("ran refresh".into()),
            view: None,
            start: None,
        }
    );
    assert!(matches!(unknown, CommandReply::Refused { .. }));
}

async fn settings(connection: &Connection, asked: &SettingsRequest) -> SettingsReply {
    ask(connection, "settings", asked).await
}

async fn ask<T: serde::de::DeserializeOwned>(
    connection: &Connection,
    stream: &str,
    asked: &impl serde::Serialize,
) -> T {
    let mut stream = connection.open(stream).unwrap();
    stream
        .send(serde_json::to_vec(asked).unwrap())
        .await
        .unwrap();
    let reply = tokio::time::timeout(Duration::from_secs(10), stream.recv())
        .await
        .expect("the stream said nothing")
        .unwrap()
        .expect("the stream ended");
    serde_json::from_slice(&reply).unwrap()
}

fn unit(value: Value) -> SettingShown {
    SettingShown {
        key: "unit".into(),
        title: "Unit".into(),
        kind: SettingKind::Choice {
            of: vec!["GB".into(), "GiB".into()],
        },
        value,
    }
}

#[tokio::test]
async fn a_window_sees_an_extension_s_sections_and_settings_and_changes_one_which_is_kept() {
    let dir = tempfile::tempdir().unwrap();
    let kept = Arc::new(Kept::default());
    let connection = start_keeping(dir.path(), Some(kept.clone())).await;
    let set = |value: Value| SettingsRequest::Set {
        extension: "me.fake".into(),
        key: "unit".into(),
        value,
    };

    let before = settings(&connection, &SettingsRequest::List).await;
    let wrong = settings(&connection, &set(json!("TB"))).await;
    let changed = settings(&connection, &set(json!("GiB"))).await;
    let after = settings(&connection, &SettingsRequest::List).await;

    let listed = |value| SettingsReply::Listed {
        extensions: vec![adroit_protocol::extension::Configured {
            id: "me.fake".into(),
            version: Some("1.0.0".into()),
            enabled: true,
            builtin: true,
            settings: vec![unit(value)],
            sections: vec![adroit_protocol::extension::DeclaredSection {
                id: "folders".into(),
                title: "Largest folders".into(),
            }],
            ..Default::default()
        }],
    };
    assert_eq!(before, listed(json!("GB")));
    assert!(matches!(wrong, SettingsReply::Refused { .. }));
    assert_eq!(changed, SettingsReply::Set);
    assert_eq!(after, listed(json!("GiB")));
    assert_eq!(
        *kept.0.lock().unwrap(),
        [("me.fake".to_string(), "unit".to_string(), json!("GiB"))]
    );
}

#[tokio::test]
async fn a_setting_is_not_changed_where_nothing_keeps_it() {
    let dir = tempfile::tempdir().unwrap();
    let connection = start(dir.path()).await;

    let refused = settings(
        &connection,
        &SettingsRequest::Set {
            extension: "me.fake".into(),
            key: "unit".into(),
            value: json!("GiB"),
        },
    )
    .await;

    assert!(matches!(refused, SettingsReply::Refused { .. }));
}

#[tokio::test]
async fn a_window_reads_the_machine_s_own_settings_and_keeps_a_change_to_one() {
    let dir = tempfile::tempdir().unwrap();
    let kept = Arc::new(Kept::default());
    let connection = start_keeping(dir.path(), Some(kept.clone())).await;
    let change = |change| SettingsRequest::SetMachine { change };

    let read = settings(&connection, &SettingsRequest::Machine).await;
    let changed = settings(&connection, &change(MachineChange::PickerGhq(false))).await;
    let wrong = settings(
        &connection,
        &change(MachineChange::ScratchDir("relative".into())),
    )
    .await;

    assert!(matches!(
        read,
        SettingsReply::Machine { settings } if settings.keep_awake && settings.picker.ghq
    ));
    assert_eq!(changed, SettingsReply::Set);
    assert!(matches!(wrong, SettingsReply::Refused { reason } if reason.contains("absolute")));
    assert_eq!(*kept.1.lock().unwrap(), [MachineChange::PickerGhq(false)]);
}

#[tokio::test]
async fn the_machine_s_own_settings_are_neither_read_nor_changed_where_nothing_keeps_them() {
    let dir = tempfile::tempdir().unwrap();
    let connection = start(dir.path()).await;

    let read = settings(&connection, &SettingsRequest::Machine).await;
    let changed = settings(
        &connection,
        &SettingsRequest::SetMachine {
            change: MachineChange::KeepAwake(false),
        },
    )
    .await;

    assert!(matches!(read, SettingsReply::Refused { .. }));
    assert!(matches!(changed, SettingsReply::Refused { .. }));
}

#[tokio::test]
async fn a_window_reads_the_themes_in_the_machine_s_themes_folder() {
    let dir = tempfile::tempdir().unwrap();
    let connection = start_keeping(dir.path(), Some(Arc::new(Kept::default()))).await;

    let read = settings(&connection, &SettingsRequest::Themes).await;

    assert!(matches!(
        read,
        SettingsReply::Themes { folder, themes }
            if folder == "~/.config/adroit/themes" && themes[0].name == "Mine"
    ));
}

#[tokio::test]
async fn no_themes_are_read_where_nothing_keeps_the_settings() {
    let dir = tempfile::tempdir().unwrap();
    let connection = start(dir.path()).await;

    let read = settings(&connection, &SettingsRequest::Themes).await;

    assert!(matches!(read, SettingsReply::Refused { .. }));
}

/// A store of one extension that cannot be read the first time, and whose
/// files cannot be deleted.
struct Stubborn {
    known: Mutex<Vec<Known>>,
    read: Mutex<bool>,
}

impl KeepExtensions for Stubborn {
    fn known(&self) -> Result<Vec<Known>, String> {
        if !std::mem::replace(&mut *self.read.lock().unwrap(), true) {
            return Err("the settings do not read".into());
        }
        Ok(self.known.lock().unwrap().clone())
    }

    fn turn(&self, _: &str, _: bool) -> Result<(), String> {
        unreachable!("nothing is turned on or off")
    }

    fn inspect(&self, _: &str) -> Result<Known, String> {
        unreachable!("nothing is inspected")
    }

    fn install(&self, _: &str) -> Result<Known, String> {
        unreachable!("nothing is installed")
    }

    fn uninstall(&self, _: &str) -> Result<(), String> {
        self.known.lock().unwrap().clear();
        Err("its files could not be deleted".into())
    }
}

fn stubborn(extension: Extension, read: bool) -> Arc<Stubborn> {
    Arc::new(Stubborn {
        known: Mutex::new(vec![Known {
            id: extension.manifest.id.clone(),
            extension: Some(extension),
            enabled: true,
            from: Some("/load".into()),
            problem: None,
        }]),
        read: Mutex::new(read),
    })
}

#[tokio::test]
async fn one_uninstalled_ends_though_its_files_could_not_be_deleted() {
    let dir = tempfile::tempdir().unwrap();
    let store = stubborn(fake(&dir.path().join("log")), true);
    let connection = start_with(dir.path(), None, Some(store)).await;
    let mut work = connection.open("work").unwrap();
    let desktop = Sight {
        subjects: [Subject::Machine].into(),
        client: Some(ClientKind::new("desktop")),
        ..Sight::default()
    };
    look(&mut work, &desktop).await;
    assert_ne!(recv(&mut work).await, vec![added(vec![])]);

    let uninstall = SettingsRequest::Uninstall {
        extension: "me.fake".into(),
    };
    let said = settings(&connection, &uninstall).await;

    assert!(matches!(said, SettingsReply::Refused { reason } if reason.contains("deleted")));
    assert_eq!(recv(&mut work).await, vec![added(vec![])]);
}

#[tokio::test]
async fn the_app_s_extensions_run_once_settings_that_did_not_read_do() {
    let dir = tempfile::tempdir().unwrap();
    let store = stubborn(fake(&dir.path().join("log")), false);
    let connection = start_with(dir.path(), None, Some(store)).await;

    let unread: EditingReply = ask(&connection, "editing", &EditingRequest::Editors).await;
    let read: EditingReply = ask(&connection, "editing", &EditingRequest::Editors).await;

    assert!(matches!(unread, EditingReply::Refused { reason } if reason.contains("do not read")));
    assert_eq!(read, EditingReply::Editors { editors: vec![] });
}
