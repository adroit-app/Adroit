# Ask the user before an agent leaves a folder they chose

Status: Accepted

## Context

An agent can move its own session to another folder, where other instructions,
hooks and settings apply and other files can be written. A session in scratch
was given no place to work, so finding one is part of what the user asked for.
One started in a repository was put there on purpose.

## Decision

When an agent moves its session out of a folder chosen for it, the user allows
the move first. Out of scratch, the agent moves without asking.

## Alternatives considered

- Ask for every move. The user would confirm again and again what starting in
  scratch already left to the agent.
- Never ask. An agent misled by what it reads could take a session from the
  repository it was given to another, whose hooks then run.

## Consequences

- An agent misled in scratch can take the session to any folder of the
  machine unasked.
- Whoever answers for the user in a session, as its parent does, can allow its
  move.
- A move the user makes needs no further answer.
