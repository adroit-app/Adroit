//! How the window reaches the work host: through its socket, starting one
//! where none answers and replacing one of another build, and connecting
//! again whenever it goes. Each connection opens with hello and with what
//! the window shows, so a host replaced meanwhile sends the whole work and
//! keeps read what the window shows. The link runs on a thread of its own,
//! so the window can wait for the first snapshot before it is drawn.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use adroit_protocol::client::{Connection, ask_stop, hello};
use adroit_protocol::{Answer, Ask, Event, Request, SPOKEN, Told, WorkHost, judge};
use tokio::sync::{mpsc, oneshot};

mod events;
mod links;
mod remote;
mod route;
pub(crate) use events::Events;
pub(crate) use links::*;
pub(crate) use remote::{Phase as RemotePhase, Status as RemoteStatus, journal_root};
pub(crate) use route::*;

#[derive(Clone)]
enum Sending {
    Local(mpsc::UnboundedSender<Request>),
    Remote(remote::Sender),
}

/// The builds the programs an environment runs said they are of, each none
/// until it says.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(crate) struct Builds {
    pub(crate) work: Option<String>,
    pub(crate) terminal: Option<String>,
    /// The work machine's gateway: none for this computer, and `Some(None)`
    /// where the gateway is too old to say.
    pub(crate) gateway: Option<Option<String>>,
}

/// What an ask in flight is answered when the host goes before answering.
pub(crate) const GONE: &str = "The work host went away before it answered; try again";

/// How long the link waits before trying the host again.
const AGAIN: Duration = Duration::from_millis(500);

/// How long a work host just started is given to say hello.
const STARTING: Duration = Duration::from_secs(5);

/// The work host the window works with: where it listens, and how it is
/// started.
#[derive(Debug, Clone)]
pub(crate) struct To {
    pub(crate) socket: PathBuf,
    pub(crate) program: PathBuf,
    pub(crate) args: Vec<String>,
    /// Variables set for it, or taken from what it inherits where `None`.
    pub(crate) env: Vec<(String, Option<String>)>,
    /// This build, which a host kept has to be of.
    pub(crate) build: String,
}

/// The asks sent and not yet answered, by their numbers.
type Waiting = Arc<Mutex<HashMap<u64, oneshot::Sender<Answer>>>>;

/// The window's end of the link, shared by the windows it opens beside it.
#[derive(Clone)]
pub(crate) struct Link {
    requests: Sending,
    asked: Arc<AtomicU64>,
    waiting: Waiting,
    daemon: adroit_term::Daemon,
    /// The name the environment was last called through the link.
    called: Arc<Mutex<Option<String>>>,
    builds: Arc<Mutex<Builds>>,
}

impl Link {
    /// Keep a link along `route`, a local work host being reached as
    /// `local` says for the socket it listens at, its terminal host's and
    /// the instance both serve, a remote one keeping the changes it sends
    /// in the journal at `journal`.
    pub(crate) fn selected(
        route: Route,
        local: impl FnOnce(PathBuf, &Path, &str) -> To,
        journal: PathBuf,
    ) -> (Link, Events, std::sync::mpsc::Receiver<()>) {
        let Route { scope, toward, .. } = route;
        match toward {
            Ok(Toward::Local {
                host,
                terminal,
                work,
            }) => {
                let to = local(host, &terminal, &work);
                Self::open(to, terminal, scope)
            }
            Ok(Toward::Remote(target)) => {
                remote::open(adroit_connect::Remote::new(&target), scope, journal)
            }
            Err(text) => remote::open(Err(text), scope, journal),
        }
    }

    pub(crate) fn daemon(&self) -> adroit_term::Daemon {
        self.daemon.clone()
    }
    /// What the programs the link reaches last said they are built as.
    pub(crate) fn builds(&self) -> Builds {
        let mut builds = lock(&self.builds).clone();
        // The terminal host on this computer is read where it says its
        // build, afresh, as it can be replaced while the work host stays.
        if let Sending::Local(_) = &self.requests {
            builds.terminal = self.daemon.build();
        }
        builds
    }
    pub(crate) fn remote_status(&self) -> Option<RemoteStatus> {
        match &self.requests {
            Sending::Local(_) => None,
            Sending::Remote(sender) => Some(sender.status()),
        }
    }
    /// The work machine the link reaches, none for a link to this computer
    /// or one whose machine could not be made out.
    pub(crate) fn remote(&self) -> Option<adroit_connect::Remote> {
        match &self.requests {
            Sending::Local(_) => None,
            Sending::Remote(sender) => sender.remote(),
        }
    }
    pub(crate) fn retry_remote(&self) {
        if let Sending::Remote(sender) = &self.requests {
            sender.retry();
        }
    }
    /// Reach the work machine at `address` from now on; nothing for a link
    /// to this computer.
    pub(crate) fn move_remote(&self, address: &str) {
        if let Sending::Remote(sender) = &self.requests {
            sender.move_to(address);
        }
    }
    pub(crate) fn query_remote(&self, stamp: adroit_protocol::MutationStamp) {
        if let Sending::Remote(sender) = &self.requests {
            sender.query(stamp);
        }
    }
    pub(crate) fn resolve_remote(
        &self,
        stamp: adroit_protocol::MutationStamp,
        checked: bool,
    ) -> impl Future<Output = Result<(), String>> + use<> {
        let sender = match &self.requests {
            Sending::Remote(sender) => Some(sender.clone()),
            Sending::Local(_) => None,
        };
        async move {
            match sender {
                Some(sender) => sender.resolve(stamp, checked).await,
                None => Err("This window uses local execution".into()),
            }
        }
    }
    pub(crate) fn remote_draft(
        &self,
        stamp: adroit_protocol::MutationStamp,
        forget: bool,
        checked: bool,
    ) -> impl Future<Output = Result<(), String>> + use<> {
        let sender = match &self.requests {
            Sending::Remote(sender) => Some(sender.clone()),
            _ => None,
        };
        async move {
            match sender {
                Some(sender) => sender.draft(stamp, forget, checked).await,
                None => Err("This window uses local execution".into()),
            }
        }
    }
    /// Keep a link to the work host `to`, asked for the environment `scope`,
    /// its terminal host at `terminal`, on a thread of its own: the link,
    /// what the host tells the window, and what is told once the window has
    /// first been sent the work.
    pub(crate) fn open(
        to: To,
        terminal: PathBuf,
        scope: Option<String>,
    ) -> (Link, Events, std::sync::mpsc::Receiver<()>) {
        let (requests, asked) = mpsc::unbounded_channel();
        let (told, events) = mpsc::unbounded_channel();
        let (greeted, first) = std::sync::mpsc::channel();
        let builds = Arc::<Mutex<Builds>>::default();
        let waiting = Waiting::default();
        let keeping = Keep {
            to,
            scope,
            asked,
            told,
            waiting: waiting.clone(),
            builds: builds.clone(),
            greeted: Some(greeted),
        };
        let started = std::thread::Builder::new()
            .name("adroit work host link".into())
            .spawn(move || {
                let Ok(rt) = tokio::runtime::Builder::new_current_thread()
                    .enable_all()
                    .build()
                else {
                    return;
                };
                rt.block_on(keeping.run());
            });
        if let Err(e) = started {
            tracing::warn!(error = %e, "cannot reach the work host");
        }
        let link = Link {
            requests: Sending::Local(requests),
            asked: Arc::default(),
            waiting,
            daemon: adroit_term::Daemon::new(terminal),
            called: Arc::default(),
            builds,
        };
        (link, Events::Local(events), first)
    }

    /// Send `request`, now or once the host answers again.
    pub(crate) fn send(&self, request: Request) {
        // A link whose thread is gone has nothing to send through.
        match &self.requests {
            Sending::Local(sender) => {
                let _ = sender.send(request);
            }
            Sending::Remote(sender) => sender.send(request, &self.waiting),
        }
    }

    /// Tell the host the environment is called `name`, unless the link
    /// already told it so.
    pub(crate) fn call(&self, name: &str) {
        let mut called = lock(&self.called);
        if called.as_deref() != Some(name) {
            *called = Some(name.into());
            self.send(Request::Call { name: name.into() });
        }
    }

    /// Ask `ask`, now or once the host answers again, and what came of it.
    pub(crate) fn ask(&self, ask: Ask) -> impl Future<Output = Answer> + use<> {
        self.ask_with_prompt(ask, None)
    }

    pub(crate) fn ask_with_prompt(
        &self,
        ask: Ask,
        prompt: Option<adroit_connect::journal::PromptContext>,
    ) -> impl Future<Output = Answer> + use<> {
        let asked = self.asked.fetch_add(1, Ordering::Relaxed) + 1;
        let (answer, answered) = oneshot::channel();
        lock(&self.waiting).insert(asked, answer);
        let request = Request::Ask {
            asked,
            ask: Box::new(ask),
        };
        match &self.requests {
            Sending::Remote(sender) => sender.send_prompt(request, prompt, &self.waiting),
            Sending::Local(_) => self.send(request),
        }
        async move {
            answered
                .await
                .unwrap_or_else(|_| Answer::Failed { text: GONE.into() })
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// Why an ask answered `answer` is not done, to an ask that is only done or
/// failed; nothing when it is done.
pub(crate) fn failure(answer: Answer) -> Option<String> {
    match answer {
        Answer::Done => None,
        answer => Some(refusal(answer)),
    }
}

/// Why `answer`, not the one an ask waited for, is not it: what the host
/// said when it failed, and otherwise the answer itself.
pub(crate) fn refusal(answer: Answer) -> String {
    match answer {
        Answer::Failed { text } => text,
        answer => format!("the work host answered {answer:?}"),
    }
}

/// What the link says again to a host it connects to after the first: what
/// the window shows, when the user last typed and what the environment is
/// called, as it last said them.
#[derive(Debug, Default)]
struct Shown {
    watch: Option<Request>,
    typed: Option<Request>,
    call: Option<Request>,
}

impl Shown {
    fn note(&mut self, request: &Request) {
        match request {
            Request::Watch(_) => self.watch = Some(request.clone()),
            // What was sent when is no longer as long ago when said again.
            Request::Typed { inputs, .. } => {
                self.typed = Some(Request::Typed {
                    inputs: inputs.clone(),
                    entered: Default::default(),
                })
            }
            Request::Call { .. } => self.call = Some(request.clone()),
            _ => {}
        }
    }

    fn again(&self) -> impl Iterator<Item = &Request> {
        self.watch
            .iter()
            .chain(self.typed.iter())
            .chain(self.call.iter())
    }
}

/// The link's own thread.
struct Keep {
    to: To,
    scope: Option<String>,
    asked: mpsc::UnboundedReceiver<Request>,
    told: mpsc::UnboundedSender<Event>,
    waiting: Waiting,
    builds: Arc<Mutex<Builds>>,
    greeted: Option<std::sync::mpsc::Sender<()>>,
}

impl Keep {
    /// Keep the window linked to the host until the window closes.
    async fn run(mut self) {
        let mut shown = Shown::default();
        loop {
            let connection = match self.connect().await {
                Ok(connection) => connection,
                Err(text) => {
                    self.tell(Told::Failure { text });
                    tokio::time::sleep(AGAIN).await;
                    continue;
                }
            };
            match self.serve(connection, &mut shown).await {
                Served::Closed => return,
                Served::Gone => tokio::time::sleep(AGAIN).await,
            }
        }
    }

    /// A connection to a work host of this build, started where none
    /// answers and replaced where one of another build does.
    async fn connect(&self) -> Result<Connection, String> {
        ensure(&self.to)
            .await
            .map_err(|e| format!("cannot start the work host: {e}"))?;
        let connection = Connection::open_in(&self.to.socket, self.scope.as_deref())
            .await
            .map_err(|e| format!("cannot reach the work host: {e}"))?;
        *lock(&self.builds) = Builds {
            work: Some(connection.hello.build.clone()),
            ..Builds::default()
        };
        Ok(connection)
    }

    /// Pass what the window asks to the host and what it tells to the
    /// window, until either goes.
    async fn serve(&mut self, connection: Connection, shown: &mut Shown) -> Served {
        let Connection {
            mut events,
            mut requests,
            ..
        } = connection;
        let mut in_flight = HashSet::new();
        let greeting = Request::Hello {
            versions: SPOKEN.to_vec(),
        };
        for request in std::iter::once(&greeting).chain(shown.again()) {
            if requests.send(request).await.is_err() {
                return Served::Gone;
            }
        }
        let gone = loop {
            tokio::select! {
                event = events.next() => match event {
                    Ok(Some(event)) => self.take(event, &mut in_flight),
                    _ => break Served::Gone,
                },
                request = self.asked.recv() => match request {
                    // The window greets through the link, which greets
                    // every host it connects to.
                    Some(Request::Hello { .. }) => {}
                    Some(request) => {
                        shown.note(&request);
                        if let Request::Ask { asked, .. } = &request {
                            in_flight.insert(*asked);
                        }
                        if requests.send(&request).await.is_err() {
                            break Served::Gone;
                        }
                    }
                    None => break Served::Closed,
                },
            }
        };
        // What was asked of the host gone is not known to be done.
        let mut waiting = lock(&self.waiting);
        for asked in in_flight {
            if let Some(answer) = waiting.remove(&asked) {
                let _ = answer.send(Answer::Failed { text: GONE.into() });
            }
        }
        gone
    }

    /// `event`, told by the host: an answer to whoever asked, anything else
    /// to the window.
    fn take(&mut self, event: Event, in_flight: &mut HashSet<u64>) {
        match event {
            Event::Answer { asked, answer } => {
                in_flight.remove(&asked);
                if let Some(waiting) = lock(&self.waiting).remove(&asked) {
                    let _ = waiting.send(answer);
                }
            }
            event => {
                let snapshot = matches!(event, Event::Snapshot(_));
                // A window that stopped listening has closed.
                let _ = self.told.send(event);
                if snapshot && let Some(greeted) = self.greeted.take() {
                    let _ = greeted.send(());
                }
            }
        }
    }

    fn tell(&self, told: Told) {
        let _ = self.told.send(Event::Told(told));
    }
}

/// How serving a connection ended.
enum Served {
    /// The host went.
    Gone,
    /// The window closed.
    Closed,
}

/// The environments the work host `target` reaches serves: on this computer
/// the default instance's, reached as `local` says for the socket it listens
/// at, its terminal host's and the instance, and started when none answers.
pub(crate) async fn served(
    target: &adroit_connect::Target,
    local: impl FnOnce(PathBuf, &Path, &str) -> To,
) -> Result<Vec<adroit_protocol::ServedEnvironment>, String> {
    asked_of_served(target, local, |socket| async move {
        adroit_protocol::client::environments(&socket).await
    })
    .await
}

/// Have the work host `target` reaches, as [`served`] reaches it, forget the
/// environment `id` it serves.
pub(crate) async fn forget_served(
    target: &adroit_connect::Target,
    local: impl FnOnce(PathBuf, &Path, &str) -> To,
    id: String,
) -> Result<(), String> {
    asked_of_served(target, local, |socket| async move {
        adroit_protocol::client::forget_environment(&socket, &id).await
    })
    .await
}

/// What `ask` gets of the work host `target` reaches, given the socket it
/// listens at, reached as [`served`] says.
async fn asked_of_served<T, F>(
    target: &adroit_connect::Target,
    local: impl FnOnce(PathBuf, &Path, &str) -> To,
    ask: impl FnOnce(PathBuf) -> F,
) -> Result<T, String>
where
    F: std::future::Future<Output = std::io::Result<T>>,
{
    let listed = match target {
        adroit_connect::Target::Local => {
            let any = adroit_connect::environments::Environment::new("served", target.clone());
            let route = Route::shown(
                &any,
                &adroit_model::paths::instance(),
                &adroit_model::paths::state_dir(),
                Toward::own(),
            )?;
            let Ok(Toward::Local {
                host,
                terminal,
                work,
            }) = route.toward
            else {
                return Err("this computer's work host cannot be reached".into());
            };
            let to = local(host, &terminal, &work);
            ensure(&to)
                .await
                .map_err(|e| format!("cannot start the work host: {e}"))?;
            ask(to.socket).await
        }
        target => {
            let remote = adroit_connect::Remote::new(target)?;
            let _tunnel = remote.connect(None).await?;
            ask(remote.work_socket()).await
        }
    };
    listed.map_err(|e| e.to_string())
}

/// Make sure a work host of this build answers as `to` says: start one where
/// none does, and replace one of another build, or one this build cannot
/// work with, which ends no session.
async fn ensure(to: &To) -> Result<(), String> {
    let said = hello(&to.socket).await;
    match judge(said.as_ref().map(Option::as_ref), &to.build) {
        WorkHost::Keep => return Ok(()),
        WorkHost::Replace => {
            adroit_term::stop_listening(&to.socket, || async { Ok(ask_stop(&to.socket).await?) })
                .await
                .map_err(|e| e.to_string())?;
        }
        WorkHost::Absent => {}
    }
    start(&to.socket, &to.program, &to.args, &to.env).await
}

/// Start `program` with `args` and `env` apart from the window as the work
/// host at `socket`, and wait until it says hello.
async fn start(
    socket: &Path,
    program: &Path,
    args: &[String],
    env: &[(String, Option<String>)],
) -> Result<(), String> {
    adroit_term::own_dir(socket).map_err(|e| e.to_string())?;
    adroit_term::detached_with(program, args, env).map_err(|e| e.to_string())?;
    let until = tokio::time::Instant::now() + STARTING;
    while tokio::time::Instant::now() < until {
        if let Some(Some(_)) = hello(socket).await {
            return Ok(());
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
    Err(format!(
        "the work host at {} did not start",
        socket.display()
    ))
}

#[cfg(test)]
mod tests {
    use adroit_protocol::testing::snapshot;
    use adroit_protocol::{Hello, Sight, decode, encode};
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    use super::*;

    const BUILD: &str = "0.0.0 (test)";

    #[test]
    fn an_ask_done_has_no_failure_and_any_other_answer_says_why() {
        assert_eq!(failure(Answer::Done), None);
        assert_eq!(
            failure(Answer::Failed {
                text: "no room".into()
            }),
            Some("no room".to_string())
        );
        let odd = Answer::LoginStanding {
            standing: adroit_model::profile::LoginStanding::LoggedIn,
        };
        assert_eq!(
            failure(odd.clone()),
            Some(format!("the work host answered {odd:?}"))
        );
        assert_eq!(
            refusal(odd.clone()),
            format!("the work host answered {odd:?}")
        );
    }

    /// A folder for a socket, whose path has to be short.
    fn short_dir() -> tempfile::TempDir {
        let dir = tempfile::Builder::new()
            .prefix("adroit-")
            .tempdir_in(adroit_sys::local::temp_dir())
            .unwrap();
        adroit_sys::fs::set_mode(dir.path(), 0o700).unwrap();
        dir
    }

    fn to(socket: &Path) -> To {
        To {
            socket: socket.into(),
            // Never started: a host of this build always answers.
            program: "/usr/bin/false".into(),
            args: Vec::new(),
            env: Vec::new(),
            build: BUILD.into(),
        }
    }

    /// One connection to a host that says hello as this build, the requests
    /// it is sent read as they come.
    struct Accepted {
        first: Option<String>,
        lines: tokio::io::Lines<BufReader<tokio::io::ReadHalf<adroit_sys::local::Stream>>>,
        write: tokio::io::WriteHalf<adroit_sys::local::Stream>,
    }

    impl Accepted {
        /// The next connection that is not a look at the hello alone.
        async fn from(listener: &adroit_sys::local::Listener) -> Self {
            loop {
                let stream = listener.accept().await.unwrap();
                let (read, mut write) = tokio::io::split(stream);
                let hello = Hello {
                    speaks: SPOKEN.to_vec(),
                    build: BUILD.into(),
                    endpoint: None,
                    terminal: None,
                    mutation_epoch: None,
                };
                if write.write_all(encode(&hello).as_bytes()).await.is_err() {
                    continue;
                }
                let mut lines = BufReader::new(read).lines();
                // A look at the hello hangs up without asking anything.
                let Ok(Ok(Some(first))) =
                    tokio::time::timeout(Duration::from_secs(5), lines.next_line()).await
                else {
                    continue;
                };
                return Self {
                    first: Some(first),
                    lines,
                    write,
                };
            }
        }

        /// The environment the window asked for first, granted.
        async fn environment(&mut self) -> String {
            let first = self.first.take().expect("nothing was asked");
            let asked: serde_json::Value = serde_json::from_str(&first).unwrap();
            assert_eq!(asked["op"], "environment", "asked {first} first");
            let id = asked["id"].as_str().unwrap().to_string();
            let granted = serde_json::json!({"environment": id, "epoch": 1});
            self.write
                .write_all(format!("{granted}\n").as_bytes())
                .await
                .unwrap();
            id
        }

        async fn asked(&mut self) -> Request {
            if let Some(first) = self.first.take() {
                return decode(first).unwrap();
            }
            let line = tokio::time::timeout(Duration::from_secs(5), self.lines.next_line())
                .await
                .expect("nothing was asked")
                .unwrap()
                .expect("the window hung up");
            decode(line).unwrap()
        }

        async fn tell(&mut self, event: &Event) {
            self.write
                .write_all(encode(event).as_bytes())
                .await
                .unwrap();
        }
    }

    fn watch(session: &str) -> Request {
        Request::Watch(Box::new(Sight {
            session: Some(session.into()),
            ..Default::default()
        }))
    }

    async fn told(events: &mut Events) -> Event {
        tokio::time::timeout(Duration::from_secs(5), events.recv())
            .await
            .expect("nothing was told")
            .unwrap()
    }

    #[tokio::test]
    async fn the_window_greets_the_host_and_is_told_it_was_sent_the_work() {
        let dir = short_dir();
        let socket = dir.path().join("h.sock");
        let listener = adroit_sys::local::Listener::bind(&socket).unwrap();
        let (link, mut events, first) =
            Link::open(to(&socket), dir.path().join("felis.sock"), None);
        let mut host = Accepted::from(&listener).await;
        assert!(matches!(host.asked().await, Request::Hello { .. }));
        // The window's own greeting is the link's to say.
        link.send(Request::Hello {
            versions: SPOKEN.to_vec(),
        });
        link.send(Request::Snapshot);
        assert_eq!(host.asked().await, Request::Snapshot);
        host.tell(&Event::from(snapshot())).await;
        assert_eq!(told(&mut events).await, Event::from(snapshot()));
        first
            .recv_timeout(Duration::from_secs(5))
            .expect("not told of the first snapshot");
        assert_eq!(
            link.builds(),
            Builds {
                work: Some(BUILD.into()),
                terminal: None,
                gateway: None,
            },
            "a terminal host that is not listening says no build"
        );
    }

    #[tokio::test]
    async fn links_to_two_environments_each_ask_their_own_hosts_for_their_own_environment() {
        let dir = short_dir();
        let (a, b) = (dir.path().join("a.sock"), dir.path().join("b.sock"));
        let (listener_a, listener_b) = (
            adroit_sys::local::Listener::bind(&a).unwrap(),
            adroit_sys::local::Listener::bind(&b).unwrap(),
        );
        let (link_a, _events_a, _) = Link::open(
            to(&a),
            dir.path().join("a-felis.sock"),
            Some("scope-a".into()),
        );
        let (link_b, _events_b, _) = Link::open(
            to(&b),
            dir.path().join("b-felis.sock"),
            Some("scope-b".into()),
        );
        let mut host_a = Accepted::from(&listener_a).await;
        let mut host_b = Accepted::from(&listener_b).await;
        assert_eq!(host_a.environment().await, "scope-a");
        assert_eq!(host_b.environment().await, "scope-b");
        assert!(matches!(host_a.asked().await, Request::Hello { .. }));
        assert!(matches!(host_b.asked().await, Request::Hello { .. }));
        assert_eq!(link_a.daemon().socket(), dir.path().join("a-felis.sock"));
        assert_eq!(link_b.daemon().socket(), dir.path().join("b-felis.sock"));
    }

    #[tokio::test]
    async fn one_environment_s_host_going_leaves_the_other_s_link_answering() {
        let dir = short_dir();
        let (a, b) = (dir.path().join("a.sock"), dir.path().join("b.sock"));
        let (listener_a, listener_b) = (
            adroit_sys::local::Listener::bind(&a).unwrap(),
            adroit_sys::local::Listener::bind(&b).unwrap(),
        );
        let (link_a, _events_a, _) = Link::open(to(&a), dir.path().join("a-felis.sock"), None);
        let (link_b, _events_b, _) = Link::open(to(&b), dir.path().join("b-felis.sock"), None);
        let mut host_a = Accepted::from(&listener_a).await;
        let mut host_b = Accepted::from(&listener_b).await;
        host_a.asked().await;
        host_b.asked().await;
        let lost = link_a.ask(Ask::TerminalHost);
        assert!(matches!(host_a.asked().await, Request::Ask { .. }));
        drop(host_a);
        drop(listener_a);
        assert_eq!(lost.await, Answer::Failed { text: GONE.into() });
        let answered = link_b.ask(Ask::TerminalHost);
        let Request::Ask { asked, .. } = host_b.asked().await else {
            panic!("not asked");
        };
        host_b
            .tell(&Event::Answer {
                asked,
                answer: Answer::Done,
            })
            .await;
        assert_eq!(answered.await, Answer::Done);
    }

    #[tokio::test]
    async fn a_host_replaced_is_greeted_and_told_again_what_the_window_shows() {
        let dir = short_dir();
        let socket = dir.path().join("h.sock");
        let listener = adroit_sys::local::Listener::bind(&socket).unwrap();
        let (link, mut events, _) = Link::open(to(&socket), dir.path().join("felis.sock"), None);
        let mut host = Accepted::from(&listener).await;
        host.asked().await;
        link.send(watch("a"));
        link.send(watch("b"));
        link.send(Request::ReadAgain);
        for _ in 0..3 {
            host.asked().await;
        }
        drop(host);
        let mut again = Accepted::from(&listener).await;
        assert!(matches!(again.asked().await, Request::Hello { .. }));
        assert_eq!(again.asked().await, watch("b"));
        let snapshot = Event::from(snapshot());
        again.tell(&snapshot).await;
        assert_eq!(told(&mut events).await, snapshot);
    }

    #[tokio::test]
    async fn a_host_replaced_is_told_again_the_name_the_window_last_called_its_environment() {
        let dir = short_dir();
        let socket = dir.path().join("h.sock");
        let listener = adroit_sys::local::Listener::bind(&socket).unwrap();
        let (link, _events, _) = Link::open(to(&socket), dir.path().join("felis.sock"), None);
        let mut host = Accepted::from(&listener).await;
        host.asked().await;
        let call = |name: &str| Request::Call { name: name.into() };
        link.send(call("Work"));
        link.send(call("Work box"));
        for _ in 0..2 {
            host.asked().await;
        }
        drop(host);
        let mut again = Accepted::from(&listener).await;
        assert!(matches!(again.asked().await, Request::Hello { .. }));
        assert_eq!(again.asked().await, call("Work box"));
    }

    #[tokio::test]
    async fn an_ask_is_answered_by_its_number_and_one_in_flight_fails_when_the_host_goes() {
        let dir = short_dir();
        let socket = dir.path().join("h.sock");
        let listener = adroit_sys::local::Listener::bind(&socket).unwrap();
        let (link, _events, _) = Link::open(to(&socket), dir.path().join("felis.sock"), None);
        let mut host = Accepted::from(&listener).await;
        host.asked().await;
        let answered = link.ask(Ask::TerminalHost);
        let Request::Ask { asked, .. } = host.asked().await else {
            panic!("not asked");
        };
        host.tell(&Event::Answer {
            asked,
            answer: Answer::Done,
        })
        .await;
        assert_eq!(answered.await, Answer::Done);
        let unanswered = link.ask(Ask::TerminalHost);
        assert!(matches!(host.asked().await, Request::Ask { .. }));
        drop(host);
        assert_eq!(unanswered.await, Answer::Failed { text: GONE.into() });
    }
}
