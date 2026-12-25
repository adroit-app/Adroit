# Carry files between machines through the window

Status: Accepted

## Context

A window lists several machines, and the user copies and moves files among
them. Each machine is linked to the window. Machines are not linked to one
another: they may not reach each other, and none has admitted the other's key.

## Decision

The window carries files between machines: one machine sends them to it, and
it passes them on to the other as they come, keeping none. A machine never
links to another machine for this.

## Alternatives considered

- Machines link to each other and send files directly. It would be faster
  between machines close to each other, but every pair would have to be paired
  and reachable, and an agent on one machine would come within reach of the
  other.
- The window hands one machine a permission to fetch from the other. The
  machines would still have to reach each other, which a machine behind a
  router or a tunnel does not.

## Consequences

- Files can be carried between any two machines a window is linked to, with
  nothing more to set up.
- They go over the window's connection twice, and stop when the window closes
  or loses either machine.
- The window reads files by path to carry them, as it does to edit text.
  What it shows still reaches contents only through tickets.
