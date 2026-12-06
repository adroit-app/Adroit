# Let extensions contribute only data the core draws

Status: Accepted

## Context

Extensions run as processes outside the window, and the window is moved
around with Vim's grammar everywhere. Screens an extension drew itself would
each move their own way, and would bring code into the window.

## Decision

An extension adds to the window only by declaring data in kinds the core
defines — nodes of the tree, sections of the details, meters, commands,
settings — and by answering for what it declared. The core draws all of it.

## Alternatives considered

- Let an extension draw its own screens in a sandboxed frame. Each would need
  its own keys, would look apart from the rest, and a frame is not available
  on every build alike.

## Consequences

- Every extension's contribution moves with the same motions and commands.
- A contribution the core has no kind for cannot be made until the core gains
  one.
- Content to read — text, Markdown, diffs, images — is handed to the core's
  viewers.
