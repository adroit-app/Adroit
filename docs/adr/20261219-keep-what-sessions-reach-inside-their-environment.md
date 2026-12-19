# Keep what sessions reach inside their environment

Status: Accepted

## Context

A session's agent can list, read, start and prompt the other sessions of its
machine. Once a machine holds several environments, an agent working in one
context could carry its words into another, where the user keeps them apart.

## Decision

The tools a session's agent is given reach only the sessions and terminals of
the session's own environment.

## Alternatives considered

- Reach every environment, and name the environment of each session. An agent
  that searches the list would read the other context without being asked to.
- Let the user open one environment to another. It adds a permission to
  manage before anyone has needed to cross.

## Consequences

- The user, not an agent, carries words from one environment to another.
- The machine takes the environment from the authenticated session, never
  from what the agent says.
