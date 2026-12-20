# Let servers announce themselves on the local network

Status: Accepted

## Context

To add a machine, the user had to find out its address and type it. The
address can change whenever the network hands out another one, and the machine
is then lost until it is added again.

## Decision

A server that links devices over the network announces itself there by
multicast DNS, with its key's fingerprint and its machine's name, unless its
user turns that off. The desktop app offers the machines it hears. What is
heard only says where a machine may be: it is paired with and linked to by its
key, as one whose address was typed.

## Alternatives considered

- Scan the network for servers. It is slow, misses other ports, and looks like
  an attack to the networks that watch for one.
- Keep the addresses on a server every machine reaches. Adroit has no
  such server, and machines on one network need none.
- Announce only while pairing is allowed. A machine paired before could not be
  found again at a new address.

## Consequences

- Anyone on the same network can learn that a machine runs Adroit, its name
  and its key's fingerprint.
- A false announcement can be shown to the user, but cannot link in a paired
  machine's place, and pairs only if the user types its code.
- A browser cannot listen for announcements, so a page still asks for an
  address.
- Networks that do not carry multicast, such as Tailscale's, offer nothing.
