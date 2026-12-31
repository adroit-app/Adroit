# The tools a session's agent is given

Each session the machine runs gives its agent an MCP server named `adroit`.
Through it the agent works with the machine's other sessions as the user
would in Adroit, and every session it starts or prompts is shown to the user
there like any other. The machine's sessions, terminals and profiles are here
those of the calling session's own [environment](environments.md); no tool
reaches another.

For agents that accept standing instructions, Adroit gives its session rules
through the agent's native instruction channel on every opening or resumption,
including waking a sleeping host. These instructions ask the agent to record
multi-step work on the visible task timeline and keep its progress current,
to show a script's way through many items as a [progress row](progress.md),
to keep the session's name in step with the work whenever it updates the
timeline, to say when a turn ends with the user needed, and to put its
session to sleep unasked once its work is certainly over, otherwise leaving it
awake without asking the user. A session is closed by its agent only when the
user told it to.
They also ask it to stay free for the user to talk to: simple work stays in
the conversation, with the agent's own subagents for its parts, while work that
is complex or takes long goes to a child, also when it continues the
conversation. A session whose conversation turns out to be about one repository,
above all one in scratch, is asked to move there before it starts children in
it, and to stay and start children when the work spans several. Work in a
different context, or in another repository than the conversation is about,
goes to a session already on it or to a new one where the work belongs. The
user is told where the work continues. A child does the work it was given
itself. They tell a session how to manage the [children](families.md) it
starts, and a child to answer to its parent.
They remain separate from the user's messages. Agents without that channel
continue to receive the MCP server's instructions.

The agent can:

- discover the native startup choices of configured agent profiles in an
  intended folder without creating a conversation or sending a turn;
- list the machine's sessions, each with its folder, its agent, its recorded
  opener and whether it
  runs, waits on the user, or was stopped or released, the calling session
  marked, and for a running one the files its agent edited lately, apart from
  those it changed through shell commands; the list can be narrowed to a
  repository across its worktrees, or to a folder and the folders below it;
- start a session with a first prompt, in a folder and with an agent it
  names, or else in its own folder with the machine's default profile, and in a new worktree
  when it names one;
- queue a peer message or work request for another session without waiting
  for its answer;
- read the last messages of a session's conversation: what was
  prompted and what its agent answered, in words;
- record and read its own task timeline, with weighted steps, progress and
  revision history that continue with the conversation;
- show the user how far a script is that handles many items, as a
  [progress row](progress.md) the script itself moves;
- name its own session for its work, while preserving a name the user gave it;
- say that its turn ends with something the user has to answer, decide or do,
  so that its session stands as waiting on the user until the next prompt or
  turn, and take that back before the turn is over;
- see how the sessions it manages stand, answer what they ask, and bring one
  back that ended;
- move its own session to another folder once the turn it is in is over, as
  [below](#moving-to-another-folder);
- put its own session to sleep once the turn it is in is over, or be told why
  it cannot; a prompt that arrives before then keeps the session awake;
- close its own session, receiving the answer before its process stops and
  keeping the stopped conversation available to continue;
- stop a session's agent, keeping the session to be continued; with no
  session named, its own, once it has been told so.

Repository filtering uses the identity supplied by the owning version-control
provider, rather than the workspace's display group. Folder filtering remains
available without version-control providers. Both filters together narrow
the same list, following the folders' links.

Reading a stopped or sleeping conversation does not start its agent. When a
host ends before answering a read, the committed cached conversation remains
readable. An incomplete final log entry is never shown or rewritten.

A session cannot prompt itself. What a tool cannot do is told to the agent as
the tool's error.

Peer messages identify their authenticated sending session separately from
their body and confer no user permission, unless they come from the session's
[parent](families.md). The receiving host waits for the
root turn and its user questions to finish before submitting queued prompts
in order, but not for work the agent left running in the background.
Acceptance acknowledges the queue, not the agent's completion.
Acceptance means the machine has retained the correspondence, including the
sender and recipient as they were named then. Disconnecting the sender or
restarting the server does not cancel it. The receiving host records native
acceptance separately from completion of the agent's turn. An interrupted
handover whose result cannot be established stays visible as uncertain and
is not automatically repeated.

Each launch has a private credential, passed to the MCP process through its
environment and kept in its session record, readable only by the owner.
The machine authenticates the credential through Adroit Link and determines
the calling session itself; a session id alone grants no authority. Stopping
or releasing a session invalidates its credential. Session connections accept
only MCP tools, never pairing, settings, arbitrary ACP messages or file access.

When a native client identifies the thread of a tool call, only the session
host's own conversation may act for the session. Subagents may read sessions,
how their parent's children stand, conversations and their parent's timeline but cannot change its plan or names,
start, message or stop sessions as their parent.
Clients that supply no thread metadata keep their existing behaviour.

The MCP process survives a machine server restart. An operation that loses
its connection is reported as failed and is never retried automatically;
later calls connect to the restarted server. A session host run on its own,
outside a server, gives its agent no such server.

The `request` tool takes `to` and `body` and returns a JSON receipt with
`sent` (the retained message id), `taken_up` (the current work-request policy),
and an optional explanatory `note`. The recipient checks the policy again
at handover as described in [work requests](work-requests.md).

Each `sessions` entry includes `opened_by`: the authenticated opener's
`code`, `session`, nullable `name` and `cwd`, as recorded when the conversation
was opened through MCP, or null when no opener was recorded. It belongs to
the retained conversation, so stopping it, replacing its host or restarting
the server does not change that identity snapshot. An entry whose
name the user gave carries `named_by_user`, as does one `children` answers,
and `rename_session` refuses to replace that name.

The `propose_relay` tool takes `to`, an array of recipient codes, and `body`.
It returns `proposed`, the retained proposal id, `to`, the resolved parties,
`sent`, the correspondence ids already queued, and an explanatory `note`.
Words that repeat a direct user prompt are queued at once; any other words
queue nothing until the user's window approves them, as described in
[relays](relays.md).

`start_session` accepts an initial `name` and a `base` revision for its named
new worktree. The revision uses the owning version-control provider's syntax.
A base without a new worktree, or an invalid name, refuses the start before
creating a launch. The initial name is agent-provided and preserves any name
the user gives the session.

A session in [scratch](scratch.md) is refused a child in a folder outside
scratch, or in a new worktree of one, until it has moved there or says with
`stays_in_scratch` that it stays, as when the work spans several repositories.
Nothing starts on a refusal. A child in scratch, and any child of a session
that is not in scratch, start as before.

A started session is listed in Adroit without opening a tab or moving a
window; the user opens it from the list.

`models` accepts optional `profile` and absolute `cwd` filters. Omitted filters
read every configured profile in the calling conversation's folder. It returns
`profiles`, whose entries contain `id`, `agent` and the unchanged native
`options` snapshot. Pass the profile id as `start_session.agent`. An unsupported
probe has null options; an unavailable profile also carries an `error`, without
exposing its launch settings. An unknown profile or invalid folder refuses
discovery. Subagents may read these choices.

`start_session.profile` selects a configured agent profile by id. When `agent`
is also supplied, that profile must be of the named kind or have that id. An
agent without a profile first selects an exactly matching configured profile
id. Otherwise it selects the machine default when it is of that kind,
otherwise the first configured profile of that kind.
Without either selector, the machine uses the
top-level `default_profile` setting. When unset, `claude` is preferred when
configured, otherwise the first profile by id. The calling session's profile
is never inherited. Unknown or inconsistent selectors refuse the launch before
creating a worktree or starting a host. `default_profile`, when set, must name
a configured entry in the settings file's `agents`.

`start_session.model` names an exact value offered by the profile's native
model option in the intended folder. An unknown model refuses the launch.
When the profile offers several models and none is named, nothing starts, and
the refusal lists them with the names and descriptions the agent gives them: the
session that starts another chooses the model that fits the work. An agent whose
models cannot be listed starts with its own default, as does a session a person
starts from a window or the command line without naming a model.
Adroit confirms the native setup's actual model before sending the first
prompt. If the agent substitutes another model or cannot confirm its choice,
the tool reports the already-started session's id and sends no first prompt.

`start_session.permissions` carries acp-adapter's native launch permission
profile unchanged: `default`, `read_only`, or a provider-specific custom
object. Adroit does not interpret native policy fields. The adapter must
advertise support and acknowledge the requested profile before the first
prompt. Model discovery uses the same profile in the actual working folder.
Unsupported or unaccepted profiles refuse the launch. This selects native
launch policy and grants no pending user approval; the provider's scope and
limitations still apply.

A successful `start_session` returns `id`, its retained `code`, its nullable
`name` and its actual `cwd`, including the new worktree when one was requested.
The first prompt is a [work request](work-requests.md) from the calling
conversation, so the result also carries `taken_up` and the optional `note` of
a `request` receipt.

## Moving to another folder

`move_session` has the calling session go on in the existing folder `cwd`, or in
a new `worktree` of its repository made on an optional `base`, as
`start_session` makes one. It returns the folder in `to`, and in `user_is_asked`
whether the user has to allow the move, which they do unless the session works
in [scratch](scratch.md). They are asked as for any permission of the agent's,
and a [parent](families.md) may answer for them.

The move is made once the turn is over and the user needs to answer nothing.
The agent then goes on without being prompted: Adroit tells it, in its
conversation, that it works in the new folder, or why it was not moved. A turn
the user cuts short takes the move back without a word, and so does a move the
user makes to another folder meanwhile. A second call takes the place of the
first, and withdraws what the user was asked for it. A planned move outlives a
restart of the server.

A move that cannot be made for a reason known at once is refused by the tool:
to no existing folder, to the one it works in, or for an agent that cannot take
its conversation elsewhere.

A worktree made for a move that does not come about is taken back only while it
is as it was made, with nothing changed, added or committed in it, and nothing
runs in it. Otherwise, or when that cannot be told, it stays, and the session is
told where it is.

## Managing children

A session started through `start_session` is the caller's child, and the result's
`child` is true. With `independent` true it is not, and answers to the user
alone. In `sessions`, `parent` is the code of the session that manages one, and
is absent where none does.

`children` lists the caller's children: what `sessions` tells of each, the
questions its agent waits on in `asks`, the progress of its plan, and for how
long a working one gave no sign. With `id` it tells of that child alone, with
its whole plan.

`answer_child` answers the `question` that the child `id` waits on: a
permission with `option`, one of the choices that hold once; a form with
`content`; or either with `decline`. A question already answered, or no longer
asked, is refused.

`continue_session` continues the child `id` when it was interrupted, failed or
was closed. It returns the `session` it goes on in and its `code`, and sends
nothing to it.

## Terminal tools

`terminals` lists the machine's terminals. `start_terminal` takes a `name`
that says what the terminal is for, which Adroit lists it by, and optional
`cwd`, an argv array `command`, `cols` and `rows`; omitted choices use the
calling conversation's folder, the user's shell and an 80 by 24 terminal.
It returns the listed terminal's metadata, whose `session` is the calling
conversation's code. `stop_terminal` ends the terminal
named by `id`. Starting a terminal lists it in Adroit without moving a window.

`terminal_screen` reads the terminal named by `id`, returning `rows` of
plain `text`, their native `row` coordinates and whether each row is
`continued` from a soft wrap. `history` includes retained scrollback; `last`
bounds the tail, defaulting to 100 and limited to 2000 rows. Reading does not
attach or scroll a window. Incomplete or unavailable captures are errors.

`terminal_input` pastes optional `text`, then sends `keys`, an array of native
chords such as `enter` or `ctrl+c`. No Enter is implicit. Optional `wait_ms`,
between 1 and 5000, watches for native OSC 133 command completion before
writing, including a command that finishes immediately. Its result contains
`status`: `sent`, `completed` with nullable `exit_code`, `not_taken`,
`timed_out` or `session_ended`. A timed-out command may still run; an
unconfirmed write is never repeated automatically. Programs without command
marks can receive input but cannot report command completion this way.

`watch_terminal` has the calling session told in its own conversation when the
terminal named by `id` ends or, with a `pattern`, a regular expression, when
its visible screen shows a row the pattern matches. A row already shown counts;
one that scrolls away between two looks, about a second apart, is missed. The
session is told once, in a [notice](correspondence.md) that wakes it when it
sleeps and quotes the row as the program's output, and the watch is then over.
Watching a terminal again replaces the session's watch on it. `cancel` ends the
watch without a word, as does the session's own `stop_terminal`, while a
terminal that anyone else ends is told of as ended. A restart of the machine's
server ends every watch, and no session is told of that.

Terminal input is an agent action. It does not record the user's words or
clear a relay guard. Subagents may list terminals and read their screens;
they cannot start, type into, watch or stop them as their parent.
