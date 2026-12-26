//! A task plan and its revisions, independent of any agent's own plan format.

use std::collections::{BTreeMap, BTreeSet};

use adroit_protocol::timeline::{Entry, Op, Progress, Revision, Status, Task, Tree};
use serde::{Deserialize, Serialize};

// Each child adds an object and an array to the wire. Leave room for the
// envelope and task fields under ordinary JSON decoders' recursion limit.
const MAX_DEPTH: usize = 48;

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct Timeline {
    tasks: Vec<Task>,
    revisions: Vec<Revision>,
    completed: BTreeMap<String, u64>,
}

impl Timeline {
    pub fn is_empty(&self) -> bool {
        self.tasks.is_empty()
    }

    /// Whether every goal is completed; so too without any.
    pub fn is_finished(&self) -> bool {
        self.tasks
            .iter()
            .filter(|task| task.parent.is_none())
            .all(|goal| self.completed.contains_key(&goal.id))
    }

    pub fn replay(entries: &[Entry]) -> Self {
        let mut timeline = Self::default();
        for entry in entries {
            timeline.apply(entry);
        }
        timeline
    }

    /// Invalid neighbors are reported without undoing valid earlier operations.
    pub fn apply(&mut self, entry: &Entry) -> Vec<String> {
        entry
            .ops
            .iter()
            .filter_map(|op| match self.change(entry.at_ms, op) {
                Ok(()) => {
                    self.refresh_completed(entry.at_ms);
                    None
                }
                Err(reason) => Some(format!("{}: {reason}", op.id())),
            })
            .collect()
    }

    fn refresh_completed(&mut self, at_ms: u64) {
        fn leaves_done<'a>(
            task: &'a Task,
            children: &BTreeMap<Option<&'a str>, Vec<&'a Task>>,
            memo: &mut BTreeMap<&'a str, bool>,
        ) -> bool {
            if let Some(done) = memo.get(task.id.as_str()) {
                return *done;
            }
            let steps = children
                .get(&Some(task.id.as_str()))
                .map(Vec::as_slice)
                .unwrap_or_default();
            let done = if steps.is_empty() {
                task.status == Status::Completed
            } else {
                steps.iter().all(|task| leaves_done(task, children, memo))
            };
            memo.insert(&task.id, done);
            done
        }
        let children = self.children();
        let mut memo = BTreeMap::new();
        let done: BTreeSet<String> = self
            .tasks
            .iter()
            .filter(|task| {
                task.status == Status::Completed || leaves_done(task, &children, &mut memo)
            })
            .map(|task| task.id.clone())
            .collect();
        self.completed.retain(|id, _| done.contains(id));
        for id in done {
            self.completed.entry(id).or_insert(at_ms);
        }
    }

    fn change(&mut self, at_ms: u64, op: &Op) -> Result<(), String> {
        let position = self.tasks.iter().position(|task| task.id == op.id());
        let before = self.progress(op.id()).completed;
        let (position, from, description, note) = match op {
            Op::Add {
                id,
                parent,
                title,
                status,
                weight,
                description,
                note,
            } => {
                if position.is_some() {
                    return Err("already exists".into());
                }
                fields(id, Some(title), *weight, description, note)?;
                if self.tasks.len() >= 4096 {
                    return Err("the timeline already has 4096 tasks".into());
                }
                let mut ancestor = parent.as_deref();
                let mut depth = 0;
                while let Some(id) = ancestor {
                    let task = self
                        .tasks
                        .iter()
                        .find(|task| task.id == id)
                        .ok_or("the parent does not exist")?;
                    depth += 1;
                    if depth >= MAX_DEPTH {
                        return Err("the task tree is too deep".into());
                    }
                    ancestor = task.parent.as_deref();
                }
                self.tasks.push(Task {
                    id: id.clone(),
                    parent: parent.clone(),
                    title: title.clone(),
                    status: status.unwrap_or_default(),
                    weight: weight.unwrap_or(1.0),
                    description: description.clone(),
                    note: note.clone(),
                });
                (self.tasks.len() - 1, None, description, note)
            }
            Op::Update {
                id,
                title,
                status,
                weight,
                description,
                note,
            } => {
                let position = position.ok_or("no such task")?;
                fields(id, title.as_deref(), *weight, description, note)?;
                let task = &mut self.tasks[position];
                let from = task.status;
                if let Some(title) = title {
                    task.title = title.clone();
                }
                if let Some(status) = status {
                    task.status = *status;
                }
                if let Some(weight) = weight {
                    task.weight = *weight;
                }
                if let Some(description) = description {
                    task.description = Some(description.clone());
                }
                if let Some(note) = note {
                    task.note = Some(note.clone());
                }
                (position, Some(from), description, note)
            }
            Op::Remove { id } => {
                position.ok_or("no such task")?;
                let mut gone = BTreeSet::from([id.as_str()]);
                loop {
                    let before = gone.len();
                    for task in &self.tasks {
                        if task
                            .parent
                            .as_deref()
                            .is_some_and(|parent| gone.contains(parent))
                        {
                            gone.insert(&task.id);
                        }
                    }
                    if before == gone.len() {
                        break;
                    }
                }
                let gone: BTreeSet<String> = gone.into_iter().map(str::to_string).collect();
                self.tasks.retain(|task| !gone.contains(&task.id));
                self.revisions
                    .retain(|revision| !gone.contains(&revision.task));
                return Ok(());
            }
        };
        let task = &self.tasks[position];
        self.revisions.push(Revision {
            at_ms,
            task: task.id.clone(),
            title: task.title.clone(),
            from,
            to: task.status,
            weight: task.weight,
            description: description.clone(),
            note: note.clone(),
            before,
            after: self.progress(&task.id).completed,
        });
        Ok(())
    }

    fn children(&self) -> BTreeMap<Option<&str>, Vec<&Task>> {
        let mut children: BTreeMap<Option<&str>, Vec<&Task>> = BTreeMap::new();
        for task in &self.tasks {
            children
                .entry(task.parent.as_deref())
                .or_default()
                .push(task);
        }
        children
    }

    fn progress(&self, id: &str) -> Progress {
        let Some(task) = self.tasks.iter().find(|task| task.id == id) else {
            return Progress::default();
        };
        fn of(task: &Task, children: &BTreeMap<Option<&str>, Vec<&Task>>) -> Progress {
            let steps = children
                .get(&Some(task.id.as_str()))
                .map(Vec::as_slice)
                .unwrap_or_default();
            if task.status == Status::Completed || steps.is_empty() {
                return whole(task.status);
            }
            weighted(steps.iter().map(|task| (task.weight, of(task, children))))
        }
        of(task, &self.children())
    }

    pub fn trees(&self) -> Vec<Tree> {
        let children = self.children();
        let mut history: BTreeMap<&str, Vec<&Revision>> = BTreeMap::new();
        for revision in &self.revisions {
            history.entry(&revision.task).or_default().push(revision);
        }
        children
            .get(&None)
            .into_iter()
            .flatten()
            .map(|task| tree(task, &children, &history, &self.completed).0)
            .collect()
    }
}

fn fields(
    id: &str,
    title: Option<&str>,
    weight: Option<f64>,
    description: &Option<String>,
    note: &Option<String>,
) -> Result<(), String> {
    if id.is_empty() || id.len() > 128 {
        return Err("a task needs an id within 128 bytes".into());
    }
    if title.is_some_and(|title| title.trim().is_empty() || title.len() > 2048) {
        return Err("a task needs a title within 2048 bytes".into());
    }
    if weight.is_some_and(|weight| !weight.is_finite() || weight <= 0.0) {
        return Err("weight must be finite and positive".into());
    }
    if [description, note]
        .into_iter()
        .any(|value| value.as_ref().is_some_and(|value| value.len() > 65536))
    {
        return Err("a description or note must fit within 64 KiB".into());
    }
    Ok(())
}

fn whole(status: Status) -> Progress {
    let mut progress = Progress::default();
    match status {
        Status::Pending => progress.pending = 1.0,
        Status::InProgress => progress.in_progress = 1.0,
        Status::Completed => progress.completed = 1.0,
        Status::Blocked => progress.blocked = 1.0,
    }
    progress
}

fn weighted(parts: impl Iterator<Item = (f64, Progress)>) -> Progress {
    let parts: Vec<_> = parts.collect();
    let largest = parts.iter().map(|part| part.0).fold(0.0, f64::max);
    let total: f64 = parts.iter().map(|part| part.0 / largest).sum();
    let mut result = Progress::default();
    for (weight, progress) in parts {
        let share = (weight / largest) / total;
        result.pending += share * progress.pending;
        result.in_progress += share * progress.in_progress;
        result.completed += share * progress.completed;
        result.blocked += share * progress.blocked;
    }
    result
}

// Actual leaves determine the tree's state even when a completed ancestor
// overrides their contribution to the progress bar.
#[derive(Default)]
struct Leaves {
    pending: usize,
    working: usize,
    done: usize,
    blocked: usize,
}
impl Leaves {
    fn total(&self) -> usize {
        self.pending + self.working + self.done + self.blocked
    }
}

fn tree(
    task: &Task,
    children: &BTreeMap<Option<&str>, Vec<&Task>>,
    history: &BTreeMap<&str, Vec<&Revision>>,
    completed: &BTreeMap<String, u64>,
) -> (Tree, Leaves) {
    let steps = children
        .get(&Some(task.id.as_str()))
        .into_iter()
        .flatten()
        .map(|task| tree(task, children, history, completed))
        .collect::<Vec<_>>();
    let mut leaves = Leaves::default();
    if steps.is_empty() {
        match task.status {
            Status::Pending => leaves.pending = 1,
            Status::InProgress => leaves.working = 1,
            Status::Completed => leaves.done = 1,
            Status::Blocked => leaves.blocked = 1,
        }
    } else {
        for (_, part) in &steps {
            leaves.pending += part.pending;
            leaves.working += part.working;
            leaves.done += part.done;
            leaves.blocked += part.blocked;
        }
    }
    let progress = if task.status == Status::Completed || steps.is_empty() {
        whole(task.status)
    } else {
        weighted(
            steps
                .iter()
                .map(|(step, _)| (step.task.weight, step.progress)),
        )
    };
    let status = if task.status == Status::Completed || leaves.done == leaves.total() {
        Status::Completed
    } else if leaves.blocked > 0 {
        Status::Blocked
    } else if leaves.working > 0 || leaves.done > 0 {
        Status::InProgress
    } else {
        Status::Pending
    };
    let revisions = history
        .get(task.id.as_str())
        .map(Vec::as_slice)
        .unwrap_or_default();
    (
        Tree {
            task: task.clone(),
            status,
            progress,
            leaves: leaves.total(),
            leaves_done: leaves.done,
            started_ms: revisions.first().map_or(0, |revision| revision.at_ms),
            ended_ms: completed.get(&task.id).copied(),
            history: revisions
                .iter()
                .map(|revision| (*revision).clone())
                .collect(),
            children: steps.into_iter().map(|step| step.0).collect(),
        },
        leaves,
    )
}
