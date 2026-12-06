# Narrow contributions to the kinds of client that can use them

Status: Accepted

## Context

The same machine is reached from the desktop, a browser and a phone. Some
contributions make no sense on some of them: a command that opens a desktop
program, a meter too wide for a phone.

## Decision

An extension, and each of its contributions, may name the kinds of client it
is for. A window names its kind when it opens the work stream, and the host
sends it only what is for that kind.

## Alternatives considered

- Leave it to each window to hide what does not suit it. Every window would
  have to know every extension.

## Consequences

- The kinds are an open set: a new kind of client is added without breaking
  manifests written before it.
- It decides what a window is shown, not what a client may reach; it is no
  security boundary.
