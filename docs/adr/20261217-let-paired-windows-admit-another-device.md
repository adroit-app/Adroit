# Let paired windows admit another device

Status: Accepted

## Context

A user may have Adroit open on a paired phone while a new browser needs
access. Returning to the machine for every device defeats remote use.

## Decision

An authenticated, already paired window may open pairing, approve another
device by its code, and forget paired devices, just as the machine's own
user can. An agent connection retains only its session's MCP authority.

## Alternatives considered

- Restrict approval to the machine's own user. A paired remote window cannot
  help the user connect another device.
- Enrol a requesting device automatically. A request does not establish the
  user's intent to trust it.

## Consequences

- Trusting a window includes trusting it to manage device access.
- A notification of a request grants no access; admission still requires an
  explicit code confirmation.
