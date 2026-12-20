# Run extensions as processes beside the machine or the desktop shell

Status: Accepted. Where a window extension runs is changed by
20261220-run-the-desktop-app-s-extensions-from-its-computer-s-server.md.

## Context

Features of the current Adroit that not every user wants — git and jj, GitHub,
account limits, the machine's resources, the Neovim prompt — are to come as
extensions, and people other than Adroit's authors are to be able to write
them. The window cannot run them: the browser page is served only where it
cannot be altered, so code loaded into it could take the Link key, and iOS
does not run downloaded code. Some extensions need the machine the work runs
on; the Neovim prompt needs the computer in front of the user.

## Decision

An extension is a program of its own, run as a separate process by a host
that speaks JSON-RPC 2.0 with it over its standard input and output. A machine
extension runs beside the server, on the machine the work runs on. A window
extension runs beside the desktop app's shell. One protocol, one manifest and
one host serve both; a manifest says where its extension runs.

## Alternatives considered

- Load extensions into the window as JavaScript. A script in the page can
  read the Link key and everything the page shows, and iOS cannot load one.
- Load extensions into the server's process as libraries. A crash or a hang
  takes the server and every client with it, and an extension is tied to
  Rust and to the server's build.
- WebAssembly modules in the server. The isolation is better, but an
  extension that runs `git`, `gh` or `nvim` needs processes anyway.

## Consequences

- An extension may be written in any language, and a failing one is
  restarted without touching the server or a session.
- Window extensions exist only on the desktop; a browser and a phone, which
  cannot start processes, have none.
- The host is one crate, used by the server and by the desktop shell.
