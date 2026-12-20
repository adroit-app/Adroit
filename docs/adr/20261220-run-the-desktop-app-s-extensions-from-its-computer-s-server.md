# Run the desktop app's extensions from its computer's server

Status: Accepted. Changes where
20261207-run-extensions-as-processes-beside-the-machine-or-the-desktop-shell.md
runs a window extension; the rest of that record stands.

## Context

The editors files open in belong to the computer in front of the user, not to
the machine a file is on, yet they were machine extensions: each machine
listed and ran them, and turning one off on a machine changed nothing the
user saw. What an editor does is done by the server of the app's computer all
the same: it keeps the copies of other machines' files and the terminals
editors run in.

## Decision

A window extension runs on the computer the desktop app runs on, from the
server there, once the app asks for what it does. The server of a computer no
app asks starts none.

## Alternatives considered

- Run them from the app's shell. The shell would need a settings file, a
  store of installed extensions and a host of its own beside the server's, and
  would still hand each editor to the server to run.
- Keep the editors as machine extensions and only show them apart. Every
  machine would go on running editors nobody can open there.

## Consequences

- A window extension outlives the app's windows, as a terminal does.
- The app's extensions are kept in the settings of its own computer.
