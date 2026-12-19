# Build the browser page into the server's program

Status: Accepted

## Context

The server served the browser page only from a folder named when it started.
The installed app came with no such folder, so a user had to build the page
and change how the service runs, and keep the two at the same version by hand.

## Decision

The program that serves carries the browser page of its own version inside it.

## Alternatives considered

- Ship the page as files beside the program. Each way of installing Adroit
  puts them elsewhere, the server has to find them, and an update can replace
  one without the other.
- Let the server proxy a page hosted on the web. Whoever hosts it could alter
  it, and a machine away from the internet would serve none.

## Consequences

- A server and the page it serves are always of the same version.
- The page is built before the program, which grows by the page's size.
