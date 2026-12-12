# Answer the Chat's host requests where each belongs

Status: Accepted

## Context

adroit-chat's Chat asks its host for what a page cannot do itself: the
paths under the session's folder for `@` completion and for resolving a
clicked path, opening a file or a link, choosing images to attach, the
clipboard and the share sheet. adroit-chat serves every one of these, but
it serves them on the machine its host runs on. In Adroit the session's
files are on the machine the session runs on, which may be far from the
user, while opening, choosing and copying are for the user, at the window
they are looking at.

## Decision

Each request is answered where what it is about is. Requests about the
session's files are answered by the session's machine. Requests that open,
choose or copy something for the user are answered beside the user's
window: by the desktop app's shell around it, or, in a plain browser, by
the page itself as far as a page can. A machine never opens, chooses or
copies anything for a window.

## Alternatives considered

- Let the session's machine answer every request, as adroit-chat's own
  host does. A file or link would open, and the clipboard change, on a
  machine the user may not be at, and any admitted device could make it
  do so.
- Answer every request beside the window. The window does not hold the
  session's files when the session runs on another machine, so `@`
  completion would have nothing to offer.

## Consequences

- The machine serves the Chat's path requests over Adroit Link, and refuses
  every other request the Chat makes of a host.
- A window on the desktop sends the rest to the desktop app's shell; a
  browser does without the ones a page cannot do, such as the system's file
  dialog.
- A file the user clicks in a session on another machine cannot be opened
  in a program of the user's machine; it is shown where the window shows
  that machine's files.
