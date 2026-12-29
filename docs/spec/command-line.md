# The command line

A program that runs as the machine's user, such as an assistant or a
script, reads the machine's sessions and asks them to go on with
`adroit session`, through the machine's running server, and works
in its terminals with `adroit terminal`. What it does
is shown in every window as if it were done there.

```console
$ adroit session start [--dir <path>] [--worktree [<name>] [--base <rev>]] [--name <name>]
      [--profile <id>] [--agent <agent>] [--model <model>]
      [--permissions default|read_only | --permissions-file <path>] [--json] [-- <prompt>]
$ adroit session list [--dir <path>] [--ended] [--json]
$ adroit session show <session> [--turns <n>] [--json]
$ adroit session send <session> [--from <name>] [--json] [-- <prompt>]
$ adroit session wait <session> [--timeout <secs>] [--json]
$ adroit session watch [--since <seq>] [--once]
$ adroit session events <session> [--from <seq>] [--follow]
$ adroit session answer <session> [--question <id>] (--allow | --deny | --option <id> | --reply <text>...) [--json]
$ adroit session interrupt <session> [--json]
$ adroit session sleep <session> [--json]
$ adroit session end <session> [--json]
$ adroit session rename <session> <name> [--json]
$ adroit session resume <session> [--json]
$ adroit session forget <session> [--json]
$ adroit session tui <session> [--cols <n>] [--rows <n>] [--json]
$ adroit session changes <session> [--json]
```

A session is named by its id or its code, or while it runs by a name no
other running session shares. The commands keep the names and exit statuses
of Adroit's own, so a script written for one works with the other:

- a command that fails says why on standard error and exits with 1, and with
  2 when it was not asked properly;
- `wait` exits with 3 when its time runs out;
- `answer` exits with 4 when what it answers is no longer asked: answered
  already, or taken back;
- a command that changes something exits with 6 when the connection is lost
  after it was asked: it may have been done, and it is not asked again.

`start` starts a session and prints its name, or with `--json` its `id`,
`code`, `name` and `dir`. It chooses the profile, model, permissions,
worktree and name as an agent's start does ([the tools](mcp.md)), and
works in the current folder unless `--dir` says otherwise. `--worktree`
without a name names the worktree after the session's name, or else its
prompt. The prompt, read from
standard input when none follows `--` and that is not a terminal, is sent
as `send` sends it. A start never moves a window.

`list` shows the sessions that run; `--ended` adds those that have ended,
and `--dir` keeps those working in that folder or below it. `show` adds the
session's last turns, each a prompt and what the agent answered in words.

`send` returns once the session holds the prompt, not once it has answered.
It reads the prompt from standard input when none follows `--`. `--from`
heads the prompt with the program's name, so the agent knows it does not
come from the user, and another conversation it is passed on to receives it
as the user's words only once the user approves ([relays](relays.md)).
Without `--from` the prompt is the user's, as if typed in a window. An
ended session is resumed first, with `resume`, to be asked again.

`watch` prints, one JSON object on a line, each change the machine sees
in how a session stands: its state, whether it waits on the user, whether
it runs, and each turn it ends. Each
is numbered by `seq`, and `--since` takes up after a number, so a program
that stopped watching misses nothing; the machine keeps the latest changes
across its restarts, and when those asked for are no longer kept it says
so with `missed`, for the sessions to be listed anew. `--once` waits a
while for a change and prints what there is as one object with the `next`
number to ask after.

`events` prints what the session logged, the ACP messages every window
reads, one JSON object on a line with its `seq`, `at_ms` and `acp`, from
`--from` on; with `--follow` it goes on printing each as it is logged. When
those asked for are no longer kept, a line with `truncated` and the `first`
that is says so.

`changes` tells what the worktree the session works in changed since it
left the branch it goes back to: since where it forked from trunk in a jj
workspace, or from the remote's default branch in a git worktree,
untracked files included; what that branch gained since is not counted. `--json`
prints its `dir`, `vcs` (`git`, `jj`, or null outside both), the `base`
revision, the `commits` since, newest first, and the `files`, each with its
`status`, `path`, the `from` of a rename, and the lines `added` and
`removed`, null where they are not counted, as of a binary file; `added`
and `removed` sum those counted, and `truncated` tells that a very long
diff was not counted whole.

`wait` returns when the session's turn ends, it waits on the user, or it
ends, and prints it as it then stands. A turn asked for just before is
waited for, with agents that tell when their turns run and end.

`answer` answers, in the user's stead, what the session asks: by the id
`show` gives it, or the one thing it asks when no `--question` says which.
`--allow` and `--deny` answer a permission by the options it offers to
allow and to reject, and `--option` chooses one of them by its id.
`--reply` answers in words: a question asked as a form takes one
`field=text` for each field, repeated for a field that takes several, or a
bare text when it asks one thing; a permission takes the name of one of its
options. `--deny` declines a form. `interrupt` stops the session's turn,
one the agent started by itself too, as the stop in a window does, and leaves
running what the agent told it runs in the background. Both return once the
session has taken them.

`sleep` ends the session's agent until the session is next sent something, and
is refused where it cannot sleep now. `end` closes the session, ending its
agent and keeping its conversation in the archive; `resume` runs it
on in a new session of the same conversation. `forget` deletes an ended or
sleeping session: listed no longer, and its log gone; its agent's own
record stays, for a new session to resume. `tui` continues the conversation in its agent's
own interface, in a terminal the machine keeps, and prints that
terminal's id for the terminal commands below; it is refused for an agent
that offers no interface of its own, and while the session works.

`--json` prints each session as an object with its `id`, `code`, `name`,
`agent`, `dir`, `state` and `started_ms`; `show` adds `turns` and
`question`, and `wait` adds `timed_out`. `question` is what the session
asks and no one has answered yet, the latest of them, and null while it
asks nothing: its `id`, and its `kind`, `permission` with the `tool` it
would use, its `input` and its `options`, or `question` with its
`message` and the `fields` of its form, each as the form describes it,
with its `name`. A field's reply is a number or yes-or-no where the form
asks for one, and one of its choices, by its value or its title, where it
offers them.

## Terminals

```console
$ adroit terminal list
$ adroit terminal start [--cwd <path>] [--name <name>] [-- <program> <args>...]
$ adroit terminal stop <id>
$ adroit terminal input <id> [--text <text>] [--paste <text>] [--keys <key>...] [--json]
$ adroit terminal screen <id> [--json]
$ adroit terminal wait <id> (--text <text> | --regex <regex>) [--new] [--timeout <secs>] [--json]
```

A terminal is named by its id, as `list` and `start` print it. `--name` says
what it is for, which `list` and a window then show.

`input` sends what it is given to the terminal's program, in the order
given, and returns once the terminal has taken it. `--text` is typed as it
is, so a newline in it is Enter; `--paste` is pasted, bracketed when the
program asks for it; `--keys` presses each key it names, written as the keys
file writes one: `Tab`, `Shift+Tab`, `Ctrl+g`, `Escape`, `Enter`. A key
held with Command never reaches a program; it is refused, and nothing is
sent.

`screen` prints the screen as it is, without the empty lines it ends with,
and does not wait.

`wait` waits for a line of the terminal's output that holds `--text` as it
is written, or that matches `--regex`, and prints it. It looks at the screen
and at the lines scrolled off it, as text without colours, so it returns at
once for a line written before it was called. With `--new` it counts only
lines written after it was called, so a line written between an earlier
command and the call is missed. When no line comes in time, 60 seconds
unless `--timeout` says otherwise, or the terminal ends first, it exits
with 1.

`--json` prints `input` as its `resource_id` and `sent`, `screen` as its
`resource_id` and `lines`, and `wait` as its `resource_id` and `line`.

## Other machines

```console
$ adroit machine add <address> [--name <name>]
$ adroit machine list [--json]
$ adroit machine rename <name> <to>
$ adroit machine remove <name>
$ adroit --machine <name> session …
$ adroit --machine <name> terminal …
```

`machine add` pairs this computer with the server of another machine, as a
device of its own: it prints a code, to be typed into `adroit pair` run
on that machine. The machine is kept under a name, its host's unless
`--name` gives one, and the names stay distinct. Adding a machine paired
before keeps its name and takes the new address.

`--machine` runs a `session` or `terminal` command on the named machine's
server rather than on this one's, with the same output and exit statuses. A
folder it names is that machine's, given whole: one relative to the folder
the command was typed in, or left to default to it, is refused. When the
machine cannot be reached or does not admit this computer, nothing is done
and the command exits with 1.
`session changes` reads a worktree on this computer, and is refused with
`--machine`.

## Environments

```console
$ adroit environment list [--json]
$ adroit environment add <id> [--name <name>]
$ adroit environment rename <id> <name>
$ adroit environment delete <id>
$ adroit --environment <id> session …
$ adroit --environment <id> terminal …
```

`--environment` runs a `session` or `terminal` command in that
[environment](environments.md) of the machine. Without it, a command typed in
a session or terminal Adroit runs works in the environment of that session or
terminal, and any other in the default one. With `--machine` both name the
environment on that machine, and without `--environment` it is the default one
there.

`environment` commands work on the machine's own list, and take `--machine`
too. `rename` gives the name the machine offers windows. `delete` deletes the
environment with its history and settings, as a window does, and is refused
while a session or terminal runs there. `--json` prints each environment as an object with its `id` and `name`.

## The service

```console
$ adroit service enable [--state <path>] [-- <serve options>...]
$ adroit service disable [--state <path>]
$ adroit service restart
$ adroit service login on|off [--state <path>]
$ adroit service status [--state <path>] [--json]
```

`enable` runs `adroit serve` as the user's service, with the options
given, from login and without a terminal, and starts it again when it
stops: a launchd agent on macOS, a systemd user unit elsewhere. Run again,
it restarts the service with what it now names. What the server reports is
written to `serve.log` in its state folder. It runs in the folder `enable`
was run in, so a path given to `serve` means what it meant there, and with
the `PATH` and `XDG_CONFIG_HOME` `enable` was run with, where agents and
the programs they run are found and its settings are read. It runs the
program as it was called, so a link a package manager moves on an update
runs the updated one.

`enable` also removes the services an Adroit before 0.12 left, whose program
the update took away.

What sessions and terminals run under the service is not held back as
background work: a build there gets the share of the machine it would get
from a terminal.

Restarting or disabling the service stops the server alone: sessions and
terminals go on, and the server finds them again when it starts. `restart`
is what runs an updated program, and leaves whether it starts at login as it
was. `disable` removes the service.

`login off` keeps the service, with its options, but no longer starts it at
login; `login on` starts it at login again. The server that runs goes on
either way. `enable` always starts it at login.

`status` tells whether the service is written, whether it runs and whether it
starts at login; `--json` prints an object with these as `written`, `running`
and `login`.

A window shows the version of the program the machine's server runs, and
can restart it too, as `restart` does, whether it runs as the service or in
a terminal. A server started in a terminal goes on in the same process and
terminal, running the program installed now.

A window built together with its machine's server, as the desktop app and
its `adroit` are, also knows when the server was built. When the server
answering it was built before the window, the window says so and offers the
restart, as happens when the app is updated while its server runs on. When
the program installed on that machine is the one its server runs already, as
happens when another machine's app is the newer one, a restart changes
nothing, and the window asks for Adroit to be updated there first.

## Metrics

`adroit metrics` shows how fast the machine's windows reacted, as
[Metrics](metrics.md) describes.
