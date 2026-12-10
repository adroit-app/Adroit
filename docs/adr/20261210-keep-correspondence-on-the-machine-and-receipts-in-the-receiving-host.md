# Keep correspondence on the machine and receipts in the receiving host

Status: Accepted

## Context

A sender and the machine server can both go away while a receiving agent is
working. A process-local prompt queue cannot tell a replacement host whether
an interrupted handover reached that agent.

## Decision

The machine owns the correspondence. The receiving host commits native
insertion receipts to the same store, independently of the sending connection
and the machine server. An unproven handover remains uncertain instead of
being repeated automatically.

## Alternatives considered

- Keep the sender connected until delivery completes. The sender's lifetime
  would decide whether another conversation receives its already accepted work.
- Have the server alone observe and save receipts. A server restart would
  lose the distinction between an undelivered message and an accepted one.
- Retry every unacknowledged attempt after restart. Agents need not retain
  enough information to establish that every retry is a duplicate.

## Consequences

- Both conversations read one retained correspondence record.
- A replacement host needs exclusive ownership of its conversation's inbox.
- Uncertain delivery can hold later messages until its outcome is resolved.
