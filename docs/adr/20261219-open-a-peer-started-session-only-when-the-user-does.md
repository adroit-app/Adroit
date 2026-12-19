# Open a peer-started session only when the user does

Status: Accepted. Supersedes 20261210-let-each-window-choose-whether-to-reveal-a-peer-started-session.md.

## Context

A window showing the conversation that opened a session showed the new session
in its place. The user was reading or writing in the opener, and was taken
from it each time its agent started other work.

## Decision

A session an agent starts is listed and nothing more. Only the user opens it
in a window, and an agent has no way to ask for that.

## Alternatives considered

- Open the session in a tab without selecting it. Tabs the user never asked
  for pile up among the ones they opened.
- Let the agent choose for each start. Whether to be interrupted is the
  user's choice, and an agent cannot know what they are doing.

## Consequences

- The user finds a new session in the list, or where its opener mentions it.
