# Extensions

An extension adds to what Adroit shows without being part of it: a program of
its own that a host runs, tells what windows look at, and draws nothing
itself. This is everything an extension's author relies on: the manifest the
extension comes with, and the messages it exchanges with its host.

Protocol version: `0.1.0`.

On a machine with several [environments](environments.md), each runs the
extensions its own settings turn on, and what is called the machine's below,
such as its settings and its agents, is that environment's. An extension is
not told of environments.

## Where an extension runs

- A **machine** extension runs beside the server, on the machine the work runs
  on. What it adds reaches every client of that machine.
- A **window** extension runs on the computer the desktop app runs on, for what
  the app shows of every machine, from when the app first needs it. It is a
  provider, and adds no meters, details or commands. Browsers and phones have
  none.

A host runs each extension the user has turned on as a process of its own.
Adroit's own extensions are on unless their table in the settings file says
`enabled = false`. Another runs once its table names its manifest, by a path
from the settings file's folder; one whose manifest cannot be used is not run,
and keeps no other from running. A program a manifest names by a relative path
is taken from the manifest's folder.

An extension that ends by itself, or cannot be run, is run again after a
wait that grows while it keeps failing; while it is down, what it added is
taken away.

## Turning extensions on and off, and installing them

The settings list a machine's extensions, and in the desktop app the app's own
apart from them. Turning one off ends it and takes away what it added;
turning it on runs it again, with nothing restarted. One that is on and cannot
run says why.

An extension is installed from a folder on the machine, which stays the
user's, or from a repository's address that `git` can clone without asking
anything. Either holds `extension.toml` at its root, and what its `entry`
runs, ready to run: nothing is built. Before it is installed, what it is and
what it asks to reach are shown. Installing one again replaces it and keeps
its settings. Uninstalling one ends it and forgets its settings, and deletes
what was cloned, never the user's folder. Adroit's own can be turned off, not
uninstalled.

An extension runs as a program of the user's, able to do whatever the user
can; `permissions` limit only what the core hands it.

## The manifest

An extension comes with `extension.toml`. A host reads it before running the
extension and refuses one whose manifest does not read, or that a field it
does not know appears in.

```toml
id = "me.load"                 # publisher.name
version = "1.2.0"              # semver
name = "Load"                  # optional; what the user calls it
about = "How busy it is."      # optional; what it does, in a sentence
runs = "machine"               # or "window"
clients = ["desktop", "web"]   # optional; every kind of client when left out
permissions = []               # optional
signature = "…"                # optional; not checked yet

[engines]
adroit = "^0.1"                # the protocol versions it speaks

[entry]
command = ["me-load", "--serve"]

[entry.macos]                  # optional; replaces the command on macOS
command = ["me-load-mac"]

[[contributes.status]]
id = "load"
title = "Load"
subjects = ["machine"]
clients = ["desktop"]          # optional; narrows the extension's clients

[[contributes.details]]
id = "processes"
title = "Processes"
subjects = ["machine"]

[[contributes.commands]]
id = "refresh"
title = "Read again"
subjects = ["machine"]

[[contributes.providers]]
kind = "vcs"                   # a part of the core's work it does
rank = 10                      # optional; 0 when left out

[[contributes.settings]]
key = "every"
title = "Seconds between readings"
type = "number"                # boolean, number, string or choice
default = 5

[[contributes.settings]]
key = "unit"
title = "Unit"
type = "choice"
of = ["GB", "GiB"]
default = "GB"
```

- `id` is a publisher and a name joined by a dot, each of lower-case letters,
  digits and `-`. Ids beginning `adroit.` are Adroit's own.
- `engines.adroit` is a semver range; an extension whose range does not hold
  the host's protocol version is not run.
- `entry` holds the command that runs it: the program and its arguments. A
  table named after an operating system (`macos`, `linux`) replaces it there.
- `clients` names the kinds of client what it adds is for: `desktop`, `web`,
  or a kind yet to come. A contribution may narrow them further. A
  window is sent only what is for its kind, and one that names no kind only
  what is for every kind; this decides what a window shows, not what a client
  may reach.
- `permissions` names what it asks to reach of what the core mediates: `vcs`
  to ask about a repository, `agents` to be told the machine's agents.
- Each contribution has an `id` unique among its kind, a `title`, and the
  kinds of subject it is made about: `machine`, `workspace`, `worktree`,
  `session`, `account`.
- A provider does a part of the core's work, asked in the terms of its
  `kind`; one kind is provided once. Where providers of one kind would both
  do, the one of the higher `rank` is asked.
- Settings are drawn by the core; their values are kept in the extension's
  table of the settings file and handed over when the extension starts. Each
  `key` is declared once, and a choice's default is one of its choices. A
  value of the wrong type, or for a key the manifest does not declare, keeps
  the machine from serving. A window may change a setting to a value of its
  type; the value is kept in the settings file, and the extension is run
  again with it.

## Messages

Host and extension speak JSON-RPC 2.0 on the extension's standard input and
output, one message to a line. What the extension writes to its standard error
is kept as its log.

### From the host

| Method | Kind | Params | Answer |
| --- | --- | --- | --- |
| `initialize` | request | `protocol`, `settings` | `{"protocol": "…"}` |
| `watch` | notification | `subject` | |
| `unwatch` | notification | `subject` | |
| `command` | request | `id`, `subject`, `argument` | `{"message": "…", "view": …, "start": …}`, each optional |
| `provide` | request | `provider`, `request` | in the provider kind's terms |
| `shutdown` | request | | `null` |
| `exit` | notification | | |

- `initialize` comes first, and nothing else is sent before its answer. The
  extension answers with the protocol version it speaks.
- `watch` says a window now looks at a subject; `unwatch` says none does any
  more. An extension tells what it adds only about watched subjects.
- `provide` is sent only for a kind the manifest provides; the core waits for
  its answer while the extension runs, and an extension that ends leaves it
  unanswered.
- `shutdown` asks it to let go of what it holds; `exit` follows the answer.
  An extension that does not answer, or has not ended soon after, is stopped.

### From the extension

| Method | Kind | Params | Answer |
| --- | --- | --- | --- |
| `update` | notification | `subject`, `contributions` | |
| `repository` | request | `path` | `{"root": "…", "vcs": "git", "remotes": [{"name": "…", "url": "…"}], "branches": ["…"]}`, or `null` |
| `agents` | request | | `[{"id": "…", "kind": "claude", …}]` |

`update` is everything the extension adds about a subject now, replacing what
it told before; an empty list takes it all away. What its manifest does not
declare for that kind of subject, a meter whose `level` is outside 0 to 1, and
anything about a subject no window watches, is dropped. What it adds about one
subject is kept up to 1 MiB of JSON, in the order told; the rest is dropped. When no window watches
a subject any more, what was added about it is taken away.

`repository` asks for the repository an absolute path lies in, as the
provider of version control keeping it tells; `null` when none keeps it. It
is answered only to an extension whose manifest declares the permission
`vcs`. A request made while the extension is shutting down is refused.

`agents` asks for the agents sessions start with on the machine as they are
now, each as adroit-chat describes a profile; without profiles in the
settings, the kinds the machine offers by themselves. It is answered only to
an extension whose manifest declares the permission `agents`, and only by a
host beside a machine.

### Subjects

```json
{"kind": "machine"}
{"kind": "workspace", "path": "/abs/path"}
{"kind": "worktree", "path": "/abs/path"}
{"kind": "session", "id": "…"}
{"kind": "account", "agent": "claude"}
```

An account is named by the id of the profile that uses it.

### Contributions

A meter:

```json
{"kind": "status", "id": "load", "text": "1.2", "level": 0.3, "tone": "ok"}
```

`level`, from 0 to 1, is how full it is, and `tone` (`ok`, `warn`, `fail`) how
it stands; `note` says more under it, and `icon` names what it measures. All
four are optional. A window is told each meter with the `title` its manifest
declares; a title the extension gives is replaced.

A section of the subject's details, handed to one of the core's viewers:

```json
{"kind": "details", "id": "processes", "title": "Processes",
 "view": {"as": "markdown", "markdown": "…"}}
```

A view is `{"as": "text", "text": "…"}`, `{"as": "markdown", "markdown":
"…"}`, or a tree of items, each with a `label`, optionally `text` said beside
it, the `command` choosing it runs, and the `items` under it:

```json
{"as": "tree", "items": [{"label": "Pull requests", "items": [
  {"label": "#12 Fix the login", "text": "alice",
   "command": {"id": "open", "argument": {"number": 12}}}]}]}
```

An item may also carry an `icon` before its label, `badges` after it, each
a `text` and optionally a `color` (`#rrggbb`), a `mark` at the end of its
row, an `icon` coloured by an optional `tone` with a `title` said when
pointed at, `muted: true` to be drawn quieter, and a `link`, an `http` or
`https` address it leads to:

```json
{"label": "#12 Fix the login", "icon": "pull-request", "muted": true,
 "badges": [{"text": "bug", "color": "#d73a4a"}],
 "mark": {"icon": "x", "tone": "fail", "title": "1 check failed"}}
```

An icon is named by one of `pull-request`, `pull-request-draft`, `merged`,
`issue`, `issue-closed`, `check`, `x`, `running`, `skipped`, `comment`,
`file`, `branch`, `commit`, `warning`, `processor`, `graphics`, `memory`,
`storage`, `usage` and
`refresh`; one a
window does not know is left out.

A view may also be `{"as": "diff", "patch": "…"}`, a unified diff, or views
one after another under titles of their own, each optionally with `text`
said beside its title and `folded: true` to be shown folded until opened:

```json
{"as": "sections", "sections": [
  {"title": "alice opened", "view": {"as": "markdown", "markdown": "…"}},
  {"title": "src/a.rs", "text": "+1 −1", "folded": true,
   "view": {"as": "diff", "patch": "…"}}]}
```

A view may also be gauges, each how much of an allowance is used: a
`label`, `percent`, the whole percent used, past 100 once it is passed, and
optionally a `tone`, a `note` said under it, `resets_at`, when it starts
again in milliseconds since the Unix epoch, and an `id` a window may pick it
out by. The window says how much is left and how long until it resets, kept
current as time passes, and shows it empty once that time has passed. The
view's optional `link`, an `http` or `https` address, leads to a page that
shows more of them:

```json
{"as": "gauges", "link": "https://claude.ai/settings/usage", "gauges": [
  {"id": "session", "label": "Session", "percent": 42, "tone": "ok",
   "resets_at": 1800000000000}]}
```

A command a window may run about the subject now:

```json
{"kind": "command", "id": "refresh"}
```

A window is told it with the `title` its manifest declares. It may name an
`icon`, by the names a view uses, for a window to draw it as that icon alone,
beside the extension's meter or on the heading of its section. A window shows
it running until it is answered, so an extension answers once what it was
asked is done, and needs no `message` to say that it began. Running it sends
`command` to the extension about that subject; one its manifest does not
declare for the subject's kind is refused, and one not answered within 60
seconds is given up. An item's command is run the same way, with the item's
`argument`. A `view` in the answer is shown to the user in a viewer of its
own. A `start`, `{"cwd": "…", "worktree": "…", "from": …, "prompt": "…"}` with
`from` as `create_worktree` takes it, is offered to the user there as a
session to start in a new worktree, with `prompt`, when given, written in as
its first prompt; the user chooses the agent, edits the prompt, and decides
whether to start it.

## Providers

### Remote repositories

A machine provider of the kind `repository-search` interprets a picker's
query. It answers `{"call":"search","query":"…"}` with:

```json
{"handled":true,"choices":[{"kind":"query","title":"team","query":"service:team/"},{"kind":"clone","target":"host/team/api","path":"host/team/api","description":"An API"}],"truncated":false}
```

`handled` leaves out the ordinary local matches when the provider owns that
nonempty query. Otherwise its choices follow local matches. `query` choices put their
query back into the picker; `clone` choices use the machine's interactive
clone flow. `description` is optional. An optional `problem` explains a
lookup that could not finish while leaving any choices usable. `truncated`
says more choices may exist. At most 200 choices are carried, and queries
and addresses are at most 2,048 UTF-8 bytes. A provider that cannot answer
does not prevent local folders from being found.

The first provider to handle a query, in rank order, supplies its choices.
The core validates addresses and leaves out repositories already kept by
ghq, apart from incomplete clones that can be reopened. Disabling ghq in
the picker settings disables these offers.

### Version control

A provider of the kind `vcs` reads worktrees and makes them. Its requests
name their `call`:

| Call | Params | Answer |
| --- | --- | --- |
| `root` | `path`, or where its links lead when no worktree holds it as named | `{"root": "…", "vcs": "git"}`, or `null` when it does not keep the folder |
| `read` | `root`, `look` | `{"revision": …, "shown": …}`, as a work stream's repository has them |
| `identify` | `path` | an opaque repository identity string |
| `files` | `root` | `{"paths": […], "truncated": false}` |
| `remotes` | `root` | `[{"name": "origin", "url": "…"}]`, each remote once |
| `branches` | `root` | `["…"]`: the branch checked out, or the bookmarks nearest what is being worked on; none when it cannot tell |
| `plan_worktree` | `path`, `name`, and optional `from`, as for creation | `{"path": "…"}` |
| `create_worktree` | `path`, `name`, and optional `from` naming its base | `{"path": "…", "worktree": …}` |
| `remove_worktree` | `worktree` | `null` |
| `worktrees` | `root` | `["…"]`: the roots of the worktrees linked to the one there, the main one left out |
| `delete_worktree` | `root` | `null` |

- Paths are absolute; the paths of `files` are relative to the root.
- The core asks every provider of version control for a folder's root and
  takes the nearest; of two that keep the same folder, the higher rank.
- A `look` at `branch` reads what the worktree holds over the branch it goes
  back to, committed or not: `{"state": "branch", "names": ["…"], "files":
  [{"status": "M", "path": "…", "lines": {"added": 3, "removed": 1}}]}`,
  `names` as `branches` tells them and `lines` left out where they cannot be
  counted. `branch_diff` with a `change` reads what all that did to its file.
  Both are read again and again while they are shown.
- `identify` gives a machine-local identity shared by the worktrees of one
  repository. Git-backed providers, including jj, use `git:` followed by the
  canonical absolute path of the shared Git directory. Other backends use
  their own prefix. The core compares these strings without interpreting
  them; display grouping is independent of repository identity. Reading an
  identity does not snapshot the work.
- `plan_worktree` resolves the folder creation would use without creating
  directories, fetching or reserving a name. A later creation can resolve a
  different folder if the repository or destination changed in the meantime.
- `create_worktree` makes a worktree of the repository `path` lies in once
  its links are followed. `from` names what to fetch first and make it on:
  `{"kind": "branch", "remote": "origin", "branch": "fix"}`, a branch the
  worktree is then on, or `{"kind": "reference", "remote": "origin",
  "reference": "refs/pull/12/head"}`, where it starts; with none it is made
  from what is being worked on there. A local base is
  `{"kind": "revision", "revision": "…"}`, interpreted by the provider
  without fetching; an invalid revision refuses creation. What it says of the worktree,
  `worktree`, is kept by the core and handed back as it was to
  `remove_worktree`.
- `worktrees` is asked often, so it is to be cheap.
- `remove_worktree` takes back a worktree just made, and refuses one that
  holds anything else than it was made with. `delete_worktree` deletes
  one the user worked in, with what is not committed in it, keeping its branch
  and commits; the main one is refused.
- A provider answers each request on its own; a slow one holds no other up.

Adroit's own are `adroit.git` and `adroit.jj`; jj ranks above git, as a
colocated repository is kept by both.

### Editors

A provider of the kind `editor` offers an [editor](editors.md) that runs in a
terminal, and is a window extension: editors are the app's computer's. Every one is offered beside the others, in rank order. Its
requests name their `call`:

| Call | Params | Answer |
| --- | --- | --- |
| `offer` | | `{"name": "Helix", "program": "hx"}`, or `null` when it has none to offer |
| `open` | `path` | `{"command": ["hx", "/work/a.rs"]}` |

- `name` is what the user calls the editor, and `program` the program it
  runs, by name or absolute path. The editor is offered while that program is
  found on the machine.
- `command` runs the editor in a terminal on the file at the absolute `path`,
  until the user leaves it.

Adroit's own are `adroit.neovim`, `adroit.helix`, `adroit.emacs` and
`adroit.other-editor`, whose `command` setting names any other.
