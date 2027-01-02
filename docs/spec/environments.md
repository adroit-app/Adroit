# Environments

An environment is a named place to work on a machine. A machine can hold
several, so that contexts such as an employer's work and one's own stay apart
on it. Each has its own:

- sessions, with their codes, names and history;
- terminals;
- agent profiles, and the default one;
- settings, extensions and scratch folder;
- correspondence, work requests, relays and task timelines.

Where another specification speaks of the machine's sessions, terminals,
profiles or settings, it means those of the environment in use.

The machine's key, its paired devices, its server and its terminal host are
shared by its environments. A paired device reaches all of them. Environments
organize work and protect nothing from one another: their agents run as the
same user, reach the same files, and share a login unless their profiles name
different ones.

## The default environment

Every machine has an environment with the id `default`. It holds whatever the
machine had before it held others, with nothing moved or set up again, and it
cannot be removed. A client that names no environment works in it.

## In a window

The tree heads each environment's work with a row of its own, under the name
of the environment and of its machine. A machine with only the default
environment is headed by its machine's name alone. Each row tells the computer
the window runs on from every other machine, and keeps the environment's name
in sight however narrow the tree is. The same folder can be
worked in from several environments, and each shows only its own sessions
there.

A workspace can be moved from its row's menu to another environment of its
machine, and its sessions go with it: the workspace is put in that one's tree
and taken out of this one's, and the sessions are listed there and no longer
here. A pane showing one goes on showing it, with its unsent prompt. Its
terminals stay where they started, which goes on showing the workspace while
they are there.

A running session is put to sleep, moved, and woken where it went, with that
environment's variables and tools. Sessions stopped or asleep move as they
are. The move is refused, and nothing moves, when one of its sessions cannot
sleep now, is still starting, or waits on a message being handed to it, or
when the other environment has no profile of the name a session runs with.
A session started in the workspace while it moves refuses the move too, or,
once the sessions that go are settled, starts where it was asked when they have
gone.
Sessions that continue one conversation move together.

A session or terminal starts in the environment of the row it is started from,
or else of what the window shows; a draft can be
[taken to another](sessions.md#starting-a-conversation) before it starts. The settings opened are that environment's,
and say which it is. Sessions waiting on the user are told of from every
environment.

A window lists every environment of each machine it lists, and one added
anywhere appears in all of them. Environments are added from below the tree,
from the context menu of a heading of the machine they are for, or from the
[Machines settings](machines.md#keeping-the-list). Adding one asks which
machine it is on, any that the window lists, or one to add first, and offers
those already there that the tree leaves out. A new one starts with no sessions
and the settings a new machine has; no profile or login is copied to it.

A workspace is added to an environment from the menu of its heading.

Renaming one from its heading names it in this browser or app. The name last
given anywhere is what the machine offers windows that gave it none.

Removing one from its heading, after asking, takes it out of this browser's or
app's windows alone: its sessions go on, and it is listed again once restored
from the settings' list of what was removed, or added again from its machine.
The default environment is always listed.

Deleting one, after asking, is for every window: its sessions' history, its
correspondence and its settings go from the machine. It is refused while a
session or terminal runs in it. The agents' own records and logins, and the
folders worked in, the scratch folder among them, are left as they are.

A place in the default environment keeps its address; a place in another is
addressed under that environment's id, so an address opened again shows the
same thing.

## One conversation, one environment

A session belongs to one environment at a time: the one it started in, until
its workspace moves. The tools its agent is given, peer messages, work requests
and relays reach only that environment.

A session that moves keeps its code unless the other environment has given
that code already; then it is given a new one, and the one it had is never
given again where it was. Its task timeline goes with it. When its
conversation went on in the other environment after it left, the code there
goes on naming that later session, and the timeline kept there stays. Its
correspondence, work requests and relays stay where they were: what waited to
be delivered to it fails, and a relay proposed to it alone is declined.

An agent's own record can be seen from every environment whose profile shares
its login. While one environment runs or keeps asleep a session on a record,
another refuses to continue it and names the environment that has it.

## The settings

The default environment's settings file lists the others:

```toml
[[environments]]
id = "work"
name = "Work"
```

- `id` is up to 16 lower-case letters, digits and `-`, is unique in the file
  and never changes.
- `name`, optional, is what the environment is called instead of its id. An
  entry with the id `default` names the default environment, which is
  otherwise called `Default`.

The settings of an environment are in `environments/<id>/settings.toml` in the
folder of the default environment's file, in the same format. The tables
`environments` and `link`, the boolean `serve_page` and the string
`sites_address` are the machine's and are read only from the default environment's file. An environment whose file
cannot be read is shown as unavailable with the reason, and the others stay
usable.

An `[env]` table sets environment variables for all that runs in the
environment: its agents, its terminals and its extensions, and so the `git`
and `gh` they run.

```toml
[env]
GH_CONFIG_DIR = "/Users/me/accounts/work-gh"
GIT_CONFIG_GLOBAL = "/Users/me/accounts/work-gitconfig"
```

They are set over the machine's own variables, and a profile's, a shell's or
Neovim's own `env` is set over them. Values are taken as written. What starts
after a change takes it, a stopped session continued included, and extensions
take it when the server starts again.
The default environment may have one too.

A window's changes to the list are written into the file and take effect at
once. A change made to the list by hand takes effect when the server starts
again.

## The stream

An admitted client opens a stream in an environment by putting `@<id>/` before
the stream's name, as in `@work/sessions`. A stream named without it is in the
default environment. One in an environment the machine does not hold is reset
with a reason. The `server`, `pairing`, `environments` and `site` streams are
the machine's own and are opened without it.

The `environments` stream carries one request and its answer, each a JSON
object followed by a newline:

```json
{"op":"list"}
{"op":"watch"}
{"op":"add","id":"work","name":"Work"}
{"op":"rename","id":"work","name":"Office"}
{"op":"delete","id":"work"}
{"op":"move_workspace","from":"default","to":"work","path":"/home/me/project"}
```

`name` is optional in `add`. Each but `move_workspace` is answered with the
list as it then is, the default environment first, or with a refusal. A
`watch` is answered with the list, and again each time it changes until the
client ends the stream:

```json
{"op":"environments","environments":[{"id":"default","name":"Default"},{"id":"work","name":"Work"}]}
{"op":"refused","reason":"…"}
```

A `move_workspace` moves the workspace at `path` and its sessions, as told
above, and is answered with the sessions moved, each with its code there and,
when that changed, `was`, the code it had; or with a refusal:

```json
{"op":"moved","sessions":[{"id":"…","code":"wxyz","was":"abcd"}]}
```

An entry that cannot be used also has `problem`, the reason. A session's own
connection cannot open this stream, nor a stream in another environment.
