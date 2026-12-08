# Authenticate agent connections as their session

Status: Accepted

## Context

An agent needs tools for other sessions, but local registration gives it the
same authority as the user's window. A caller-supplied id does not identify
which session is acting.

## Decision

Agent connections authenticate as their launching session with a private key,
and expose only the MCP tools of that session.

## Alternatives considered

- Trust the session id supplied by the agent. Another session can name it.
- Reuse window connections. They also allow pairing and settings changes.

## Consequences

- The machine derives the caller from the authenticated key.
- Session launches keep private credentials and invalidate them when stopped.
- Agents and windows have separate entrances to the machine.
