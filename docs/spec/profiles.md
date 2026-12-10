# Profiles

Claude Code, Codex, Pi and OpenCode are available as built-in profiles, through
acp-adapter over ACP v2. Each can override its native program and pass additional
literal arguments. Pi can also choose its initial model. OpenCode's model is
chosen through the startup options it advertises over ACP.

Pi and OpenCode currently use their native environments. Their account status,
sign-in terminal and separate account directories are not available in Settings;
a separate `home` is refused rather than silently ignored. An OpenCode profile's
static `model` is likewise refused in favour of its ACP startup options.

An admitted window can list, create, edit and remove the machine's named
profiles and choose the default used by peer launches. Edits preserve unrelated
settings and comments. Creating the first explicit profile keeps the implicit
built-in profiles; removing the selected default clears that selection.

Settings has a Profiles page for the connected machine. Saving is explicit;
invalid definitions and refused stale saves keep the user's form values. Reload
reads the saved definitions again. Account checks and sign-in use saved native
profiles, so unsaved changes must be saved or reloaded before those actions.
Displaying or saving a definition does not execute its configured program.
Checking sign-in and opening its terminal are explicit actions. A Link
reconnection preserves the current form without reloading its saved values.

Command and argument fields are JSON arrays of literal strings, without shell
expansion. A custom ACP command supplies its SDK revision and manages its own
sign-in. A profile shape the client cannot edit is shown read-only; fields from
a newer server are preserved when editing the same supported profile type.

The `profiles` stream returns a catalog with its revision and each profile's
id, raw definition and resolved launch revision. An `edit` request echoes the
catalog revision and carries a `save`, `remove` or `default` change. Stale edits
are refused rather than overwriting a newer profile choice. Invalid definitions
and missing settings files are refused without changing or creating the file.

Account `status` and `login` requests name a profile and echo its resolved
revision. A changed profile is refused before contacting the provider or
starting a terminal. A login request returns a terminal at the requested
dimensions, using the selected snapshot and the serving user's home folder.

A built-in Claude Code or Codex profile can name its own native account
directory with `home` in `[agents.<profile>]`:

```toml
[agents.work]
adapter = "claude"
home = "~/accounts/work-claude"

[agents.personal]
adapter = "codex"
home = "~/accounts/personal-codex"
```

The directory holds that provider's login, configuration and native history;
it does not change the working folder or the machine user's home. It must
be an absolute path or a path under `~/`, expanded on the machine serving
the profile. Empty and relative values are refused. Omitting `home` keeps
the provider's normal account selection.

Startup-option discovery and new sessions use the selected profile's home.
A running server reads profile changes for future discovery and launches
without restarting. A launch's model discovery and setup use one configured
catalog; changing the file while that operation runs cannot switch its account.
An unreadable settings file refuses new profile operations rather than choosing
a default account. Existing conversations remain readable and stoppable.
Native history selections carry an opaque `profile_revision`. Clients echo it
in `options` and `start` requests that name a native `resume` id. If the profile
definition changed since discovery, the operation is refused before contacting
the agent; the user must select the conversation again. This binds the configured
profile, not changes made inside the provider's account directory.
Conversation identities are scoped to the saved profile definition. Existing
cached launches preserve their codes. A legacy native-history mapping whose
launch cache was already removed has no verifiable account context; continuing
it gets a new code while its old code and correspondence remain unchanged.
A retained launch keeps its resolved home across continuation, sleep and
native terminal handoff, even after the named profile is changed. Specifying
a home does not copy credentials or sign the account in.

The session host can inspect a built-in profile with `--account-status` or sign
in with `--account-login`, together with its usual `--adapter` and native profile
arguments. Both use the provider's configured program, account directory and
additional arguments. Status prints the adapter's sign-in state as JSON without
opening a conversation. It describes configured credentials; an unavailable
program or unreadable state is unknown rather than signed out.

Login replaces the helper with the provider's login command, keeping its terminal
input, output and exit status. The user completes the provider's interaction in
that terminal. Account operations do not accept session files, startup metadata
on standard input, native resume ids or saved checkpoints. Session idle and
sleep preferences do not apply to these account operations.
