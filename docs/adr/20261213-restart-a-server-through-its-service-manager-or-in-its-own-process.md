# Restart a server through its service manager or in its own process

Status: Accepted

## Context

A machine's server is restarted to run an updated program file. Sessions and
terminals run in hosts the server started, which outlive it. A server runs
either as the user's service, which its service manager starts again when it
ends and stops or restarts by its process, or in a terminal, where nothing
starts it again. A window asks for the restart over the link the restart
ends, and must learn that it was accepted.

## Decision

Asked to restart, a server answers, closes every link once what it queued is
sent, and releases what it holds. Run as a service, it then ends, and its
service manager starts it again. Run in a terminal, it replaces its own
process with its program file as it was called, given the same arguments.

## Alternatives considered

- Always run the program again in the same process. Under a service the
  hosts the old program started would stay its children, never reaped once
  they end, where a service manager that sees the server end lets them go to
  the system.
- Start a new server beside the old one and end the old one. A service
  manager tracks the server by its process, so it would start a second
  server, and stopping the service would leave the new one running.
- Refuse to restart a server that runs in a terminal. The server is then
  restarted only by hand where it was started, which a window on another
  machine cannot do.

## Consequences

- A restart asked from a window runs the program file installed now, with or
  without a service manager.
- A server in a terminal keeps its process, its terminal and its output
  across a restart; hosts it started before the restart are not reaped when
  they end until that process ends.
- A client learns the restart was accepted before its link closes.
