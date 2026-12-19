# Let each window choose whether to reveal a peer-started session

Status: Superseded by 20261219-open-a-peer-started-session-only-when-the-user-does.md.

## Context

An agent can open a conversation that needs the user's attention. The machine
knows which conversation opened it, but several windows can look at that
machine while their users look at different work.

## Decision

Each window owns whether a foreground peer start changes its selection. The
machine offers the authenticated originating conversation, and a background
start offers no change of selection.

## Alternatives considered

- Have the machine select a session for every window. That would move windows
  whose users are working elsewhere.
- Let an agent address a window. An agent does not know which window the user
  is looking at and should not control that window's selection.

## Consequences

- A window can keep its selection when it is not attending the opener.
- Restoring a window's layout does not replay past requests for attention.
