# Keep closed sessions in an archive until the user deletes them

Status: Accepted

## Context

A session that was stopped stayed among the running ones of its workspace, so
the tree filled with work that was over, and forgetting it was the only way to
clear it. Forgetting deletes its log, which nothing brings back. Sessions
stopped for some weeks were deleted unasked for the same reason: nowhere else
kept them out of the way.

## Decision

A session leaves its workspace when it is closed and is kept in one archive for
all workspaces, where it can still be read and continued. Only the user
deletes a session. A session left untouched for long is closed, never deleted.

## Alternatives considered

- Keep closed sessions in their workspaces and hide them behind a filter. A
  session whose workspace is no longer in the tree is then found nowhere, and
  past work is looked for by when it was done rather than by where.
- Delete sessions from the archive after a time. What is lost is found out
  only when it is looked for, and logs are small beside what they hold.

## Consequences

- Ending a session's agent for now, putting the session away and deleting it
  are three separate acts.
- The archive only grows until the user deletes from it, so many sessions have
  to be deletable at once.
