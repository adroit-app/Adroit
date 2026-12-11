//! An extension's side of the protocol: what its host tells it, as events,
//! and what it adds, as updates.

use std::collections::HashMap;
use std::io;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, Ordering};

use adroit_protocol::extension::{Contribution, Subject};
use serde_json::{Map, Value};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, AsyncWriteExt, BufReader};
use tokio::sync::{Mutex, mpsc, oneshot};

use crate::editor::Frame;
use crate::rpc::{
    Commanded, ExtensionNotification, ExtensionRequest, HostNotification, HostRequest, Incoming,
    Initialized, PROTOCOL, RpcError, notification_line, read_line, request_line, response_line,
};
use crate::vcs::Repository;

/// What the host tells an extension once it has started.
#[derive(Clone, Debug, PartialEq)]
pub enum Event {
    Watch(Subject),
    Unwatch(Subject),
    /// The command `id` the extension declares, about `subject`, with what
    /// the item that offers it gave, to be answered with [`Link::answer`].
    Command {
        request: Value,
        id: String,
        subject: Subject,
        argument: Value,
    },
    /// The host asks what it provides as `provider`, `asked` in that kind of
    /// provider's terms, to be answered with [`Link::provided`].
    Provide {
        request: Value,
        provider: String,
        asked: Value,
    },
    /// The host asks it to let go of what it holds, and to say so with
    /// [`Link::let_go`]; [`Event::End`] follows.
    Shutdown {
        request: Value,
    },
    /// The host is done with it: it ends now.
    End,
}

/// An extension's link to its host.
pub struct Link<W> {
    events: mpsc::UnboundedReceiver<Event>,
    out: Arc<Mutex<W>>,
    asking: Arc<Asking>,
}

/// What an extension has asked its host and waits on.
struct Asking {
    next: AtomicU64,
    /// What is waited on, by id; `None` once the host can answer nothing.
    waiting: std::sync::Mutex<Option<HashMap<u64, Waiter>>>,
}

type Waiter = oneshot::Sender<Result<Value, RpcError>>;

impl Default for Asking {
    fn default() -> Self {
        Self {
            next: AtomicU64::new(0),
            waiting: std::sync::Mutex::new(Some(HashMap::new())),
        }
    }
}

impl Asking {
    /// Waits on the answer to `id`; `None` when the host can answer nothing.
    fn wait(&self, id: u64) -> Option<oneshot::Receiver<Result<Value, RpcError>>> {
        let (answer, answered) = oneshot::channel();
        let mut waiting = self.waiting.lock().expect("waiting");
        let waiting = waiting.as_mut()?;
        // An asker that stopped waiting leaves its entry, its answer unwanted.
        waiting.retain(|_, waiter| !waiter.is_closed());
        waiting.insert(id, answer);
        Some(answered)
    }

    fn give_up(&self, id: u64) {
        if let Some(waiting) = self.waiting.lock().expect("waiting").as_mut() {
            waiting.remove(&id);
        }
    }

    fn answered(&self, id: &Value, outcome: Result<Value, RpcError>) {
        let waiting = id.as_u64().and_then(|id| {
            self.waiting
                .lock()
                .expect("waiting")
                .as_mut()
                .and_then(|waiting| waiting.remove(&id))
        });
        if let Some(waiting) = waiting {
            let _ = waiting.send(outcome);
        }
    }

    /// Gives up everything waited on, and all that would be: the host will
    /// answer none.
    fn forget(&self) {
        self.waiting.lock().expect("waiting").take();
    }
}

impl Link<tokio::io::Stdout> {
    /// The link over standard input and output, where a host runs an
    /// extension.
    pub async fn stdio() -> io::Result<(Self, Map<String, Value>)> {
        Self::start(tokio::io::stdin(), tokio::io::stdout()).await
    }
}

impl<W: AsyncWrite + Unpin + Send + 'static> Link<W> {
    /// Answers the host's `initialize` read from `input`, and gives the
    /// settings it hands over.
    pub async fn start<R: AsyncRead + Unpin + Send + 'static>(
        input: R,
        output: W,
    ) -> io::Result<(Self, Map<String, Value>)> {
        let mut lines = BufReader::new(input).lines();
        let out = Arc::new(Mutex::new(output));
        let settings = loop {
            let Some(line) = lines.next_line().await? else {
                return Err(io::ErrorKind::UnexpectedEof.into());
            };
            match read_line::<HostRequest, HostNotification>(line.as_bytes()) {
                Some(Incoming::Request {
                    id,
                    request: HostRequest::Initialize { settings, .. },
                }) => {
                    let answer = serde_json::to_value(Initialized {
                        protocol: PROTOCOL.into(),
                    })
                    .map_err(io::Error::other)?;
                    write(&out, &response_line(&id, Ok(answer))).await?;
                    break settings;
                }
                Some(Incoming::Request { id, .. }) => {
                    write(&out, &refusal(&id, "not initialized yet")).await?;
                }
                Some(Incoming::Refused { id, error }) => {
                    write(&out, &response_line(&id, Err(error))).await?;
                }
                _ => {}
            }
        };
        let (events, receiver) = mpsc::unbounded_channel();
        let asking = Arc::new(Asking::default());
        tokio::spawn(hear(lines, out.clone(), events, asking.clone()));
        Ok((
            Self {
                events: receiver,
                out,
                asking,
            },
            settings,
        ))
    }

    /// The next thing the host tells; [`Event::End`] once it is done.
    pub async fn next(&mut self) -> Event {
        self.events.recv().await.unwrap_or(Event::End)
    }

    /// Tells the host everything it adds about `subject` now.
    pub async fn update(
        &self,
        subject: Subject,
        contributions: Vec<Contribution>,
    ) -> io::Result<()> {
        let update = ExtensionNotification::Update {
            subject,
            contributions,
        };
        write(&self.out, &notification_line(&update)).await
    }

    /// Tells the host it has let go of what it holds, answering the
    /// shutdown `request`.
    pub async fn let_go(&self, request: &Value) -> io::Result<()> {
        write(&self.out, &response_line(request, Ok(Value::Null))).await
    }

    /// Answers the provider's `request`.
    pub async fn provided(
        &self,
        request: &Value,
        outcome: Result<Value, RpcError>,
    ) -> io::Result<()> {
        self.replier().provided(request, outcome).await
    }

    /// Answers the command `request`.
    pub async fn answer(
        &self,
        request: &Value,
        outcome: Result<Commanded, RpcError>,
    ) -> io::Result<()> {
        self.replier().answer(request, outcome).await
    }

    /// What answers the host's requests, and asks it, from elsewhere, so
    /// that one is answered while others are still worked on.
    pub fn replier(&self) -> Replier<W> {
        Replier {
            out: self.out.clone(),
            asking: self.asking.clone(),
        }
    }
}

/// Answers the host's requests, and asks it, beside a [`Link`].
pub struct Replier<W> {
    out: Arc<Mutex<W>>,
    asking: Arc<Asking>,
}

impl<W> Clone for Replier<W> {
    fn clone(&self) -> Self {
        Self {
            out: self.out.clone(),
            asking: self.asking.clone(),
        }
    }
}

impl<W: AsyncWrite + Unpin> Replier<W> {
    /// Tells the window everything the editor `editor` shows now.
    pub async fn draw(&self, editor: impl Into<String>, frame: Frame) -> io::Result<()> {
        let draw = ExtensionNotification::Draw {
            editor: editor.into(),
            frame,
        };
        write(&self.out, &notification_line(&draw)).await
    }

    /// Asks the window, for the editor `editor`, for `action`.
    pub async fn act(
        &self,
        editor: impl Into<String>,
        action: impl Into<String>,
    ) -> io::Result<()> {
        let act = ExtensionNotification::Act {
            editor: editor.into(),
            action: action.into(),
        };
        write(&self.out, &notification_line(&act)).await
    }

    /// Tells the window the editor `editor` is writing `word`, starting at
    /// `column` of its line, for it to offer what completes it.
    pub async fn complete(
        &self,
        editor: impl Into<String>,
        word: impl Into<String>,
        column: u32,
    ) -> io::Result<()> {
        let complete = ExtensionNotification::Complete {
            editor: editor.into(),
            word: word.into(),
            column,
        };
        write(&self.out, &notification_line(&complete)).await
    }

    /// Answers the provider's `request`.
    pub async fn provided(
        &self,
        request: &Value,
        outcome: Result<Value, RpcError>,
    ) -> io::Result<()> {
        write(&self.out, &response_line(request, outcome)).await
    }

    /// Answers the command `request`.
    pub async fn answer(
        &self,
        request: &Value,
        outcome: Result<Commanded, RpcError>,
    ) -> io::Result<()> {
        let outcome = outcome.map(|commanded| serde_json::to_value(commanded).unwrap_or_default());
        write(&self.out, &response_line(request, outcome)).await
    }

    /// The repository the absolute `path` lies in, as the host's version
    /// control tells; `None` when none keeps it. The manifest declares the
    /// permission [`crate::vcs::KIND`] to be answered.
    pub async fn repository(&self, path: impl AsRef<str>) -> Result<Option<Repository>, RpcError> {
        let asked = ExtensionRequest::Repository {
            path: path.as_ref().into(),
        };
        let answer = self.ask(&asked).await?;
        serde_json::from_value(answer).map_err(|e| RpcError {
            code: RpcError::INTERNAL_ERROR,
            message: format!("the host answered what does not read: {e}"),
        })
    }

    async fn ask(&self, asked: &ExtensionRequest) -> Result<Value, RpcError> {
        let gone = |message: String| RpcError {
            code: RpcError::INTERNAL_ERROR,
            message,
        };
        let id = self.asking.next.fetch_add(1, Ordering::Relaxed);
        let answered = self
            .asking
            .wait(id)
            .ok_or_else(|| gone("the host is gone".into()))?;
        if let Err(e) = write(&self.out, &request_line(id, asked)).await {
            self.asking.give_up(id);
            return Err(gone(format!("cannot ask the host: {e}")));
        }
        answered
            .await
            .unwrap_or_else(|_| Err(gone("the host is gone".into())))
    }
}

/// Reads what the host tells until it is done.
async fn hear<R: AsyncRead + Unpin, W: AsyncWrite + Unpin>(
    mut lines: tokio::io::Lines<BufReader<R>>,
    out: Arc<Mutex<W>>,
    events: mpsc::UnboundedSender<Event>,
    asking: Arc<Asking>,
) {
    while let Ok(Some(line)) = lines.next_line().await {
        let event = match read_line::<HostRequest, HostNotification>(line.as_bytes()) {
            Some(Incoming::Notification(HostNotification::Watch { subject })) => {
                Event::Watch(subject)
            }
            Some(Incoming::Notification(HostNotification::Unwatch { subject })) => {
                Event::Unwatch(subject)
            }
            Some(Incoming::Notification(HostNotification::Exit)) => break,
            Some(Incoming::Request {
                id,
                request:
                    HostRequest::Command {
                        id: command,
                        subject,
                        argument,
                    },
            }) => Event::Command {
                request: id,
                id: command,
                subject,
                argument,
            },
            Some(Incoming::Request {
                id,
                request: HostRequest::Provide { provider, request },
            }) => Event::Provide {
                request: id,
                provider,
                asked: request,
            },
            Some(Incoming::Request {
                id,
                request: HostRequest::Shutdown,
            }) => Event::Shutdown { request: id },
            Some(Incoming::Request { id, .. }) => {
                if write(&out, &refusal(&id, "already initialized"))
                    .await
                    .is_err()
                {
                    break;
                }
                continue;
            }
            Some(Incoming::Refused { id, error }) => {
                if write(&out, &response_line(&id, Err(error))).await.is_err() {
                    break;
                }
                continue;
            }
            Some(Incoming::Response { id, outcome }) => {
                asking.answered(&id, outcome);
                continue;
            }
            _ => continue,
        };
        if events.send(event).is_err() {
            break;
        }
    }
    asking.forget();
    let _ = events.send(Event::End);
}

async fn write<W: AsyncWrite + Unpin>(out: &Mutex<W>, line: &[u8]) -> io::Result<()> {
    let mut out = out.lock().await;
    out.write_all(line).await?;
    out.flush().await
}

fn refusal(id: &Value, why: &str) -> Vec<u8> {
    response_line(
        id,
        Err(RpcError {
            code: RpcError::INVALID_REQUEST,
            message: why.into(),
        }),
    )
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, duplex};

    use super::*;

    /// A link and the host's ends of its input and output.
    async fn started(
        settings: Value,
    ) -> (
        Link<tokio::io::DuplexStream>,
        Map<String, Value>,
        tokio::io::DuplexStream,
        tokio::io::Lines<BufReader<tokio::io::DuplexStream>>,
    ) {
        let (mut to_extension, input) = duplex(1 << 16);
        let (output, from_extension) = duplex(1 << 16);
        let mut answers = BufReader::new(from_extension).lines();
        to_extension
            .write_all(&request_line(
                1,
                &HostRequest::Initialize {
                    protocol: PROTOCOL.into(),
                    settings: settings.as_object().unwrap().clone(),
                },
            ))
            .await
            .unwrap();
        let (link, settings) = Link::start(input, output).await.unwrap();
        let answer: Value =
            serde_json::from_str(&answers.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(
            answer,
            json!({"jsonrpc": "2.0", "id": 1, "result": {"protocol": PROTOCOL}})
        );
        (link, settings, to_extension, answers)
    }

    #[tokio::test]
    async fn an_extension_asks_its_host_about_a_repository_and_is_answered() {
        let (link, _, mut host, mut asked) = started(json!({})).await;
        let replier = link.replier();
        let asking = tokio::spawn(async move { replier.repository("/w/src").await });

        let request: Value =
            serde_json::from_str(&asked.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(request["method"], json!("repository"));
        assert_eq!(request["params"], json!({"path": "/w/src"}));
        let repository = json!({"root": "/w", "vcs": "git", "remotes": [
            {"name": "origin", "url": "git@github.com:me/w.git"}]});
        host.write_all(&response_line(&request["id"], Ok(repository)))
            .await
            .unwrap();

        let repository = asking.await.unwrap().unwrap().unwrap();
        assert_eq!(repository.root, "/w");
        assert_eq!(repository.remotes[0].url, "git@github.com:me/w.git");
    }

    #[tokio::test]
    async fn an_extension_starts_with_the_settings_its_host_hands_over() {
        let (_, settings, _, _) = started(json!({"every": 5})).await;

        assert_eq!(settings, json!({"every": 5}).as_object().unwrap().clone());
    }

    #[tokio::test]
    async fn what_the_host_watches_comes_as_events_and_updates_go_back() {
        let (mut link, _, mut host, mut answers) = started(json!({})).await;
        host.write_all(&notification_line(&HostNotification::Watch {
            subject: Subject::Machine,
        }))
        .await
        .unwrap();

        assert_eq!(link.next().await, Event::Watch(Subject::Machine));
        link.update(Subject::Machine, vec![]).await.unwrap();
        let update: Value =
            serde_json::from_str(&answers.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(update["method"], "update");
    }

    #[tokio::test]
    async fn an_editor_draws_and_acts_as_the_spec_shows_it() {
        let (link, _, _host, mut told) = started(json!({})).await;
        let replier = link.replier();
        let frame = crate::editor::Frame {
            lines: vec![crate::editor::FrameLine {
                text: "hi".into(),
                runs: vec![],
            }],
            ..Default::default()
        };

        replier.draw("e1", frame).await.unwrap();
        replier.act("e1", "prompt.send").await.unwrap();
        replier.complete("e1", "/re", 4).await.unwrap();

        let draw: Value = serde_json::from_str(&told.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(
            draw,
            json!({"jsonrpc": "2.0", "method": "draw", "params": {
                "editor": "e1", "lines": [{"text": "hi"}], "cursor": null,
                "mode": "normal", "popup": null, "cmdline": null, "message": null}})
        );
        let act: Value = serde_json::from_str(&told.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(
            act,
            json!({"jsonrpc": "2.0", "method": "act", "params": {"editor": "e1", "action": "prompt.send"}})
        );
        let complete: Value =
            serde_json::from_str(&told.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(
            complete,
            json!({"jsonrpc": "2.0", "method": "complete", "params": {"editor": "e1", "word": "/re", "column": 4}})
        );
    }

    #[tokio::test]
    async fn shutdown_is_answered_once_the_extension_has_let_go_and_exit_ends_it() {
        let (mut link, _, mut host, mut answers) = started(json!({})).await;

        host.write_all(&request_line(2, &HostRequest::Shutdown))
            .await
            .unwrap();
        let Event::Shutdown { request } = link.next().await else {
            panic!("no shutdown");
        };
        link.let_go(&request).await.unwrap();
        let answer: Value =
            serde_json::from_str(&answers.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(answer, json!({"jsonrpc": "2.0", "id": 2, "result": null}));
        host.write_all(&notification_line(&HostNotification::Exit))
            .await
            .unwrap();

        assert_eq!(link.next().await, Event::End);
    }

    #[tokio::test]
    async fn a_request_it_cannot_carry_out_is_refused_as_json_rpc_says() {
        let (_link, _, mut host, mut answers) = started(json!({})).await;

        host.write_all(br#"{"jsonrpc":"2.0","id":4,"method":"dance"}"#)
            .await
            .unwrap();
        host.write_all(b"\n").await.unwrap();

        let answer: Value =
            serde_json::from_str(&answers.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(answer["error"]["code"], RpcError::METHOD_NOT_FOUND);
    }

    #[tokio::test]
    async fn what_it_provides_is_asked_and_answered() {
        let (mut link, _, mut host, mut answers) = started(json!({})).await;
        host.write_all(&request_line(
            5,
            &HostRequest::Provide {
                provider: "vcs".into(),
                request: json!({"call": "root", "path": "/w"}),
            },
        ))
        .await
        .unwrap();

        let Event::Provide {
            request,
            provider,
            asked,
        } = link.next().await
        else {
            panic!("nothing asked");
        };
        assert_eq!(provider, "vcs");
        assert_eq!(asked, json!({"call": "root", "path": "/w"}));
        link.provided(&request, Ok(json!({"root": "/w"})))
            .await
            .unwrap();
        let answer: Value =
            serde_json::from_str(&answers.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(
            answer,
            json!({"jsonrpc": "2.0", "id": 5, "result": {"root": "/w"}})
        );
    }

    #[tokio::test]
    async fn a_host_that_goes_away_ends_it() {
        let (mut link, _, host, _answers) = started(json!({})).await;

        drop(host);

        assert_eq!(link.next().await, Event::End);
    }

    #[tokio::test]
    async fn a_command_is_answered_by_the_extension() {
        let (mut link, _, mut host, mut answers) = started(json!({})).await;
        host.write_all(&request_line(
            3,
            &HostRequest::Command {
                id: "refresh".into(),
                subject: Subject::Machine,
                argument: json!(7),
            },
        ))
        .await
        .unwrap();

        let Event::Command {
            request,
            id,
            argument,
            ..
        } = link.next().await
        else {
            panic!("no command");
        };
        assert_eq!(id, "refresh");
        assert_eq!(argument, json!(7));
        link.answer(
            &request,
            Ok(Commanded {
                message: Some("read again".into()),
                view: None,
                start: None,
            }),
        )
        .await
        .unwrap();
        let answer: Value =
            serde_json::from_str(&answers.next_line().await.unwrap().unwrap()).unwrap();
        assert_eq!(answer["result"], json!({"message": "read again"}));
    }
}
