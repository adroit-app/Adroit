# Keep how fast windows react on the user's own machine

Status: Accepted

## Context

Adroit became slow in ways no test showed: only with many conversations open,
only while agents answered, and only in the browser engine of the desktop app.
Each time, the slow part had to be found again by hand, on a copy of real work.

## Decision

Every window measures its reactions as it is used, and the user's own machine
keeps the measurements for whoever works on Adroit there. They are never sent
to Adroit's authors or to anyone else, and hold nothing the user wrote or
opened.

## Alternatives considered

- Collect measurements from every user. It would show more machines, but a tool
  that holds its user's work would report on them.
- Measure only in a benchmark. A benchmark measures what somebody already
  thought to be slow, on work made up for it.

## Consequences

- What is slow for a user is known only when that user shares it.
- Measuring runs in every window, so it has to cost next to nothing.
