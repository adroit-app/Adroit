# Find remote repositories through machine extensions

Status: Accepted

## Context

The picker knows local work folders and addresses ghq can clone. Finding an
address on a hosting service depends on that service and the machine's login.
These are not facts the core should own.

## Decision

Machine extensions interpret remote repository queries and offer choices.
The core owns local matches, validates chosen addresses and keeps the
interactive clone in the machine's terminal host.

## Alternatives considered

- Teach the core each hosting service. Its account rules and query language
  would become part of the core whenever another service was added.
- Have each extension clone repositories itself. This would move a shared
  terminal lifecycle into every service and split the user's way of starting
  work by where a repository was found.

## Consequences

- Another service can be added without changing the picker or its clone flow.
- Turning off a service's extension removes its search. Local folders and
  addresses ghq can clone remain available.
