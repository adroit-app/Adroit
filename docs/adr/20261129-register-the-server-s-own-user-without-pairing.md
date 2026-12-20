# Register the server's own user without pairing

Status: Superseded by
20261220-admit-the-server-s-own-user-without-recording-a-key.md

## Context

Desktop starts a server on its own machine and connects to it. Pairing a client
with a server it started, every time, would ask the user to type a code to
reach their own work.

## Decision

A link that arrives on the server's local socket from a process of the
server's own user is admitted, and its key recorded, without pairing, through
the same handshake as a remote link.

## Alternatives considered

- A separate unauthenticated local protocol. Local and remote would differ, and
  every feature would be built twice.
- A token file the client presents. It adds a second secret beside the keys,
  and the socket's peer credentials already say who connects.

## Consequences

- Local and remote clients share every code path past admission.
- The server's state folder must be readable by its user alone, since its
  fingerprint and socket are there.
- On Windows, where peer credentials work differently, local links need their
  own check.
