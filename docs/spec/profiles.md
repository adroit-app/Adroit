# Profiles

A profile is an agent set up on a machine under an id of its own, as the
adroit-chat crate describes agents. Sessions start with a profile, and the
page names each by the label the machine gives it: the profile's name, or
its kind's.

## The settings

Profiles live in the machine's settings file as an array of `agents`
tables, each an agent as adroit-chat describes it:

```toml
[[agents]]
id = "work"
name = "Work"
kind = "claude"
configDir = "/Users/me/accounts/work-claude"
defaults = { mode = "plan" }

[[agents]]
id = "personal"
kind = "codex"
home = "/Users/me/accounts/personal-codex"

[[agents]]
id = "pi-gpt"
kind = "pi"
model = "openai/gpt-5"

[[agents]]
id = "tool"
kind = "acp"
command = ["my-acp-agent", "--acp"]
env = { TOOL_ACCOUNT = "work" }
```

- `id` names the profile: letters, digits, `-` and `_`, unique in the file.
- `kind` is one of adroit-chat's kinds: `claude`, `codex`, `gemini`, `qwen`,
  `opencode`, `goose`, `antigravity`, `pi`, or `acp` for any program that
  speaks ACP on its standard input and output.
- `name`, optional, is how the profile is called instead of its kind's
  name.
- `program` and `args`, optional, run another program for the kind and add
  literal arguments to it, without shell expansion.
- `env`, optional, sets environment variables over the machine's and over
  those of the [environment](environments.md) the profile is in.
- `defaults`, optional, gives the value each session option starts with, by
  the option's id. A session started with a value of its own for an option
  keeps that value; an option the agent does not offer, or a value it
  refuses, is passed over.
- A kind's own values: `configDir` for Claude Code and `home` for Codex,
  the folder holding the account's sign-in; `model` for Gemini CLI and Qwen
  Code, and, required, for Pi; `command` for `acp`, the program first.

Keys adroit-chat does not describe are passed over. A profile adroit-chat
cannot describe, or whose program cannot be named, refuses the whole file.
Without an `agents` key, each kind that runs by itself and whose program is
on the machine's `PATH` is offered under its kind's name; `agents = []`
offers none.

A profile's account folder is not the session's working folder nor the
machine user's home, and setting one copies no credentials and signs no
account in.

## Editing

An admitted window can list, create, edit and remove the machine's
profiles and choose the default. A new session's form has the default chosen
at first, and a peer launch that names no profile uses it, as
[starting a session through MCP](mcp.md) says, also of when none is set. Edits preserve
unrelated settings and comments. Creating the first profile writes the
profiles offered until then into the file; removing the selected default
clears that selection.

Settings has a Profiles page for the connected machine. Saving is explicit;
invalid definitions and refused stale saves keep the user's form values.
Reload reads the saved definitions again. Displaying or saving a definition
does not execute its program. A profile the client cannot edit is shown
read-only; keys from a newer server are kept when editing a profile of the
same kind.

The `profiles` stream returns a catalog with its revision and each
profile's id, label, definition as adroit-chat describes it, and revision.
An `edit` request echoes the catalog revision and carries a `save`,
`remove` or `default` change. Stale edits are refused rather than
overwriting a newer profile. Invalid definitions and missing settings files
are refused without changing or creating the file.

## Launching

A running server reads profile changes for future discovery and launches
without restarting. A launch's model discovery and setup use one catalog;
changing the file while that operation runs cannot switch its account. An
unreadable settings file refuses new profile operations rather than
choosing a default account. Existing conversations remain readable and
stoppable.

Native history selections carry an opaque `profile_revision`. Clients echo
it in `options` and `start` requests that name a native `resume` id. If the
profile changed since discovery, the operation is refused before contacting
the agent. A retained launch keeps the agent it started with across
continuation, sleep and native terminal handoff, even after the profile is
changed.

The session host is told its agent privately, never on its command line or
in its environment.

## Accounts

Checking sign-in and opening a sign-in terminal are explicit actions on a
saved profile, so unsaved changes must be saved or reloaded first. Account
`status` and `login` requests name a profile and echo its revision; a
changed profile is refused before contacting the agent or starting a
terminal.

Status says whether the profile's account is signed in, as adroit-chat
reads it from the agent's own program: `signedIn`, `signedOut` or
`unknown`, without opening a conversation or starting a session host. An
unavailable program or unreadable state is unknown rather than signed out.
It is offered for the kinds adroit-chat reads a sign-in state of; for
another kind the request is refused.

Login returns a terminal at the requested dimensions, in the serving user's
home folder, running the sign-in adroit-chat starts for the profile's kind.
The terminal's command names the profile by its id alone; the sign-in reads
the profile from the settings the machine's server runs with, and keeps its
terminal input, output and exit status. Session idle and sleep preferences
do not apply to these account operations.

A conversation whose agent waits for a sign-in offers the same login for that
agent's profile, and checks its status before going on: an account still
signed out is said to be so. A session runs with the profile as it was when it
started, so once the profile has changed its sign-in is not offered for that
session.
