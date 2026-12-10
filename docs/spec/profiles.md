# Profile account homes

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
A retained launch keeps its resolved home across continuation, sleep and
native terminal handoff, even after the named profile is changed. Specifying
a home does not copy credentials or sign the account in.
