# Write in Adroit's own editor with Monaco

Status: Accepted

## Context

Adroit's own editor is for small changes where no other editor is at hand, in
the desktop app, a browser or on a phone. A plain text area has no colouring,
no search and no line numbers.

## Decision

Adroit's own editor writes in Monaco, the editing component of VS Code. On a
device used by touch, which Monaco does not support, it writes in a plain text
area.

## Alternatives considered

- A plain text area everywhere. It is enough for notes and poor for code.
- CodeMirror. It is smaller and works by touch, but its search and editing
  commands are further from what most users already know from VS Code.

## Consequences

- The page grows by several megabytes, which a window loads only once a file
  is opened in the editor.
- What is written by touch is not coloured.
