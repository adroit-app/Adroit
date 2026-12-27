# Let a parent session speak for the user to its children

Status: Accepted

## Context

One conversation can start others in the folders their work belongs to, but
every session answered to the user alone. Words from another conversation were
information or a work request, never a decision, so each session came back to
the user for approval of what the user had already settled with the one that
started it. Work spread over several repositories left the user moving between
sessions to repeat themselves and to find out how far each had come.

## Decision

A session can have one parent, a session that manages it for the user. What
the parent says there counts as the user's word, and the parent may answer the
questions and permission dialogs of its child's agent. A permission it gives
holds once; only the user gives one that lasts.

A session an agent starts is the child of the one that started it, unless it
is started apart. The user can speak to any child directly, and can give a
session a parent or take it away.

## Alternatives considered

- Have the user approve each decision a parent passes on. The user would be
  asked by every session again, which is what a parent is there to spare them.
- Let the parent decide in words, and leave permission dialogs to the user. A
  child would stop at its first dialog until the user came to it, however
  clearly the parent had approved the work.
- Let a parent answer dialogs with any choice offered. A choice that lasts
  outlives the work the parent judged, and nobody would be asked again.
- Let any session decide for any other. A session that read hostile text could
  then command every session on the machine.

## Consequences

- The user can carry work across repositories through one conversation.
- A parent misled by what it reads can approve in its children what the user
  would have refused. Each child is as exposed as its parent.
- A session can approve in a child what its own permissions would not let it
  do itself, so limiting a session's permissions does not limit what it
  brings about through children.
- Words that come from no parent remain information, or a work request the
  user granted.
