//! A session moved to another folder goes on there with its conversation: its
//! host sleeps, its record names the new folder, and it wakes there. The
//! record is the one place that says where it works, so a move cut short
//! leaves it whole in one folder or the other.
//!
//! A session's own agent asks for its move in the middle of a turn. What it
//! asked for is kept beside the session until the turn is over, past a
//! restart of the server.

use super::*;

/// The suffix of the move a session's agent asked for.
const PLANNED: &str = "move.json";

/// How long a host is given to withdraw a question nobody waits on anymore.
const WITHDRAWN: Duration = Duration::from_secs(2);

/// Where a session is to work.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Destination {
    /// An absolute path on the machine.
    pub cwd: String,
    /// A new worktree of `cwd`'s repository to work in, by its name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub worktree: Option<String>,
    /// What the new worktree is made on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<Fetched>,
}

/// A move a session's agent asked for, to carry out once its turn is over.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct PlannedMove {
    version: u32,
    /// Names what the session is told of the move, so it is told once.
    pub id: String,
    /// The folder it worked in when its agent asked.
    pub from: String,
    /// When its agent asked, as Unix time in milliseconds.
    planned: u64,
    pub to: Destination,
    /// Whether `to` is a worktree made for this move.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    made: bool,
    /// What takes that worktree back after a restart.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    receipt: Option<serde_json::Value>,
    /// Whether the user has yet to allow it.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    asks: bool,
    /// What came of it, once the worktree made for it was seen to: it cannot
    /// be tried again to tell the session, whose host may not answer at once.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    ended: Option<Carried>,
}

impl PlannedMove {
    pub fn new(from: String, to: Destination, asks: bool) -> Self {
        Self {
            version: 1,
            id: uuid::Uuid::new_v4().simple().to_string(),
            from,
            planned: now(),
            to,
            made: false,
            receipt: None,
            asks,
            ended: None,
        }
    }

    /// Whether the user cut a turn short since its agent asked for it.
    fn cut_short(&self, activity: &SessionActivity) -> bool {
        activity.cancelled.is_some_and(|at| at >= self.planned)
    }
}

/// Guards the moves planned for sessions, so that one is changed only while
/// it is still the one planned.
#[derive(Default)]
pub struct Plans {
    changing: std::sync::Mutex<()>,
    changed: tokio::sync::Notify,
}

/// What came of looking at a planned move.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum Carried {
    /// Its turn is not over, or the session cannot sleep just now.
    NotYet(Option<String>),
    /// The user cut the turn short, closed the session or moved it themself.
    Dropped,
    /// As `Dropped`, but the worktree made for it stays, as `note` says.
    LeftBehind { note: String },
    /// It works in `folder` now.
    Moved { folder: String },
    /// It stays where it was, and why, in words for its agent.
    Failed { reason: String },
}

/// Why a session was not moved.
#[derive(Debug, PartialEq, Eq)]
enum Stays {
    /// It cannot sleep now, and may be able to later.
    Awake(String),
    /// It left the folder it was to be moved out of, or is to move no longer.
    Elsewhere,
    Refused(String),
}

impl From<String> for Stays {
    fn from(reason: String) -> Self {
        Self::Refused(reason)
    }
}

impl From<&str> for Stays {
    fn from(reason: &str) -> Self {
        Self::Refused(reason.into())
    }
}

impl From<Stays> for String {
    fn from(stays: Stays) -> Self {
        match stays {
            Stays::Awake(reason) | Stays::Refused(reason) => reason,
            Stays::Elsewhere => "it is no longer to move there".into(),
        }
    }
}

impl Sessions {
    /// Moves the session `id` to `to` and has it run there, or says why not,
    /// in words for the user; it then goes on where it was.
    pub async fn move_session(&self, id: &str, to: &Destination) -> Result<Session, String> {
        let id = self.known(id)?;
        self.may_move(&id, to)?;
        let folder = self.folder_for(to).await?;
        let planned = self.plan(&id);
        // Its agent still waits to be told that it works there.
        let elsewhere = planned
            .as_ref()
            .filter(|plan| plan.to.worktree.is_some() || plan.to.cwd != folder);
        let asked = planned.as_ref().filter(|plan| plan.asks);
        if let Some(plan) = asked {
            self.answer_by_moving(&id, plan, elsewhere.is_some())
                .await?;
        }
        let moved = self.relocate(&id, &folder, None).await;
        match (&moved, elsewhere) {
            (Ok(_), Some(plan)) => self.drop_move(&id, &plan.id).await?,
            (Err(_), Some(plan)) if plan.asks => self.ask_again(&id, plan)?,
            _ => {}
        }
        match moved {
            Err(stays) if to.worktree.is_some() => {
                let left = self.unmake(&id, &folder, None).await;
                Err(with_note(stays.into(), left))
            }
            moved => moved.map_err(String::from),
        }
    }

    /// Has the question of the move `plan` withdrawn, as the user moves the
    /// session `id` themself: there, or `elsewhere`. A session that asks
    /// something cannot sleep.
    async fn answer_by_moving(
        &self,
        id: &str,
        plan: &PlannedMove,
        elsewhere: bool,
    ) -> Result<(), String> {
        if elsewhere {
            self.drop_move(id, &plan.id).await?;
        } else {
            let allowed = PlannedMove {
                asks: false,
                ..plan.clone()
            };
            self.update_plan(id, &allowed)?;
        }
        let withdrawn = async {
            while status(&self.socket(id))
                .await
                .is_some_and(|host| host.waiting)
            {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        // Something else it asks is told by what refuses the move.
        let _ = tokio::time::timeout(WITHDRAWN, withdrawn).await;
        Ok(())
    }

    /// Plans the move `plan` anew once the user's own did not come about,
    /// unless another is planned by now.
    fn ask_again(&self, id: &str, plan: &PlannedMove) -> Result<(), String> {
        let _changing = self.changing_plans();
        if self.plan(id).is_some() {
            return Ok(());
        }
        let again = PlannedMove {
            id: uuid::Uuid::new_v4().simple().to_string(),
            ..plan.clone()
        };
        self.keep_plan(id, &again)
    }

    /// Keeps the move of the session `id` to `to`, which its agent asked for,
    /// until the turn under way is over and, when it `asks`, the user allowed
    /// it. One asked for before gives way; what it leaves behind is told.
    pub async fn plan_move(
        &self,
        id: &str,
        mut to: Destination,
        asks: bool,
    ) -> Result<Option<String>, String> {
        let id = self.known(id)?;
        to.cwd = tidy(&to.cwd);
        self.may_move(&id, &to)?;
        let from = self.record(&id).ok_or("its record could not be read")?.cwd;
        let before = {
            let _changing = self.changing_plans();
            let before = self.plan(&id);
            self.keep_plan(&id, &PlannedMove::new(from, to, asks))?;
            before
        };
        match before {
            Some(before) => Ok(self.take_back(&id, &before).await),
            None => Ok(None),
        }
    }

    /// The folder the session `id` would work in once moved to `to`, without
    /// making anything, or why it cannot be moved there.
    pub async fn preview_move(&self, id: &str, to: &Destination) -> Result<String, String> {
        let id = self.known(id)?;
        self.may_move(&id, to)?;
        match &to.worktree {
            Some(name) => self.worktrees.plan(&to.cwd, name, to.from.as_ref()).await,
            None => Ok(tidy(&to.cwd)),
        }
    }

    /// Whether the session `id` works where nobody chose a place for it: in
    /// scratch, or in a temporary folder.
    pub fn in_scratch(&self, id: &str) -> bool {
        self.resolve(id)
            .ok()
            .and_then(|id| self.record(&id))
            .is_some_and(|record| self.folder_in_scratch(Path::new(&record.cwd)))
    }

    /// Whether the folder `cwd` is one nobody chose as a place for work: in
    /// scratch, or a temporary folder outside any repository.
    pub fn folder_in_scratch(&self, cwd: impl AsRef<Path>) -> bool {
        self.groups()
            .is_some_and(|groups| groups.place(cwd.as_ref()).is_some())
    }

    /// Whether the session `id` is closed, or released to another client.
    pub fn is_closed(&self, id: &str) -> bool {
        self.resolve(id)
            .ok()
            .and_then(|id| self.record(&id))
            .is_none_or(|record| record.stopped || record.released)
    }

    /// Whether a worktree made for a move of the session `id` is yet to be
    /// taken back, or to be told of.
    pub(super) fn leaves_worktree(&self, id: &str) -> bool {
        self.plan(id).is_some_and(|plan| plan.made)
    }

    /// The sessions with a move to carry out.
    pub fn planned_moves(&self) -> io::Result<Vec<(String, PlannedMove)>> {
        let mut planned = Vec::new();
        for entry in std::fs::read_dir(&self.dir)? {
            let name = entry?.file_name();
            let Some(id) = name
                .to_str()
                .and_then(|name| name.strip_suffix(&format!(".{PLANNED}")))
            else {
                continue;
            };
            // One that does not read must not hold up the others.
            if let Some(plan) = self.plan(id) {
                planned.push((id.to_string(), plan));
            }
        }
        planned.sort_by(|a, b| a.0.cmp(&b.0));
        Ok(planned)
    }

    /// Carries out the move `plan` of the session `id` if its turn is over,
    /// asking the user first for one they have to allow, for as long as they
    /// take.
    /// The plan stays until [`Sessions::settle_move`], so that whoever tells
    /// the session of it can do so after a restart too.
    pub async fn carry_out_move(&self, id: &str, plan: &str) -> Result<Carried, String> {
        match self.carry_out(id, plan).await? {
            came @ (Carried::NotYet(_) | Carried::Moved { .. }) => Ok(came),
            came => self.end_move(id, plan, came).await,
        }
    }

    /// Ends the move `plan` of the session `id` as `came`, taking back a
    /// worktree made for it, and gives what the session is to be told.
    pub async fn end_move(&self, id: &str, plan: &str, came: Carried) -> Result<Carried, String> {
        let Some(mut plan) = self.plan(id).filter(|kept| kept.id == plan) else {
            return Ok(came);
        };
        let came = match (&plan.ended, plan.made) {
            (Some(ended), _) => ended.clone(),
            (None, false) => came,
            (None, true) => {
                let came = match (came, self.take_back(id, &plan).await) {
                    (Carried::Dropped, Some(note)) => Carried::LeftBehind { note },
                    (Carried::Failed { reason }, left) => Carried::Failed {
                        reason: with_note(reason, left),
                    },
                    (came, _) => came,
                };
                plan.ended = Some(came.clone());
                self.update_plan(id, &plan)?;
                came
            }
        };
        Ok(came)
    }

    async fn carry_out(&self, id: &str, plan: &str) -> Result<Carried, String> {
        let Some(mut plan) = self.plan(id).filter(|kept| kept.id == plan) else {
            return Ok(Carried::Dropped);
        };
        let Some(record) = self.record(id) else {
            return Ok(Carried::Dropped);
        };
        if plan.ended.is_none() && (record.stopped || record.released) {
            return Ok(Carried::Dropped);
        }
        if plan.to.worktree.is_none() && record.cwd == plan.to.cwd {
            return Ok(Carried::Moved { folder: record.cwd });
        }
        if let Some(ended) = plan.ended {
            return Ok(ended);
        }
        if record.cwd != plan.from {
            return Ok(Carried::Dropped);
        }
        // Waking it to ask would be for nothing.
        if self
            .stands(id, &record)
            .await
            .0
            .is_some_and(|activity| plan.cut_short(&activity))
        {
            return Ok(Carried::Dropped);
        }
        if plan.asks {
            if sleeping::retained(&self.dir, &record).is_some()
                && let Err(reason) = self.wake(id).await
            {
                return Ok(Carried::Failed { reason });
            }
            match self.ask_to_move(id, &plan).await? {
                None if self
                    .plan(id)
                    .is_some_and(|kept| kept.id == plan.id && !kept.asks) =>
                {
                    return Ok(Carried::NotYet(None));
                }
                None => return Ok(Carried::Dropped),
                Some(false) => {
                    return Ok(Carried::Failed {
                        reason: "the user declined it".into(),
                    });
                }
                Some(true) => {}
            }
            plan.asks = false;
            // Another was asked for meanwhile, which the user has yet to allow.
            if !self.update_plan(id, &plan)? {
                return Ok(Carried::Dropped);
            }
        }
        let (Some(activity), false) = self.stands(id, &record).await else {
            return Ok(Carried::NotYet(None));
        };
        if plan.cut_short(&activity) {
            return Ok(Carried::Dropped);
        }
        if !matches!(activity.state, SessionState::Idle | SessionState::Sleeping)
            || activity.ending == Some(adroit_protocol::sessions::TurnEnding::Asked)
        {
            return Ok(Carried::NotYet(None));
        }
        if plan.to.worktree.is_some() {
            let made = match self.folder_for(&plan.to).await {
                Ok(made) => made,
                Err(reason) => return Ok(Carried::Failed { reason }),
            };
            plan.receipt = self.worktrees.receipt(&made).await;
            plan.to = Destination {
                cwd: made,
                worktree: None,
                from: None,
            };
            plan.made = true;
            // Nothing else tells of the worktree unless the plan does.
            match self.update_plan(id, &plan) {
                Ok(true) => {}
                Ok(false) => {
                    return Ok(match self.take_back(id, &plan).await {
                        Some(note) => Carried::LeftBehind { note },
                        None => Carried::Dropped,
                    });
                }
                Err(reason) => {
                    let left = self.take_back(id, &plan).await;
                    return Err(with_note(reason, left));
                }
            }
        }
        match self.relocate(id, &plan.to.cwd, Some(&plan)).await {
            Ok(session) => Ok(Carried::Moved {
                folder: session.cwd,
            }),
            Err(Stays::Awake(reason)) => Ok(Carried::NotYet(Some(reason))),
            Err(Stays::Elsewhere) => Ok(Carried::Dropped),
            Err(Stays::Refused(reason)) => Ok(Carried::Failed { reason }),
        }
    }

    /// What the session `id` last did, and whether its host asks something or
    /// does not answer.
    async fn stands(&self, id: &str, record: &Record) -> (Option<SessionActivity>, bool) {
        let host = if sleeping::retained(&self.dir, record).is_some() {
            None
        } else {
            status(&self.socket(id)).await
        };
        match host {
            Some(host) => (host.activity, !host.answered || host.waiting),
            None => (self.last_activity(id), false),
        }
    }

    /// What the user chose; none when the question was withdrawn, as it is
    /// once another move takes the place of `plan`.
    async fn ask_to_move(&self, id: &str, plan: &PlannedMove) -> Result<Option<bool>, String> {
        let place = match &plan.to.worktree {
            Some(name) => format!("a new worktree {name} of {}", plan.to.cwd),
            None => plan.to.cwd.clone(),
        };
        let socket = self.socket(id);
        let asked = moving::ask_user(
            &socket,
            format!("Move this session to {place}?"),
            format!(
                "Its agent asks to leave {} and go on with this conversation there, under that folder's instructions and settings.",
                plan.from
            ),
        );
        tokio::select! {
            answer = asked => answer,
            () = self.gives_way(id, &plan.id) => Ok(None),
        }
    }

    /// Waits until the user is no longer to be asked for the move `plan` of
    /// the session `id`.
    async fn gives_way(&self, id: &str, plan: &str) {
        loop {
            let changed = self.plans.changed.notified();
            tokio::pin!(changed);
            changed.as_mut().enable();
            if self
                .plan(id)
                .is_none_or(|kept| kept.id != plan || !kept.asks)
            {
                return;
            }
            changed.await;
        }
    }

    /// Gives up the move `plan` of the session `id`. What it leaves behind is
    /// kept until the session is told of it.
    async fn drop_move(&self, id: &str, plan: &str) -> Result<(), String> {
        match self.end_move(id, plan, Carried::Dropped).await? {
            Carried::Dropped => self.settle_move(id, plan).await,
            _ => Ok(()),
        }
    }

    /// Forgets the move `plan` of the session `id`, once it was told of it.
    /// One asked for since stays.
    pub async fn settle_move(&self, id: &str, plan: &str) -> Result<(), String> {
        let _changing = self.changing_plans();
        if self.plan(id).is_some_and(|kept| kept.id == plan) {
            sleeping::remove(&self.dir, id, PLANNED).map_err(|error| error.to_string())?;
            self.plans.changed.notify_waiters();
        }
        Ok(())
    }

    /// Takes back the worktree made for `plan` of the session `id`, if one
    /// was, or says where it is left.
    async fn take_back(&self, id: &str, plan: &PlannedMove) -> Option<String> {
        if !plan.made {
            return None;
        }
        self.unmake(id, &plan.to.cwd, plan.receipt.as_ref()).await
    }

    /// Takes back the worktree made at `path` for the session `id`, or says
    /// where and why it is left: only one that is as it was made, and that
    /// nothing uses, holds nothing of anyone's.
    pub(super) async fn unmake(
        &self,
        id: &str,
        path: &str,
        receipt: Option<&serde_json::Value>,
    ) -> Option<String> {
        // No session starts in it while it goes.
        let why = match self.moves_lock(true).await {
            Ok(_alone) => match self.nothing_to_take_back(id, path).await {
                Ok(true) => return None,
                Ok(false) => match receipt {
                    Some(receipt) => self.worktrees.take_back(receipt).await,
                    None => self.worktrees.remove(path).await,
                }
                .err()?,
                Err(why) => why,
            },
            Err(why) => why,
        };
        Some(format!("the worktree made for it is left at {path}: {why}"))
    }

    /// Whether the folder `path` needs no one's care, as it is gone or the
    /// session `id` works in it. Anyone else who uses it is the error, as is
    /// not knowing.
    async fn nothing_to_take_back(&self, id: &str, path: &str) -> Result<bool, String> {
        let real = match std::fs::canonicalize(path) {
            Ok(real) => real,
            Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(true),
            Err(error) => return Err(format!("it cannot be read: {error}")),
        };
        let all = statuses(&self.dir)
            .await
            .map_err(|error| format!("the sessions cannot be read: {error}"))?;
        for (record, _) in &all {
            match std::fs::canonicalize(&record.cwd) {
                Ok(cwd) if cwd.starts_with(&real) && record.id == id => return Ok(true),
                Ok(cwd) if cwd.starts_with(&real) => {
                    return Err("another session worked in it".into());
                }
                Err(error) if error.kind() != io::ErrorKind::NotFound => {
                    return Err(format!("{} cannot be read: {error}", record.cwd));
                }
                _ => {}
            }
        }
        let folder = PathBuf::from(path);
        match tokio::task::spawn_blocking(move || adroit_processes::working_in(folder)).await {
            Ok(Ok(None)) => Ok(false),
            Ok(Ok(Some(name))) => Err(format!("{name} runs in it or has it open")),
            Ok(Err(error)) => Err(format!("what runs in it cannot be read: {error}")),
            Err(error) => Err(format!("what runs in it cannot be read: {error}")),
        }
    }

    fn changing_plans(&self) -> std::sync::MutexGuard<'_, ()> {
        self.plans
            .changing
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }

    /// Keeps `plan` as it is now, unless another took its place or it was
    /// forgotten; whether it is kept.
    fn update_plan(&self, id: &str, plan: &PlannedMove) -> Result<bool, String> {
        let _changing = self.changing_plans();
        if self.plan(id).is_none_or(|kept| kept.id != plan.id) {
            return Ok(false);
        }
        self.keep_plan(id, plan)?;
        Ok(true)
    }

    fn plan(&self, id: &str) -> Option<PlannedMove> {
        std::fs::read(self.dir.join(format!("{id}.{PLANNED}")))
            .ok()
            .and_then(|bytes| serde_json::from_slice::<PlannedMove>(&bytes).ok())
            .filter(|plan| plan.version == 1)
    }

    fn keep_plan(&self, id: &str, plan: &PlannedMove) -> Result<(), String> {
        write_record(&self.dir.join(format!("{id}.{PLANNED}")), plan)
            .map_err(|error| format!("the move could not be kept: {error}"))?;
        self.plans.changed.notify_waiters();
        Ok(())
    }

    fn known(&self, id: &str) -> Result<String, String> {
        let id = self.resolve(id)?;
        if !moving::plain(&id) || self.record(&id).is_none() {
            return Err(format!("there is no session {id}"));
        }
        Ok(id)
    }

    fn host_metadata(&self, id: &str) -> serde_json::Value {
        std::fs::read(self.dir.join(format!("{id}.host.json")))
            .ok()
            .and_then(|bytes| serde_json::from_slice(&bytes).ok())
            .unwrap_or_default()
    }

    fn last_activity(&self, id: &str) -> Option<SessionActivity> {
        serde_json::from_value(self.host_metadata(id)["activity"].clone()).ok()
    }

    /// What refuses the move whatever the session does just now.
    fn may_move(&self, id: &str, to: &Destination) -> Result<(), String> {
        let record = self.record(id).ok_or("its record could not be read")?;
        if to.from.is_some() && to.worktree.is_none() {
            return Err("a base revision needs a new worktree".into());
        }
        directory(&to.cwd)?;
        if to.worktree.is_none() && tidy(&to.cwd) == tidy(&record.cwd) {
            return Err(format!("it works in {} already", record.cwd));
        }
        if record.stopped || record.released {
            return Err("it is closed; continue it first".into());
        }
        let native = native::keeps_source(&self.dir, id).map_err(|error| error.to_string())?
            || sleeping::native(&self.dir, id)
                .map(|session| native::owned(&self.dir, &session))
                .transpose()
                .map_err(|error| error.to_string())?
                .unwrap_or(false);
        if native {
            return Err(
                "it goes on in its agent's own interface; bring it back to Adroit first".into(),
            );
        }
        if sleeping::retained(&self.dir, &record).is_some() {
            // Its next host tells whether it can, as it may be a newer one.
            return Ok(());
        }
        if !listens(&self.socket(id)) {
            return Err("it does not run; continue it first".into());
        }
        if record.pid.is_none() {
            return Err("it was started by an earlier version and cannot sleep".into());
        }
        if self.host_metadata(id)["initialized"]["_meta"]["acpAdapter"]["checkpointMove"] != 1 {
            return Err("its agent cannot take the conversation to another folder".into());
        }
        Ok(())
    }

    /// The folder of `to`, its worktree made.
    async fn folder_for(&self, to: &Destination) -> Result<String, String> {
        match &to.worktree {
            Some(name) => self.worktrees.create(&to.cwd, name, to.from.as_ref()).await,
            None => Ok(tidy(&to.cwd)),
        }
    }

    /// Has the session `id` go on in `folder`; for `plan`, only while that is
    /// planned and the session works where it was asked for.
    async fn relocate(
        &self,
        id: &str,
        folder: &str,
        plan: Option<&PlannedMove>,
    ) -> Result<Session, Stays> {
        let (sessions, id, folder) = (self.clone(), id.to_string(), folder.to_string());
        let plan = plan.cloned();
        // A client that leaves drops its waiter, never a session half moved.
        tokio::spawn(async move { sessions.relocate_inner(&id, &folder, plan.as_ref()).await })
            .await
            .map_err(|error| format!("the move failed: {error}"))?
    }

    /// Whether the move `plan` of the session `id` is not to be made anymore.
    fn called_off(&self, id: &str, plan: &PlannedMove) -> bool {
        self.plan(id).is_none_or(|kept| kept.id != plan.id)
            || self.record(id).is_none_or(|record| record.cwd != plan.from)
            || self
                .last_activity(id)
                .is_some_and(|activity| plan.cut_short(&activity))
    }

    async fn relocate_inner(
        &self,
        id: &str,
        folder: &str,
        plan: Option<&PlannedMove>,
    ) -> Result<Session, Stays> {
        let _changing = self.wake_lock(id).await?;
        self.recover_wake(id).await?;
        // The user may have moved it since, which only this lock rules out.
        if plan.is_some_and(|plan| self.called_off(id, plan)) {
            return Err(Stays::Elsewhere);
        }
        self.may_move(
            id,
            &Destination {
                cwd: folder.into(),
                worktree: None,
                from: None,
            },
        )?;
        // Held until it runs there, so its new folder is not deleted meanwhile.
        let _starting = self.moves_lock(false).await?;
        directory(folder)?;
        let old = self.record(id).ok_or("its record could not be read")?;
        let ran = sleeping::kept(&self.dir, &old).is_none();
        if ran {
            self.put_to_sleep(&old).await.map_err(Stays::Awake)?;
        } else {
            sleeping::wait_ended(&self.dir, &old).await?;
        }
        // Until it slept, the user and its agent could still call it off.
        if plan.is_some_and(|plan| self.called_off(id, plan)) {
            if ran && let Err(asleep) = self.wake_locked(id).await {
                return Err(asleep.reason.into());
            }
            return Err(Stays::Elsewhere);
        }
        let checkpointed = old.checkpoint_cwd.clone().unwrap_or(old.cwd.clone());
        let moved = Record {
            cwd: folder.into(),
            checkpoint_cwd: (checkpointed != folder).then_some(checkpointed),
            ..old.clone()
        };
        let path = self.dir.join(format!("{id}.json"));
        let there = match write_record(&path, &moved) {
            Ok(()) => self.wake_locked(id).await,
            Err(error) => Err(format!("its record could not be written: {error}").into()),
        };
        match there {
            Ok(session) => {
                self.remember(&moved, true);
                Ok(session)
            }
            Err(refusal) => {
                write_record(&path, &old).map_err(|error| {
                    format!(
                        "{}; it is asleep in {folder}, as its record could not be restored: {error}",
                        refusal.reason
                    )
                })?;
                if ran && let Err(asleep) = self.wake_locked(id).await {
                    return Err(format!(
                        "{}; it is asleep where it was: {}",
                        refusal.reason, asleep.reason
                    )
                    .into());
                }
                Err(Stays::Refused(refusal.reason))
            }
        }
    }
}

pub(super) fn with_note(reason: String, note: Option<String>) -> String {
    match note {
        Some(note) => format!("{reason}; {note}"),
        None => reason,
    }
}

fn tidy(path: &str) -> String {
    normalize(Path::new(path)).display().to_string()
}

#[cfg(test)]
mod tests {
    use super::super::tests::{Made, fake_host, parked, sessions, workspace};
    use super::*;

    fn to(cwd: &str) -> Destination {
        Destination {
            cwd: cwd.into(),
            worktree: None,
            from: None,
        }
    }

    fn folder(dir: &tempfile::TempDir, name: &str) -> String {
        let path = dir.path().canonicalize().unwrap().join(name);
        std::fs::create_dir(&path).unwrap();
        path.display().to_string()
    }

    fn args(sessions: &Sessions, id: &str) -> Vec<String> {
        let path = sessions.dir.join(format!("{id}.sock.args"));
        serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
    }

    fn argument(sessions: &Sessions, id: &str, name: &str) -> Option<String> {
        let args = args(sessions, id);
        let at = args.iter().position(|arg| arg == name)?;
        args.get(at + 1).cloned()
    }

    fn host_with(flags: &[&str]) -> Vec<String> {
        let mut host = fake_host();
        host.extend(flags.iter().map(|flag| flag.to_string()));
        host
    }

    async fn only(sessions: &Sessions) -> Session {
        let mut listed = sessions.list().await.unwrap();
        assert_eq!(listed.len(), 1);
        listed.pop().unwrap()
    }

    /// Has the session's host stand as `activity` where it is asked nothing.
    fn stands(sessions: &Sessions, id: &str, activity: serde_json::Value) {
        let path = sessions.dir.join(format!("{id}.host.json"));
        let mut metadata: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        metadata["activity"] = activity;
        std::fs::write(path, metadata.to_string()).unwrap();
    }

    #[tokio::test]
    async fn a_running_session_goes_on_in_the_other_folder_as_the_same_session() {
        let (sessions, dir) = sessions(fake_host());
        let cwd = workspace(&dir);
        let there = folder(&dir, "project");
        let started = sessions.start(&cwd, "claude", None).await.unwrap();
        sessions
            .rename(&started.id, "Planning", false)
            .await
            .unwrap();

        let moved = sessions
            .move_session(&started.id, &to(&there))
            .await
            .unwrap();

        assert_eq!(moved.cwd, there);
        let listed = only(&sessions).await;
        assert_eq!(
            (&listed.id, &listed.code, listed.title.as_deref()),
            (&started.id, &started.code, Some("Planning"))
        );
        assert_eq!(listed.cwd, there);
        assert!(listed.running);
        let told = |name| argument(&sessions, &started.id, name);
        assert_eq!(told("--cwd"), Some(there.clone()));
        assert_eq!(
            told("--resume"),
            Some(format!("agent-session-{}", started.id))
        );
        // The agent is told where the checkpoint it restores was taken.
        assert_eq!(told("--checkpoint-cwd"), Some(cwd));
        assert!(
            crate::folders::list(&sessions.dir)
                .unwrap()
                .iter()
                .any(|folder| folder.path == there)
        );
        sessions.close(&started.id).await.unwrap();
    }

    #[tokio::test]
    async fn a_checkpoint_taken_where_it_moved_to_is_restored_as_any_other() {
        let (sessions, dir) = sessions(fake_host());
        let there = folder(&dir, "project");
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        sessions
            .move_session(&started.id, &to(&there))
            .await
            .unwrap();

        sessions.sleep(&started.id).await.unwrap();
        sessions.wake(&started.id).await.unwrap();

        assert_eq!(argument(&sessions, &started.id, "--cwd"), Some(there));
        assert_eq!(argument(&sessions, &started.id, "--checkpoint-cwd"), None);
        sessions.close(&started.id).await.unwrap();
    }

    #[tokio::test]
    async fn a_sleeping_session_wakes_in_the_folder_it_is_moved_to() {
        let (sessions, dir) = sessions(fake_host());
        let there = folder(&dir, "project");
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        parked(&sessions, &started).await;

        sessions
            .move_session(&started.id, &to(&there))
            .await
            .unwrap();

        let listed = only(&sessions).await;
        assert_eq!(listed.cwd, there);
        assert!(listed.running);
        sessions.close(&started.id).await.unwrap();
    }

    #[tokio::test]
    async fn a_session_that_cannot_sleep_now_stays_and_says_why() {
        let (sessions, dir) = sessions(host_with(&["--refuse-sleep"]));
        let cwd = workspace(&dir);
        let there = folder(&dir, "project");
        let started = sessions.start(&cwd, "claude", None).await.unwrap();

        let refused = sessions
            .move_session(&started.id, &to(&there))
            .await
            .unwrap_err();

        assert!(refused.contains("its agent is working"), "{refused}");
        let listed = only(&sessions).await;
        assert_eq!(listed.cwd, cwd);
        assert!(listed.running);
        sessions.close(&started.id).await.unwrap();
    }

    #[tokio::test]
    async fn a_session_whose_agent_does_not_go_on_there_runs_on_where_it_was() {
        let (sessions, dir) = sessions(host_with(&["--refuse-move"]));
        let cwd = workspace(&dir);
        let there = folder(&dir, "project");
        let started = sessions.start(&cwd, "claude", None).await.unwrap();

        let refused = sessions
            .move_session(&started.id, &to(&there))
            .await
            .unwrap_err();

        assert!(refused.contains("the saved model"), "{refused}");
        let listed = only(&sessions).await;
        assert_eq!(listed.cwd, cwd);
        assert!(listed.running);
        assert_eq!(argument(&sessions, &started.id, "--checkpoint-cwd"), None);
        sessions.close(&started.id).await.unwrap();
    }

    #[tokio::test]
    async fn a_session_closed_after_a_move_is_continued_where_it_moved_to() {
        let (sessions, dir) = sessions(fake_host());
        let there = folder(&dir, "project");
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        sessions
            .move_session(&started.id, &to(&there))
            .await
            .unwrap();
        let conversation = argument(&sessions, &started.id, "--resume");
        sessions.close(&started.id).await.unwrap();

        let continued = sessions
            .resume(&started.id, &[])
            .await
            .map_err(String::from)
            .unwrap();

        assert_eq!(continued.cwd, there);
        assert_eq!(
            argument(&sessions, &continued.id, "--cwd"),
            Some(there.clone())
        );
        assert!(conversation.is_some());
        assert_eq!(argument(&sessions, &continued.id, "--resume"), conversation);
        assert_eq!(argument(&sessions, &continued.id, "--checkpoint-cwd"), None);
        sessions.close(&continued.id).await.unwrap();
    }

    #[tokio::test]
    async fn a_sleeping_session_whose_agent_does_not_go_on_there_sleeps_on_where_it_was() {
        let (sessions, dir) = sessions(host_with(&["--refuse-move"]));
        let cwd = workspace(&dir);
        let started = sessions.start(&cwd, "claude", None).await.unwrap();
        parked(&sessions, &started).await;

        let there = to(&folder(&dir, "project"));
        assert!(sessions.move_session(&started.id, &there).await.is_err());

        let listed = only(&sessions).await;
        assert_eq!(listed.cwd, cwd);
        assert_eq!(listed.state, Some(SessionState::Sleeping));
        sessions.wake(&started.id).await.unwrap();
        sessions.close(&started.id).await.unwrap();
    }

    #[tokio::test]
    async fn an_agent_known_to_be_bound_to_its_folder_is_not_disturbed() {
        let (sessions, dir) = sessions(host_with(&["--bound-to-folder"]));
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        let host = sessions.record(&started.id).unwrap().host_instance;

        let there = to(&folder(&dir, "project"));
        let refused = sessions
            .move_session(&started.id, &there)
            .await
            .unwrap_err();

        assert!(refused.contains("another folder"), "{refused}");
        assert_eq!(sessions.record(&started.id).unwrap().host_instance, host);
        sessions.close(&started.id).await.unwrap();
    }

    #[tokio::test]
    async fn a_move_to_nowhere_new_or_of_a_closed_session_is_refused() {
        let (sessions, dir) = sessions(fake_host());
        let cwd = workspace(&dir);
        let there = folder(&dir, "project");
        let started = sessions.start(&cwd, "claude", None).await.unwrap();
        for nowhere in [
            format!("{cwd}/."),
            format!("{there}/gone"),
            "project".into(),
        ] {
            assert!(
                sessions
                    .move_session(&started.id, &to(&nowhere))
                    .await
                    .is_err(),
                "{nowhere}"
            );
        }
        sessions.close(&started.id).await.unwrap();
        assert!(
            sessions
                .move_session(&started.id, &to(&there))
                .await
                .is_err()
        );
        assert_eq!(only(&sessions).await.cwd, cwd);
    }

    #[tokio::test]
    async fn a_session_moves_to_a_new_worktree_which_is_taken_back_when_it_does_not() {
        for (flags, moves) in [(&[][..], true), (&["--refuse-move"][..], false)] {
            let (mut sessions, dir) = sessions(host_with(flags));
            let made = Arc::new(Made::default());
            sessions.worktrees = made.clone();
            let cwd = workspace(&dir);
            let project = folder(&dir, "project");
            let started = sessions.start(&cwd, "claude", None).await.unwrap();

            let moved = sessions
                .move_session(
                    &started.id,
                    &Destination {
                        cwd: project.clone(),
                        worktree: Some("fix".into()),
                        from: Some(Fetched::Revision {
                            revision: "main".into(),
                        }),
                    },
                )
                .await;

            let worktree = format!("{project}-fix@main");
            assert_eq!(moved.is_ok(), moves);
            assert_eq!(
                only(&sessions).await.cwd,
                if moves { worktree.clone() } else { cwd }
            );
            let removed: &[String] = if moves { &[] } else { &[worktree] };
            assert_eq!(*made.removed.lock().unwrap(), removed);
            sessions.close(&started.id).await.unwrap();
        }
    }

    fn plan_of(sessions: &Sessions) -> String {
        sessions.planned_moves().unwrap().pop().unwrap().1.id
    }

    #[tokio::test]
    async fn a_move_the_user_has_to_allow_goes_no_further_until_they_do() {
        for (says, expected, stays_planned) in [
            ("allow", Carried::NotYet(None), true),
            (
                "reject",
                Carried::Failed {
                    reason: "the user declined it".into(),
                },
                false,
            ),
            ("nothing", Carried::Dropped, false),
        ] {
            let (sessions, dir) = sessions(host_with(&["--user-says", says]));
            let started = sessions
                .start(&workspace(&dir), "claude", None)
                .await
                .unwrap();
            sessions
                .plan_move(&started.id, to(&folder(&dir, "project")), true)
                .await
                .unwrap();

            let carried = sessions
                .carry_out_move(&started.id, &plan_of(&sessions))
                .await
                .unwrap();

            // Once allowed, the turn under way still has to be over.
            assert_eq!(carried, expected);
            let kept = sessions.planned_moves().unwrap().pop().unwrap().1;
            assert_eq!(kept.asks, !stays_planned);
            sessions.close(&started.id).await.unwrap();
        }
    }

    /// A sleeping session with a move planned to a new folder, which it gives.
    async fn planned(activity: serde_json::Value) -> (Sessions, tempfile::TempDir, String, String) {
        let (sessions, dir) = sessions(fake_host());
        let there = folder(&dir, "project");
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        sessions
            .plan_move(&started.id, to(&there), false)
            .await
            .unwrap();
        parked(&sessions, &started).await;
        stands(&sessions, &started.id, activity);
        (sessions, dir, started.id, there)
    }

    #[tokio::test]
    async fn a_move_its_agent_asked_for_is_carried_out_once_and_kept_until_it_is_told() {
        let (sessions, _dir, id, there) =
            planned(serde_json::json!({"state": "idle", "completed": 4})).await;
        let moved = Carried::Moved {
            folder: there.clone(),
        };
        let kept = sessions.planned_moves().unwrap();
        assert_eq!(kept.len(), 1);
        let plan = &kept[0].1.id;
        assert_eq!(sessions.carry_out_move(&id, plan).await.unwrap(), moved);
        let host = sessions.record(&id).unwrap().host_instance;
        // As after a restart before the session was told.
        assert_eq!(sessions.carry_out_move(&id, plan).await.unwrap(), moved);
        assert_eq!(sessions.record(&id).unwrap().host_instance, host);

        sessions.settle_move(&id, "another").await.unwrap();
        assert_eq!(sessions.planned_moves().unwrap().len(), 1);
        sessions.settle_move(&id, plan).await.unwrap();

        assert!(sessions.planned_moves().unwrap().is_empty());
        assert_eq!(only(&sessions).await.cwd, there);
        sessions.close(&id).await.unwrap();
    }

    #[tokio::test]
    async fn a_planned_move_waits_while_the_user_is_asked_and_goes_when_they_cut_the_turn_short() {
        for (activity, expected) in [
            (
                serde_json::json!({"state": "idle", "completed": 4, "ending": "asked"}),
                Carried::NotYet(None),
            ),
            (
                serde_json::json!({"state": "failed", "completed": 4}),
                Carried::NotYet(None),
            ),
            (
                serde_json::json!({"state": "idle", "completed": 4, "cancelled": u64::MAX}),
                Carried::Dropped,
            ),
            // The turn after the one cut short is over too.
            (
                serde_json::json!({"state": "idle", "completed": 9, "ending": "finished", "cancelled": u64::MAX}),
                Carried::Dropped,
            ),
        ] {
            let (sessions, _dir, id, there) = planned(activity).await;
            let plan = plan_of(&sessions);
            assert_eq!(sessions.carry_out_move(&id, &plan).await.unwrap(), expected);
            assert_ne!(only(&sessions).await.cwd, there);
        }
    }

    #[tokio::test]
    async fn a_move_the_user_makes_takes_the_place_of_the_one_the_agent_planned() {
        let (sessions, dir, id, _) =
            planned(serde_json::json!({"state": "idle", "completed": 4})).await;
        let elsewhere = folder(&dir, "elsewhere");

        sessions.move_session(&id, &to(&elsewhere)).await.unwrap();

        assert!(sessions.planned_moves().unwrap().is_empty());
        sessions.close(&id).await.unwrap();
    }

    #[tokio::test]
    async fn a_session_the_user_moved_where_its_agent_asked_to_go_is_still_told_of_it() {
        let (sessions, _dir, id, there) =
            planned(serde_json::json!({"state": "idle", "completed": 4})).await;
        let plan = plan_of(&sessions);

        sessions.move_session(&id, &to(&there)).await.unwrap();

        assert_eq!(
            sessions.carry_out_move(&id, &plan).await.unwrap(),
            Carried::Moved { folder: there }
        );
        sessions.close(&id).await.unwrap();
    }

    #[tokio::test]
    async fn a_planned_move_never_leaves_another_folder_than_it_was_asked_for_in() {
        let (sessions, dir, id, there) =
            planned(serde_json::json!({"state": "idle", "completed": 4})).await;
        let plan = sessions.planned_moves().unwrap().pop().unwrap().1;
        let elsewhere = folder(&dir, "elsewhere");
        sessions.move_session(&id, &to(&elsewhere)).await.unwrap();
        parked(&sessions, &only(&sessions).await).await;
        stands(
            &sessions,
            &id,
            serde_json::json!({"state": "idle", "completed": 4}),
        );
        sessions.keep_plan(&id, &plan).unwrap();

        assert_eq!(
            sessions.carry_out_move(&id, &plan.id).await.unwrap(),
            Carried::Dropped
        );
        let at = only(&sessions).await.cwd;
        assert_eq!(at, elsewhere);
        assert_ne!(at, there);
    }

    #[tokio::test]
    async fn the_question_of_a_move_another_takes_the_place_of_is_withdrawn() {
        let (sessions, dir) = sessions(host_with(&["--user-says", "later"]));
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        sessions
            .plan_move(&started.id, to(&folder(&dir, "first")), true)
            .await
            .unwrap();
        let asking = tokio::spawn({
            let (sessions, id, plan) = (sessions.clone(), started.id.clone(), plan_of(&sessions));
            async move { sessions.carry_out_move(&id, &plan).await }
        });
        let asked = sessions.dir.join(format!("{}.sock.asked", started.id));
        tokio::time::timeout(Duration::from_secs(10), async {
            while !asked.exists() {
                tokio::time::sleep(Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap();

        sessions
            .plan_move(&started.id, to(&folder(&dir, "second")), true)
            .await
            .unwrap();

        let carried = tokio::time::timeout(Duration::from_secs(10), asking)
            .await
            .expect("the first question is still open");
        assert_eq!(carried.unwrap().unwrap(), Carried::Dropped);
        assert_eq!(sessions.planned_moves().unwrap().len(), 1);
        sessions.close(&started.id).await.unwrap();
    }

    #[tokio::test]
    async fn the_user_is_asked_again_when_their_own_move_does_not_come_about() {
        let (sessions, dir) = sessions(host_with(&["--refuse-sleep"]));
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        let asked = to(&folder(&dir, "project"));
        sessions
            .plan_move(&started.id, asked.clone(), true)
            .await
            .unwrap();
        let before = plan_of(&sessions);

        let other = to(&folder(&dir, "other"));
        assert!(sessions.move_session(&started.id, &other).await.is_err());

        let kept = sessions.planned_moves().unwrap().pop().unwrap().1;
        assert_eq!((kept.to, kept.asks), (asked, true));
        // Whoever still looks after the withdrawn one must not settle this.
        assert_ne!(kept.id, before);
        sessions.close(&started.id).await.unwrap();
    }

    #[tokio::test]
    async fn a_session_that_fell_asleep_is_woken_to_ask_the_user() {
        let (sessions, dir) = sessions(host_with(&["--user-says", "allow"]));
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        sessions
            .plan_move(&started.id, to(&folder(&dir, "project")), true)
            .await
            .unwrap();
        parked(&sessions, &started).await;

        let plan = plan_of(&sessions);
        sessions.carry_out_move(&started.id, &plan).await.unwrap();

        assert!(!sessions.planned_moves().unwrap().pop().unwrap().1.asks);
        sessions.close(&started.id).await.unwrap();
    }

    #[tokio::test]
    async fn a_move_to_allow_of_a_turn_cut_short_is_dropped_without_asking() {
        let (sessions, dir) = sessions(host_with(&["--user-says", "allow"]));
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        sessions
            .plan_move(&started.id, to(&folder(&dir, "project")), true)
            .await
            .unwrap();
        parked(&sessions, &started).await;
        stands(
            &sessions,
            &started.id,
            serde_json::json!({"state": "idle", "completed": 4, "cancelled": u64::MAX}),
        );

        let plan = plan_of(&sessions);
        assert_eq!(
            sessions.carry_out_move(&started.id, &plan).await.unwrap(),
            Carried::Dropped
        );
        assert_eq!(only(&sessions).await.state, Some(SessionState::Sleeping));
    }

    fn fix_in(project: &str) -> Destination {
        Destination {
            cwd: project.into(),
            worktree: Some("fix".into()),
            from: None,
        }
    }

    #[tokio::test]
    async fn a_move_planned_while_the_worktree_of_another_is_made_takes_its_place() {
        let (mut sessions, dir) = sessions(fake_host());
        let held = Arc::new(Made {
            held: Some(Default::default()),
            ..Made::default()
        });
        sessions.worktrees = held.clone();
        let cwd = workspace(&dir);
        let project = folder(&dir, "project");
        let second = folder(&dir, "second");
        let started = sessions.start(&cwd, "claude", None).await.unwrap();
        sessions
            .plan_move(&started.id, fix_in(&project), false)
            .await
            .unwrap();
        // Read as the turn is over, while the host still runs.
        let first = plan_of(&sessions);
        parked(&sessions, &started).await;
        stands(
            &sessions,
            &started.id,
            serde_json::json!({"state": "idle", "completed": 4}),
        );
        let carrying = tokio::spawn({
            let (sessions, id) = (sessions.clone(), started.id.clone());
            async move { sessions.carry_out_move(&id, &first).await }
        });
        let making = held.held.as_ref().unwrap();
        making.begun.notified().await;

        sessions
            .plan_move(&started.id, to(&second), false)
            .await
            .unwrap();
        making.ends.notify_one();

        assert_eq!(carrying.await.unwrap().unwrap(), Carried::Dropped);
        assert_eq!(*held.removed.lock().unwrap(), [format!("{project}-fix")]);
        let kept = sessions.planned_moves().unwrap().pop().unwrap().1;
        assert_eq!(kept.to, to(&second));
        assert_eq!(only(&sessions).await.cwd, cwd);
    }

    /// A move its agent planned, cut short once the worktree for it was made.
    async fn cut_short_with_worktree(
        flags: &[&str],
    ) -> (Sessions, tempfile::TempDir, Session, String, String) {
        let (sessions, dir) = sessions(host_with(flags));
        let project = folder(&dir, "project");
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        sessions
            .plan_move(&started.id, fix_in(&project), false)
            .await
            .unwrap();
        parked(&sessions, &started).await;
        stands(
            &sessions,
            &started.id,
            serde_json::json!({"state": "idle", "completed": 4}),
        );
        let worktree = folder(&dir, "project-fix");
        let plan = PlannedMove {
            to: to(&worktree),
            made: true,
            receipt: Some(worktree.clone().into()),
            ..sessions.plan(&started.id).unwrap()
        };
        assert!(sessions.update_plan(&started.id, &plan).unwrap());
        (sessions, dir, started, plan.id, worktree)
    }

    #[tokio::test]
    async fn the_worktree_of_a_failed_move_is_taken_back_past_a_restart_and_by_the_next_move() {
        for replaced in [false, true] {
            let (mut sessions, dir, started, plan, worktree) =
                cut_short_with_worktree(&["--refuse-move"]).await;
            // Another server knows only what was kept.
            let after = Arc::new(Made::default());
            sessions.worktrees = after.clone();

            if replaced {
                let second = folder(&dir, "second");
                let left = sessions
                    .plan_move(&started.id, to(&second), false)
                    .await
                    .unwrap();
                assert_eq!(left, None);
            } else {
                let carried = sessions.carry_out_move(&started.id, &plan).await.unwrap();
                let Carried::Failed { reason } = carried else {
                    panic!("{carried:?}");
                };
                assert!(!reason.contains(&worktree), "{reason}");
            }

            assert_eq!(*after.removed.lock().unwrap(), [worktree]);
        }
    }

    #[tokio::test]
    async fn a_worktree_changed_or_used_since_it_was_made_stays_and_its_place_is_told() {
        for changed in [true, false] {
            for way in ["fails", "is replaced", "is made elsewhere by the user"] {
                let flags: &[&str] = if way == "fails" {
                    &["--refuse-move"]
                } else {
                    &[]
                };
                let (mut sessions, dir, started, plan, worktree) =
                    cut_short_with_worktree(flags).await;
                let made = Arc::new(Made {
                    changed,
                    ..Made::default()
                });
                sessions.worktrees = made.clone();
                let mut terminal = std::process::Command::new("sleep")
                    .arg("60")
                    .current_dir(if changed {
                        dir.path()
                    } else {
                        Path::new(&worktree)
                    })
                    .spawn()
                    .unwrap();
                let second = to(&folder(&dir, "second"));

                let told = match way {
                    "fails" => match sessions.carry_out_move(&started.id, &plan).await.unwrap() {
                        Carried::Failed { reason } => reason,
                        other => panic!("{other:?}"),
                    },
                    "is replaced" => sessions
                        .plan_move(&started.id, second, false)
                        .await
                        .unwrap()
                        .unwrap(),
                    _ => {
                        sessions.move_session(&started.id, &second).await.unwrap();
                        match sessions.carry_out_move(&started.id, &plan).await.unwrap() {
                            Carried::LeftBehind { note } => note,
                            other => panic!("{other:?}"),
                        }
                    }
                };
                terminal.kill().unwrap();
                terminal.wait().unwrap();

                let why = if changed { "changed" } else { "sleep" };
                assert!(
                    told.contains(&worktree) && told.contains(why),
                    "{way}: {told}"
                );
                assert!(made.removed.lock().unwrap().is_empty(), "{way}");
                assert!(Path::new(&worktree).is_dir());
                if way == "is made elsewhere by the user" {
                    sessions.close(&started.id).await.unwrap();
                }
            }
        }
    }

    #[tokio::test]
    async fn what_came_of_a_failed_move_is_told_the_same_until_it_is_settled() {
        let (mut sessions, _dir, started, plan, _) =
            cut_short_with_worktree(&["--refuse-move"]).await;
        sessions.worktrees = Arc::new(Made::default());

        let first = sessions.carry_out_move(&started.id, &plan).await.unwrap();
        let again = sessions.carry_out_move(&started.id, &plan).await.unwrap();

        assert!(matches!(first, Carried::Failed { .. }), "{first:?}");
        assert_eq!(first, again);
        sessions.settle_move(&started.id, &plan).await.unwrap();
        assert!(sessions.planned_moves().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_worktree_left_by_a_move_of_a_session_closed_meanwhile_is_told_of_all_the_same() {
        let (mut sessions, _dir, started, plan, worktree) = cut_short_with_worktree(&[]).await;
        sessions.worktrees = Arc::new(Made {
            changed: true,
            ..Made::default()
        });
        sessions.close(&started.id).await.unwrap();

        for _ in 0..2 {
            let carried = sessions.carry_out_move(&started.id, &plan).await.unwrap();
            let Carried::LeftBehind { note } = carried else {
                panic!("{carried:?}");
            };
            assert!(note.contains(&worktree), "{note}");
        }
        // Only this tells of the worktree still.
        assert!(sessions.forget_ended(&started.id, &[]).await.is_err());
        sessions.settle_move(&started.id, &plan).await.unwrap();
        sessions.forget_ended(&started.id, &[]).await.unwrap();
    }

    #[tokio::test]
    async fn the_user_is_told_where_a_worktree_their_own_failed_move_leaves_is() {
        let (mut sessions, dir) = sessions(host_with(&["--refuse-move"]));
        sessions.worktrees = Arc::new(Made {
            changed: true,
            ..Made::default()
        });
        let project = folder(&dir, "project");
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();

        let refused = sessions
            .move_session(&started.id, &fix_in(&project))
            .await
            .unwrap_err();

        assert!(refused.contains("the saved model"), "{refused}");
        assert!(refused.contains(&format!("{project}-fix")), "{refused}");
        sessions.close(&started.id).await.unwrap();
    }

    #[tokio::test]
    async fn a_planned_move_called_off_while_it_waits_to_start_leaves_the_session_where_it_is() {
        for replaced in [false, true] {
            let (sessions, dir, id, there) =
                planned(serde_json::json!({"state": "idle", "completed": 4})).await;
            let plan = plan_of(&sessions);
            let second = folder(&dir, "second");
            // As while a worktree is deleted.
            let deleting = sessions.moves_lock(true).await.unwrap();
            let carrying = tokio::spawn({
                let (sessions, id) = (sessions.clone(), id.clone());
                async move { sessions.carry_out_move(&id, &plan).await }
            });
            // Long enough for it to come as far as it can.
            tokio::time::sleep(Duration::from_millis(300)).await;
            assert!(!carrying.is_finished());

            if replaced {
                sessions.plan_move(&id, to(&second), false).await.unwrap();
            } else {
                stands(
                    &sessions,
                    &id,
                    serde_json::json!({"state": "idle", "completed": 9, "cancelled": u64::MAX}),
                );
            }
            drop(deleting);

            assert_eq!(carrying.await.unwrap().unwrap(), Carried::Dropped);
            let at = only(&sessions).await;
            assert_ne!(at.cwd, there);
            assert_eq!(at.state, Some(SessionState::Sleeping));
        }
    }

    #[tokio::test]
    async fn a_worktree_another_session_worked_in_meanwhile_is_not_taken_back() {
        for (closed, linked) in [(false, false), (true, false), (false, true)] {
            let (mut sessions, dir, started, plan, worktree) =
                cut_short_with_worktree(&["--refuse-move"]).await;
            let made = Arc::new(Made::default());
            sessions.worktrees = made.clone();
            let there = if linked {
                let link = dir.path().join("link");
                std::os::unix::fs::symlink(&worktree, &link).unwrap();
                link.display().to_string()
            } else {
                worktree.clone()
            };
            let other = sessions.start(&there, "claude", None).await.unwrap();
            if closed {
                sessions.close(&other.id).await.unwrap();
            }

            let carried = sessions.carry_out_move(&started.id, &plan).await.unwrap();

            let Carried::Failed { reason } = carried else {
                panic!("{carried:?}");
            };
            assert!(reason.contains(&worktree), "{reason}");
            assert!(
                made.removed.lock().unwrap().is_empty(),
                "closed: {closed}, linked: {linked}"
            );
            if !closed {
                sessions.close(&other.id).await.unwrap();
            }
        }
    }

    #[tokio::test]
    async fn a_turn_cut_short_before_the_agent_asked_does_not_hold_its_move_back() {
        let (sessions, _dir, id, there) = planned(
            serde_json::json!({"state": "idle", "completed": 9, "ending": "finished", "cancelled": 1}),
        )
        .await;
        let plan = plan_of(&sessions);
        assert_eq!(
            sessions.carry_out_move(&id, &plan).await.unwrap(),
            Carried::Moved { folder: there }
        );
        sessions.close(&id).await.unwrap();
    }

    #[tokio::test]
    async fn a_planned_move_that_fails_takes_back_the_worktree_made_for_it() {
        let (mut sessions, dir) = sessions(host_with(&["--refuse-move"]));
        let made = Arc::new(Made::default());
        sessions.worktrees = made.clone();
        let project = folder(&dir, "project");
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        sessions
            .plan_move(
                &started.id,
                Destination {
                    cwd: project.clone(),
                    worktree: Some("fix".into()),
                    from: None,
                },
                false,
            )
            .await
            .unwrap();
        parked(&sessions, &started).await;
        stands(
            &sessions,
            &started.id,
            serde_json::json!({"state": "idle", "completed": 4}),
        );

        let plan = plan_of(&sessions);
        let carried = sessions.carry_out_move(&started.id, &plan).await.unwrap();
        assert!(matches!(carried, Carried::Failed { .. }), "{carried:?}");
        sessions.settle_move(&started.id, &plan).await.unwrap();

        assert_eq!(*made.removed.lock().unwrap(), [format!("{project}-fix")]);
        sessions.forget(&started.id);
    }

    #[tokio::test]
    async fn a_planned_move_of_a_session_closed_meanwhile_is_dropped() {
        let (sessions, dir) = sessions(fake_host());
        let started = sessions
            .start(&workspace(&dir), "claude", None)
            .await
            .unwrap();
        sessions
            .plan_move(&started.id, to(&folder(&dir, "project")), false)
            .await
            .unwrap();
        let plan = plan_of(&sessions);
        sessions.close(&started.id).await.unwrap();
        assert_eq!(
            sessions.carry_out_move(&started.id, &plan).await.unwrap(),
            Carried::Dropped
        );
    }
}
