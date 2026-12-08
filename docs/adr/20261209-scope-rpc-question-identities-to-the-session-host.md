# Scope RPC question identities to the session host

Status: Accepted

## Context

An agent may reuse a JSON-RPC request id after its connection is reopened.
Clients and their queued answers can outlive that connection. Forwarding an
old answer under the reused id could answer a different question.

The decision to carry the conversation as ACP remains in force. RPC routing
identities belong to each connection, rather than to the conversation content.

## Decision

The session host assigns client-visible identities to agent requests and
translates answers and cancellation references at its RPC boundary. Those
identities cannot be reused by a later host or a later question.

## Alternatives considered

- Require agents never to reuse request ids. ACP does not require ids to
  remain unique across connections.
- Invalidate all answers when the server reconnects. A host and its open
  questions can remain alive across that reconnection.

## Consequences

- Delayed answers cannot settle a later question with the same agent id.
- The agent receives its own request ids; clients treat theirs as opaque.
- The conversation remains ACP, without a second permission vocabulary.
