# Take account limits from acp-adapter and show them in an extension

Status: Accepted

## Context

Users want to see how much of an agent account's limits is left. Each agent
tells it differently, and acp-adapter already knows each agent Adroit runs.

## Decision

acp-adapter reads each agent's limits and gives them in one shape. An
extension shows that shape and knows nothing of any agent.

## Alternatives considered

- Read each agent's limits in the extension. Knowledge of each agent would be
  kept in two places, and drift.

## Consequences

- The extension waits on acp-adapter for the limits.
- What a session spends is part of its conversation and is drawn by
  adroit-chat, not by this extension.
