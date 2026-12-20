# Run beside the current Adroit under names of its own

Status: Superseded by `20261221-take-the-name-adroit-and-keep-the-old-one-s-folders-aside.md`

## Context

The current Adroit stays in daily use while this rebuild is made. Both
install a program, keep state, listen on the network and write into agents'
configuration; the same names would let one overwrite or stop the other.

## Decision

Until it replaces the current Adroit, this rebuild uses names of its own: the
`adroit-next` program, state and configuration under `adroit-next`, a port of
its own, and its own terminal host. It writes nothing into agents'
configuration; what agents need is passed when they start. It takes the
current Adroit's names, and imports its state, when it replaces it.

## Alternatives considered

- Share names and stop the current Adroit while trying the rebuild. Daily
  work would stop each time.

## Consequences

- Both can run on one machine at the same time.
- Replacing the current Adroit includes renaming and importing state.
