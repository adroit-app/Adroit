# Have Adroit run tailscale serve for web pages when the user turns it on

Status: Accepted

## Context

A browser on another device shows a machine's web pages only once the machine
has a second HTTPS address. The user had to type a command for that, which
says nothing of what it is for or how to undo it to someone who does not know
what an origin is. The machine's serve configuration is the user's own, and
may hold entries Adroit knows nothing of.

## Decision

A switch in Adroit has the machine run `tailscale serve` for the second
address, and take it away again. Adroit changes that configuration only when
the user turns the switch, and only for the entry it made itself. It never
opens the address to the internet with Funnel, and never raises its
privileges.

Adroit otherwise depends on Tailscale for nothing: an address of any other
HTTPS proxy can be given, and then goes before the switch.

## Alternatives considered

- Show the command and leave it to the user. Who does not know why it is
  needed cannot judge it, and cannot tell later whether it still holds.
- Set it up whenever the server starts. It would open a port nobody asked for,
  and put back what the user took away.
- Get a certificate and serve HTTPS from Adroit itself. That takes a name and a
  certificate for each machine, which is what Tailscale already gives.

## Consequences

- Adroit has to follow what Tailscale's command line takes and prints.
- An entry made by hand is shown but not removed, even when it does the same.
- What Tailscale refuses stays refused, and the user is told what to do on the
  machine.
