# Open Adroit Link in the desktop shell and carry its streams to the page

Status: Accepted

## Context

A browser reaches a machine over WebSocket with a key it keeps in the page,
and must be paired first even with its own user's machine. The desktop app
has a process of its own beside the page, which can reach the machine's
local socket, where this user's clients are admitted with no pairing, and
can keep a key out of the page's reach.

## Decision

In the desktop app, the shell opens Adroit Link to every machine, and the
page opens and uses streams through the shell, which carries their messages
to and from it.

## Alternatives considered

- Run the browser's link in the desktop page too. The app would have to pair
  with its own user's machine, and its key would live where any script in
  the page can read it.

## Consequences

- The page reaches the link through an interface the browser and the desktop
  each implement.
- The app links to its own machine as soon as that machine's server runs,
  with no pairing.
- A key the desktop pairs other machines with is kept by the shell, never
  by the page.
