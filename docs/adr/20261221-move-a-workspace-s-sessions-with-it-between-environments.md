# Move a workspace's sessions with it between environments

Status: Accepted

## Context

The environments of one machine share its files and its user. A workspace
could be moved to another environment, but its sessions stayed behind, so
the move changed only which tree showed the folder. The user moving it meant
to carry the work there.

A running session's host was started with its environment's variables and
given that environment's tools, so it cannot be handed over as it runs. A
sleeping session is only records on disk, and its agent keeps its place
across waking.

## Decision

Moving a workspace moves its sessions with it. Running ones are put to sleep,
moved and woken in the other environment. When any one cannot sleep now,
nothing moves. A moved conversation takes its task timeline and leaves its
correspondence behind.

## Alternatives considered

- Move only what the tree shows, and leave the sessions where they started.
  The work the user meant to move stays behind, still reached by the other
  environment's tools.
- Move running hosts as they are. They would keep the variables, the login
  and the tools of the environment they left, and no longer belong to either.
- Stop the running sessions and let the user continue them in the other
  environment. Each continuation is a new session, and what the agent was
  doing has to be told again.

## Consequences

- A move waits until every running session of the workspace is quiet, and is
  refused while one works or waits on the user.
- A conversation's code can change on a move, when the other environment has
  given it already.
- Messages, work requests and relays never cross environments; what waited
  for a moved conversation is failed or declined where it was.
