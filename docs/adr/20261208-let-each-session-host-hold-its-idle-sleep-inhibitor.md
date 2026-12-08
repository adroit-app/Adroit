# Let each session host hold its idle-sleep inhibitor

Status: Accepted

## Context

A session continues when its clients close and when the server restarts.
Its work must not become eligible for idle sleep during those interruptions.

## Decision

Each session host holds the machine's idle-sleep inhibitor for its own
lifetime.

## Alternatives considered

- Hold one inhibitor in the server while it sees running sessions. Restarting
  the server would release it while the sessions continue.

## Consequences

- A server or client restart does not change a running session's inhibition.
- Ending a host releases its inhibition even if the server is unavailable.
