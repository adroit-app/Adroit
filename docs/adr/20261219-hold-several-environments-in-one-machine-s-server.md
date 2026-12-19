# Hold several environments in one machine's server

Status: Accepted

## Context

A user works in contexts that share a machine but not their sessions, agents
or settings, such as an employer's work and their own. A machine's server
keeps one set of each, so the contexts mix in one list, and one machine cannot
be set up differently for each. The word profile already names how an agent is
set up.

## Decision

A machine's one server holds several named environments. Each environment has
sessions, terminals, agent profiles and work settings of its own. The key, the
pairing and the way to reach the server belong to the machine and are shared
by all of them. An environment organizes work; it is no boundary of
permission.

## Alternatives considered

- Run a server for each environment. Each would need a service, ports and
  pairing of its own on every device, and adding an environment would become
  administering a server.
- Tell contexts apart by agent profiles alone. A profile separates accounts,
  but the sessions and the other settings would still be mixed.
- Let each window filter one list by a label. The settings would stay shared,
  and every window would have to be taught the labels.

## Consequences

- A device paired with a machine reaches every environment on it.
- Whatever a client asks of a machine's work names the environment it means.
- Agents in different environments run as the same user and can read the same
  files.
- The work a machine already has needs an environment to belong to.
