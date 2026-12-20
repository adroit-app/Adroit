# A conversation's task timeline

An agent can record a multi-step goal as a task tree and keep its progress
current through Adroit MCP. The plan, its notes and its revision history
belong to the stable conversation, and remain when its host or server is
replaced. Reading a plan does not start its agent.

While the timeline is empty, agents that accept prompt context receive a
reminder to record multi-step work there. This reminder is separate from the
user's message and stops once a plan exists.

A session's Timeline details are there once it has a plan. Each goal, the last
one set first, shows its weighted progress, completed leaf tasks and elapsed
time, and, while unfolded, its purpose and result where the agent recorded
them. A completed goal folds by default; the user's explicit choice to unfold
it survives updates. Each step says the last the agent recorded of it and how
long it took, with its own steps under it. Opening one shows its purpose,
result, weight and changes, newest first, including the completed share before
and after each change. The time of a finished goal or step stops at its
completion.

Tasks, in the session's overview, is the plan in short: for each goal not
finished, its progress, the steps under way or blocked, those that come next,
and how many are done. A step there leads to the timeline.

Steps split their parent's share by their relative weights. A completed task
counts whole even when its steps are unfinished. The goal is completed when
its top task or all leaves are completed; otherwise blocked leaves take
precedence over progress. This is the plan the agent records in Adroit,
independent of any plan its provider reports over ACP.

## Agent tools

`timeline_tasks` accepts `ops`, a list of task changes made in order:

- `add` takes `id`, `title`, an optional existing `parent`, and optional
  `status`, `weight`, `description` and `note`. When parent is omitted, the task is a goal;
  status defaults to `pending` and weight to 1.
- `update` takes `id` and whichever of `title`, `status`, `weight`,
  `description` and `note` changed. It cannot move a task to another parent.
- `remove` takes `id` and removes it with its descendants from the plan.

Statuses are `pending`, `in_progress`, `completed` and `blocked`. Weights
are finite positive numbers. A structurally malformed call is refused. A
change naming a missing task or otherwise impossible to make is reported in
`refused`; valid neighboring changes remain. A call with no valid changes
leaves the plan and its journal unchanged. A successful answer contains
`trees` and `refused`.

`timeline` takes no arguments and returns `trees`. Neither tool takes another
conversation's identity. The authenticated conversation owns an update;
subagents may read but cannot update their parent's plan.

## Window stream

An admitted window opens `timeline` and sends one request:

```json
{"op":"read","session":"<session id or stable code>"}
```

One newline-terminated JSON reply follows, possibly split across Link
messages. It is `{"op":"timeline","trees":[]}` or
`{"op":"refused","reason":"<explanation>"}`. The stream is read-only.

Each tree contains `task`, aggregate `status`, `progress`, `children`,
`leaves`, `leaves_done`, `started_ms`, nullable `ended_ms`, and `history`.
Task fields are `id`, nullable `parent`, `title`, recorded `status`, `weight`,
nullable `description` and nullable `note`. Progress holds fractional
`pending`, `in_progress`, `completed` and `blocked` shares. Children are
nested trees and follow their insertion order; the window presents the newest
goals first.

History contains that task's revisions in recording order: `at_ms`, `task`,
`title`, nullable `from` status, `to` status, `weight`, nullable `description`
and `note` set by that change, and `before` and `after` completed shares.
All times are milliseconds since the Unix epoch. A revision records a task's
own completed share, rather than its contribution to its parent's bar.
