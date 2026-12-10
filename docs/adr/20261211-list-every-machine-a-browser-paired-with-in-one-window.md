# List every machine a browser paired with in one window

Status: Accepted

## Context

A user works on more than one machine: a desktop, a server, a virtual
machine. Each machine serves its own sessions and terminals, and a browser
pairs with each one separately. Opening one page for each machine scatters
the work that waits on the user across tabs.

## Decision

The page lists every machine its browser paired with: the one that served it,
and others the user adds by their address. It links to each on its own, with
the browser's one key, and draws each machine's work under a heading of its
own. The list is kept in the browser, not on any machine.

## Alternatives considered

- Let the machine that served the page reach the others for it. That machine
  would have to be paired with every other one and hold the way in to all of
  them, and losing it would lose them all.
- Keep the list on a machine for every browser to read. A browser on another
  machine pairs on its own, so a list kept elsewhere names machines it cannot
  reach.

## Consequences

- A machine that cannot be reached leaves the others usable.
- Every machine the page adds must be reachable from the browser as the page
  itself is: over HTTPS.
- Whatever a window shows names the machine it came from.
