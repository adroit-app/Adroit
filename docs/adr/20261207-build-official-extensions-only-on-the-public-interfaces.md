# Build official extensions only on the public interfaces

Status: Accepted

## Context

Adroit ships extensions of its own, and wants others to be able to write
extensions as capable as those.

## Decision

Adroit's own extensions use only the protocol and manifest every extension
uses, with no way into the core that others lack.

## Alternatives considered

- Give official extensions private hooks into the server. They would be
  quicker to write, but anything they needed would stay out of reach of
  everyone else, unnoticed.

## Consequences

- Whatever an official extension needs, the public interface gains.
- Official extensions are shipped with Adroit and changed with the protocol,
  in the same change.
