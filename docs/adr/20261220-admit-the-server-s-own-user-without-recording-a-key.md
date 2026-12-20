# Admit the server's own user without recording a key

Status: Accepted, supersedes
20261129-register-the-server-s-own-user-without-pairing.md

## Context

The server admitted a client of its own user on the machine's local socket
without pairing, and recorded the client's key beside those of paired
devices. Such a client needs no lasting key and makes a fresh one for each
link, so the record grew with every link. The user could not tell the devices
they had paired from their own machine's past links, nor which were safe to
forget.

## Decision

A link that arrives on the server's local socket from a process of the
server's own user is admitted without pairing, through the same handshake as
a remote link, and its key is not recorded. Only a device that paired is.

## Alternatives considered

- Record the key, and have each local client keep one. Every local program
  would need a place for a secret that admits nothing: the socket's peer
  credentials already say who connects, and forgetting the key would not keep
  the user out.
- Record it and hide it from the list. The record would still grow, and the
  key would still be admitted from elsewhere.

## Consequences

- The paired devices are exactly what the user allowed, and forgetting one
  always ends its access.
- A key that linked locally is not admitted over the network until it pairs.
- Local and remote clients share every code path past admission.
- The server's state folder must be readable by its user alone, since its
  fingerprint and socket are there.
- On Windows, where peer credentials work differently, local links need their
  own check.
