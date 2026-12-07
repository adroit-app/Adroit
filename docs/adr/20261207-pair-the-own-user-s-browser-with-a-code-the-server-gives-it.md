# Pair the own user's browser with a code the server gives it

Status: Accepted

## Context

The server admits its own user's clients without pairing, from its local
socket's peer credentials (`20261129-register-the-server-s-own-user-without-pairing.md`).
A browser cannot reach that socket: it links over a WebSocket, which carries no
peer credentials, so the user had to pair a browser on their own machine like
a phone, typing a code the page showed.

## Decision

A command of the server's own user, linked over the local socket, chooses the
pairing code, opens the page with it in the address's fragment, and approves
the request the page then sends with that code. The page pairs with a code its
address gives instead of showing one.

## Alternatives considered

- Admit every link from the loopback address. Any web page the browser opens
  can open a WebSocket to it, and so would drive the user's agents.
- Admit a link from the loopback address whose `Origin` is the server's page.
  A program of another user on the machine can send any `Origin`.

## Consequences

- Pairing keeps one path, SPAKE2 with a code, on the wire; only who chooses the
  code differs.
- The code travels in a fragment, which the browser does not send to the
  server or keep in its history once the page clears it.
- A browser elsewhere still pairs by typing the code it shows.
