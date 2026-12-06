# Keep the workspace tree in the core and leave version control to providers

Status: Accepted

## Context

Sessions are listed under the workspace and the worktree they work in, which
is part of what Adroit is. Reading and making changes, worktrees and history
belong to git or jj, which the user may or may not use, and which extensions
are to provide.

## Decision

The core keeps the least it needs to place a session in the tree: finding
the repository and the worktree a folder is in, without running git. Anything
more — worktrees made, jj workspaces, changes, diffs and history — comes from
a version-control provider an extension implements.

## Alternatives considered

- Move the tree into the version-control extension too. Without it, sessions
  could not be grouped at all, and the tree would differ with whichever
  extension is on.
- Keep git and jj in the core. Users of neither would carry both, and other
  extensions could not build on a shared provider.

## Consequences

- Making a worktree for a new session moves from the core to the provider.
- Other extensions, GitHub among them, reach the repository through the
  provider, whichever of git and jj is on.
