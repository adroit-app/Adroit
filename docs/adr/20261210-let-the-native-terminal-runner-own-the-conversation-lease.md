# Let the native terminal runner own the conversation lease

Status: Accepted

## Context

A native agent interface and an ACP agent must not write the same conversation
at once. A terminal creation request can survive the server that sent it, so
discovering no running terminal does not establish that one cannot start later.

## Decision

The process running a native interface in its terminal owns the conversation
lease. Its authority is bound to a revocable generation. Every ACP continuation
started by the sessions manager honors the same lease, including after a
server restart.

## Alternatives considered

- Let the server alone own the reservation. Its death could release a new ACP
  writer while an earlier terminal request still starts the native interface.
- Rely on terminal labels alone. They identify a created terminal but cannot
  exclude one whose creation is still pending.
- Rely on agents to reject concurrent writers. That protection is not shared
  by every agent and would detect the conflict after Adroit attempted it.

## Consequences

- A delayed terminal launch must validate its authority before starting an
  agent, and revocation is serialized with agent startup.
- Native interfaces run through an owned helper that survives server restarts.
- Adroit must account for a native child that outlives its helper before
  admitting another writer.
