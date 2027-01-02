# Show a machine's web pages at an origin apart from Adroit's

Status: Accepted

## Context

The window draws pages its machines serve to themselves, whose scripts Adroit
did not write. The window's own origin holds the keys a browser links with,
and in the desktop app the shell's commands. A page's scripts need an origin
that stays theirs, as storage and service workers are refused to one that has
none.

## Decision

A shown page runs in a sandboxed frame at an origin other than the window's.
In the desktop app that is a URL scheme of Adroit's own, with an origin for
each port of each machine. In a browser it is a second address of the machine
that serves the window's page, which gives out only the fixed files that run
the frame. What the page is made of reaches the frame from the window alone,
over the link, and never through that address. The address can be any the
user gives it, and like the page's it is served on localhost for an HTTPS
proxy to stand before.

A frame is never allowed to lead the window that holds it: in the desktop app
the window's document is what may call the shell.

## Alternatives considered

- A frame at the window's own origin. The page could read the keys.
- A frame at the window's own origin, sandboxed out of it. Such a frame has
  no service worker, so nothing could answer what the page is made of, and no
  storage.
- A page hosted for everyone by the Adroit project. Every page shown would
  depend on a site outside the user's machines, and on who keeps it.
- Answering the page's requests at the second address itself. Whoever reached
  that address would reach the machine's localhost.
- A webview of its own in the desktop app. A browser has none, so the two
  would be drawn in two ways.

## Consequences

- A browser on another device needs a second HTTPS address set up once. The
  desktop app, and a browser on the machine itself, need none.
- In a browser, every page shown shares one origin: one can read the others,
  though nothing of Adroit's. An address for each site would keep them apart,
  at the price of setting one up for each.
- What a page's frame tells the window is the page's word. The window takes
  from it only what the page could do by itself.
- A page sees an address that is not its own.
