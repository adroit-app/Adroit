# Extensions

An extension adds to what Adroit shows without being part of it: a program of
its own that a host runs, tells what windows look at, and draws nothing
itself. This is everything an extension's author relies on: the manifest the
extension comes with, and the messages it exchanges with its host.

Protocol version: `0.1.0`.

## Where an extension runs

- A **machine** extension runs beside the server, on the machine the work runs
  on. What it adds reaches every client of that machine.
- A **window** extension runs beside the desktop app's shell. Browsers and
  phones have none.

A host runs each extension the user has turned on as a process of its own.
Adroit's own extensions are on unless their table in the settings file says
`enabled = false`. Another runs once its table names its manifest, by a path
from the settings file's folder; a machine refuses one that runs beside the
desktop app. A program a manifest names by a relative path is taken from the
manifest's folder.

An extension that ends by itself, or cannot be run, is run again after a
wait that grows while it keeps failing; while it is down, what it added is
taken away.
## The manifest

An extension comes with `extension.toml`. A host reads it before running the
extension and refuses one whose manifest does not read, or that a field it
does not know appears in.

```toml
id = "me.load"                 # publisher.name
version = "1.2.0"              # semver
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
  `ios`, or a kind yet to come. A contribution may narrow them further. A
  window is sent only what is for its kind, and one that names no kind only
  what is for every kind; this decides what a window shows, not what a client
  may reach.
- `permissions` names what it asks to reach of what the core mediates: `vcs`
  to ask about a repository.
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
| `draw` | notification | `editor`, and what it shows | |
| `act` | notification | `editor`, `action` | |
| `complete` | notification | `editor`, `word`, `column` | |

`update` is everything the extension adds about a subject now, replacing what
it told before; an empty list takes it all away. What its manifest does not
declare for that kind of subject, a meter whose `level` is outside 0 to 1, and
anything about a subject no window watches, is dropped. What it adds about one
subject is kept up to 1 MiB of JSON, in the order told; the rest is dropped. When no window watches
a subject any more, what was added about it is taken away.

`draw`, `act` and `complete` are about an editor a window opened, and are dropped from an
extension that provides no editors; see [Editors](#editors).

`repository` asks for the repository an absolute path lies in, as the
provider of version control keeping it tells; `null` when none keeps it. It
is answered only to an extension whose manifest declares the permission
`vcs`. A request made while the extension is shutting down is refused.

### Subjects

```json
{"kind": "machine"}
{"kind": "workspace", "path": "/abs/path"}
{"kind": "worktree", "path": "/abs/path"}
{"kind": "session", "id": "…"}
{"kind": "account", "agent": "claude"}
```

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
beside the extension's meter. Running it sends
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

- Paths are absolute; the paths of `files` are relative to the root.
- The core asks every provider of version control for a folder's root and
  takes the nearest; of two that keep the same folder, the higher rank.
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
- A provider answers each request on its own; a slow one holds no other up.

Adroit's own are `adroit.git` and `adroit.jj`; jj ranks above git, as a
colocated repository is kept by both.

### Editors

A window provider of the kind `editor` writes prompts in the place of the
conversation's input field. The window gives it what the user types, and the
extension tells what to draw: the editor's own look, carried as lines rather
than as a terminal's screen.

The window asks with `provide`, each request naming its `editor`, an id the
window makes for one input field:

| `op` | Also | Answer |
| --- | --- | --- |
| `open` | `text`, `columns`, `rows`, and optionally `read`, `background` | `null` |
| `keys` | `keys` | `null` |
| `paste` | `text` | `null` |
| `resize` | `columns`, `rows` | `null` |
| `text` | | `{"text": "…"}` |
| `set` | `text` | `null` |
| `close` | | `{"text": "…"}` |
| `offer` | `word`, `column`, `items` | `null` |

- `open` starts an editor holding `text`, `columns` cells wide; it may grow
  to `rows` lines before it scrolls. Opening an editor that is open starts it
  afresh.
  With `read` true it holds `text` to be read, not changed, from its end,
  and asks for `reader.leave` to be left. `background`, `light` or `dark`,
  is how the window it is drawn in looks, for the editor to colour its text
  to be read there.
- `keys` are typed in it, in Vim's key notation: `<C-w>`, `<Esc>`, `<lt>`
  for `<`. More than 4 KiB of keys at once are refused, none of them
  typed.
- `paste` puts `text` in as pasted: as it is, not read as keys, however
  long.
- `text` reads what it holds; `set` replaces it, as sending a prompt empties
  it; `close` ends it and answers what it held.
- `offer` shows `items`, each a `word` that replaces the word being written
  with an `abbr` it is listed as and a `menu` line about it, as what
  completes `word`: the word and column a `complete` told. It is shown only
  while that word is still the one written before the cursor.
- A request about an editor that is not open is refused.

The extension tells the window with notifications:

| Method | Params |
| --- | --- |
| `draw` | `editor`, `lines`, `cursor`, `mode`, `popup`, `cmdline`, `message` |
| `act` | `editor`, `action` |
| `complete` | `editor`, `word`, `column` |

`draw` is the whole of what the editor shows now, replacing what it drew
before:

```json
{
  "editor": "e1",
  "lines": [
    { "text": "Fix the 日本語 title", "runs": [{ "from": 4, "to": 7, "style": { "fg": "#c0caf5", "bold": true } }] }
  ],
  "cursor": { "line": 0, "column": 4 },
  "mode": "insert",
  "popup": { "items": [{ "word": "title", "kind": "", "menu": "" }], "selected": 0, "line": 0, "column": 15 },
  "cmdline": { "text": ":w", "cursor": 2 },
  "message": null
}
```

- `lines` are as many as the editor needs, up to `rows`. Columns count
  cells: a character drawn two cells wide counts two.
- A run's `style` names any of `fg`, `bg` and `sp` as `#rrggbb`, and
  `bold`, `italic`, `underline`, `undercurl`, `strikethrough` and `reverse`
  as booleans. Text outside every run is drawn in the window's own colours.
- `mode` is `normal`, `insert`, `visual`, `replace`, `cmdline` or
  `operator`.
- `popup` is the completion menu, `null` when none is open; `selected` is
  `-1` when no item is. `line` and `column` are where its word starts.
- `cmdline` is the command line being typed, or the answer to a question
  with its prompt before it; `null` when none is.
- `message` is what the editor says or asks last, such as a question to be
  answered with keys; `null` once it is cleared.

`act` asks the window for one of its actions, named as a key binding names
it (`prompt.send`, `prompt.leave`, `window.next`); a window does what it
would do for that key.

`complete` tells the word written before the cursor, when it starts with a
punctuation mark as a completion's trigger does, and where on its line it
starts; once for each word. The window answers it with an `offer`, or not at
all.
