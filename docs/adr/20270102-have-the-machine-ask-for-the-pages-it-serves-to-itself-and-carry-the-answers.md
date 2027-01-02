# Have the machine ask for the pages it serves to itself and carry the answers

Status: Accepted

## Context

What an agent builds is often tried out as a web page its machine serves on
localhost. A window on another computer, or a phone, reaches that machine
over Adroit Link alone, so the page cannot be seen where the user is.

## Decision

The machine makes a shown page's requests and connections itself, and Adroit
Link carries the answers. The window's own web engine draws the page from
them, in the same way in the desktop app and in a browser, a phone's
included.

## Alternatives considered

- Forward the port to one on the user's computer. A browser cannot listen on
  one, so a phone would have none of it.
- Draw the page on the machine and send pictures of it. Typing, selecting,
  scrolling and accessibility would be those of a picture, and every machine
  would need a browser of its own.
- Serve the machine's ports on the network through a proxy. Each page would
  be opened to others than the user, and set up one by one.

## Consequences

- A page is seen wherever a window is, with nothing installed there.
- Whoever a machine admits can ask its localhost for anything, as they
  already can from a terminal there.
- What a web engine does without asking the window cannot be carried.
