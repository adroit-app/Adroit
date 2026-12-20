use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::time::Duration;

use felis_client_core::{AttachIntent, Connection, Offer, connect};
use felis_protocol::messages::{RequestedDims, ResolvedId, SessionInfo, SpawnArgs, StopMode};
use tokio::net::UnixStream;

use crate::attach::Attached;
use crate::cwd::folder;
use crate::error::{Error, Result};
use crate::id::name_of;
mod operations;
pub use operations::{Capture, WaitEnd};

/// How long the host has to answer one request.
const ASK: Duration = Duration::from_secs(10);

/// The terminal host listening at a socket.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Host {
    socket: PathBuf,
}

/// A terminal as the host lists it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Terminal {
    pub id: u128,
    /// Opaque labels assigned atomically when the terminal was created.
    pub tags: Vec<String>,
    /// The folder its program works in: where it last said it is on this
    /// machine, or else where it started.
    pub cwd: Option<String>,
    /// Where the program started, independently of later OSC 7 reports.
    pub started_in: Option<String>,
    /// The title its program set.
    pub title: Option<String>,
    /// The name of the program in its foreground, when the system tells it.
    pub foreground: Option<String>,
    /// Its program has ended; the host lets the terminal go shortly.
    pub exited: bool,
    pub cols: u16,
    pub rows: u16,
}

/// What to start a terminal with.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Start {
    /// The program and its arguments; the user's shell when empty.
    pub command: Vec<String>,
    /// Environment overrides, applied in order after the caller's environment.
    pub env: Vec<(String, String)>,
    /// Opaque labels felis assigns atomically at creation.
    pub tags: Vec<String>,
    pub cwd: PathBuf,
    pub cols: u16,
    pub rows: u16,
}

impl Host {
    pub fn new(socket: impl Into<PathBuf>) -> Self {
        Self {
            socket: socket.into(),
        }
    }

    pub fn socket(&self) -> &Path {
        &self.socket
    }

    /// Whether a host listens and answers at the socket.
    pub async fn answers(&self) -> bool {
        tokio::time::timeout(Duration::from_secs(1), self.ops())
            .await
            .is_ok_and(|ops| ops.is_ok())
    }

    /// Whether a host is at the socket at all, though it may not answer.
    pub async fn listens(&self) -> bool {
        match tokio::time::timeout(Duration::from_secs(1), UnixStream::connect(&self.socket)).await
        {
            Ok(Err(e)) => !matches!(e.kind(), ErrorKind::NotFound | ErrorKind::ConnectionRefused),
            Ok(Ok(_)) | Err(_) => true,
        }
    }

    /// Every terminal the host holds, in the order they started.
    pub async fn terminals(&self) -> Result<Vec<Terminal>> {
        let mut listed = asked(async { Ok(self.ops().await?.list_sessions().await?) }).await?;
        listed.sort_by_key(|s| s.sequence);
        Ok(listed.into_iter().map(terminal).collect())
    }

    /// Starts a terminal; it runs until its program ends or it is ended.
    pub async fn start(&self, start: Start) -> Result<Terminal> {
        let info =
            asked(async { Ok(self.ops().await?.spawn_session(spawn_args(start)).await?) }).await?;
        Ok(terminal(info))
    }

    /// Ends a terminal, hanging up its program; whether the host held one by
    /// that id to end.
    pub async fn end(&self, id: u128) -> Result<bool> {
        asked(async {
            // The whole id, so it names one terminal or none.
            let resolved = self.ops().await?.destroy_session(name_of(id)).await?;
            Ok(resolved == ResolvedId::Ok { id })
        })
        .await
    }

    /// Attaches to a terminal, to be sent its screen and to send it keys.
    pub async fn attach(&self, id: u128) -> Result<Attached> {
        asked(async {
            // Pushed as it changes rather than paced by the window: the link
            // stream it is carried on paces it already.
            let mut connection = connect(self.socket.as_path(), Offer::window(false)).await?;
            let info = connection.attach(id, AttachIntent::Deliberate).await?;
            Ok(Attached::new(info, connection))
        })
        .await
    }

    /// Stops the host, ending every terminal it holds.
    pub async fn stop(&self) -> Result<()> {
        asked(async {
            self.ops().await?.daemon_stop(StopMode::Force).await?;
            Ok(())
        })
        .await
    }

    async fn ops(&self) -> Result<Connection> {
        Ok(connect(self.socket.as_path(), Offer::ops()).await?)
    }
}

async fn asked<T>(asking: impl Future<Output = Result<T>>) -> Result<T> {
    tokio::time::timeout(ASK, asking)
        .await
        .map_err(|_| Error::Unanswered)?
}

fn terminal(info: SessionInfo) -> Terminal {
    Terminal {
        id: info.id,
        tags: info.tags,
        cwd: info
            .cwd
            .as_deref()
            .and_then(folder)
            .or_else(|| info.spawn_cwd.clone()),
        started_in: info.spawn_cwd,
        title: info.title,
        foreground: info.foreground,
        exited: info.exited,
        cols: info.dims.cols,
        rows: info.dims.rows,
    }
}

/// What starts a terminal, as the host takes it.
fn spawn_args(start: Start) -> SpawnArgs {
    let mut command = start.command.into_iter();
    SpawnArgs {
        // Empty asks the host for the user's shell.
        command: command.next().unwrap_or_default(),
        args: command.collect(),
        cwd: start.cwd.to_string_lossy().into_owned(),
        env: start.env,
        dims: Some(RequestedDims {
            rows: u32::from(start.rows.max(1)),
            cols: u32::from(start.cols.max(1)),
            pixel_w: 0,
            pixel_h: 0,
        }),
        // The terminal gets the environment of whoever asks for it, not the
        // host's: the host outlives the server, and was started by an
        // earlier one.
        env_base: felis_client_core::env_base::capture(),
        tags: start.tags,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_command_is_its_program_then_its_arguments() {
        let args = spawn_args(Start {
            command: vec!["vim".into(), "-u".into(), "NONE".into()],
            env: Vec::new(),
            tags: Vec::new(),
            cwd: "/work".into(),
            cols: 120,
            rows: 40,
        });

        assert_eq!(
            (args.command.as_str(), args.args, args.cwd.as_str()),
            ("vim", vec!["-u".to_string(), "NONE".to_string()], "/work")
        );
        let dims = args.dims.unwrap();
        assert_eq!((dims.cols, dims.rows), (120, 40));
    }

    #[test]
    fn no_command_asks_for_the_user_s_shell() {
        let args = spawn_args(Start {
            cwd: "/work".into(),
            cols: 80,
            rows: 24,
            ..Start::default()
        });

        assert_eq!((args.command.as_str(), args.args.len()), ("", 0));
    }

    #[test]
    fn account_overrides_are_passed_in_order_without_shell_interpolation() {
        let env = vec![
            ("CODEX_HOME".into(), "/old account".into()),
            ("CODEX_HOME".into(), "/work/$(literal) account".into()),
        ];
        let args = spawn_args(Start {
            command: vec!["codex".into(), "resume".into(), "a session".into()],
            env: env.clone(),
            ..Start::default()
        });
        assert_eq!(args.env, env);
        assert_eq!(args.command, "codex");
        assert_eq!(args.args, ["resume", "a session"]);
        assert!(args.env_base.is_some());
    }

    #[test]
    fn a_size_of_nothing_is_taken_as_one_cell() {
        let args = spawn_args(Start::default());

        let dims = args.dims.unwrap();
        assert_eq!((dims.cols, dims.rows), (1, 1));
    }
}
