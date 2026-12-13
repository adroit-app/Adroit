# Let extensions ask their host for the machine's agents

Status: Accepted

## Context

A machine's agents are profiles the user sets up, each with an id of the
user's and its own program, folder and environment. A window names an
agent's account by the profile's id. An extension that reads something of
an account, such as its usage limits, has to know which program and folder
that id stands for, and the agents change while the machine runs.

## Decision

An extension asks its host for the machine's agents, each as adroit-chat
describes it, and the host answers with the agents as they are when asked.
Only an extension whose manifest declares the permission to be told them
is answered.

## Alternatives considered

- Let the extension read the settings file the server runs with. Only
  Adroit's own extensions would know where and how it is kept, which
  20261207-build-official-extensions-only-on-the-public-interfaces.md rules
  out.
- Hand the agents over with the settings when the extension starts. They
  would be stale as soon as a profile is changed, and the host would have
  to run every such extension again to change them.

## Consequences

- An extension that needs the agents asks again whenever it needs them
  current; the host keeps no copy of its own.
- A host beside no machine, such as the desktop shell's, has no agents to
  tell, and refuses.
- What an agent is set up with, its environment included, reaches every
  extension permitted to ask.
