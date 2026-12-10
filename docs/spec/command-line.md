# The command line

A program that runs as the machine's user, such as an assistant or a
script, reads the machine's sessions and asks them to go on with
`adroit-next session`, through the machine's running server. What it does
is shown in every window as if it were done there.

```console
$ adroit-next session list [--dir <path>] [--ended] [--json]
$ adroit-next session show <session> [--turns <n>] [--json]
$ adroit-next session send <session> [--from <name>] [--json] [-- <prompt>]
$ adroit-next session wait <session> [--timeout <secs>] [--json]
$ adroit-next session end <session> [--json]
$ adroit-next session rename <session> <name> [--json]
$ adroit-next session resume <session> [--json]
```

A session is named by its id or its code, or while it runs by a name no
other running session shares. The commands keep the names and exit statuses
of Adroit's own, so a script written for one works with the other:

- a command that fails says why on standard error and exits with 1, and with
  2 when it was not asked properly;
- `wait` exits with 3 when its time runs out;
- a command that changes something exits with 6 when the connection is lost
  after it was asked: it may have been done, and it is not asked again.

`list` shows the sessions that run; `--ended` adds those that have ended,
and `--dir` keeps those working in that folder or below it. `show` adds the
session's last turns, each a prompt and what the agent answered in words.

`send` returns once the session holds the prompt, not once it has answered.
It reads the prompt from standard input when none follows `--`. `--from`
heads the prompt with the program's name, so the agent knows it does not
come from the user. An ended session is resumed first, with `resume`, to be
asked again.

`wait` returns when the session's turn ends, it waits on the user, or it
ends, and prints it as it then stands. A turn asked for just before is
waited for, with agents that tell when their turns run and end.

`end` stops the session's agent and keeps its conversation; `resume` runs it
on in a new session of the same conversation.

`--json` prints each session as an object with its `id`, `code`, `name`,
`agent`, `dir`, `state` and `started_ms`; `show` adds `turns` and `wait`
adds `timed_out`.
