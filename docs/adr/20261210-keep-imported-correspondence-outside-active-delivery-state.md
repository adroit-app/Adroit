# Keep imported correspondence outside active delivery state

Status: Accepted

## Decision

Imported correspondence is read-only history, separate from active delivery,
work grants, relay approvals and task plans. It is associated with current
conversations only through explicit identity mapping. Importing never sends
messages, authorizes work or applies past decisions to current state.

The source remains unchanged. Conflicting history or identity mappings are
refused rather than silently rewritten or retargeted.

## Alternatives considered

- Replay the old store into current delivery and authorization state. Past
  pending work and permissions would become current actions without a new
  decision.
- Keep a database copy that the application cannot read. The user would lose
  the history beside the conversations it explains.

## Consequences

Past requests, relay decisions and plan changes remain visible without
becoming current instructions or permissions. Migration must establish which
current conversation each old identity belongs to.

## Context

Old Adroit retained correspondence and authorization decisions in its own
store. Some records were never delivered or decided. Their meaning as past
evidence survives migration; their authority to cause future work does not.
