# Take the name Adroit and keep the old one's folders aside

Status: Accepted

Supersedes `20261206-run-beside-the-current-adroit-under-names-of-its-own.md`.

## Context

This rebuild replaces the Adroit it ran beside, and takes its program, app
and folder names. The old one's settings and state are of another form, and
its sessions are terminal programs this one cannot go on with. Reading them
as its own fails; writing over them loses work.

## Decision

Adroit takes the old one's names. Where it finds the old one's folders, it
keeps them whole under another name and starts with folders of its own.
Nothing of them is imported. The folders this rebuild kept under its
temporary name become its own.

## Alternatives considered

- Import the old one's settings and sessions. Most of them have no
  counterpart, and a session that is listed but cannot be gone on with
  misleads.
- Keep the folders under the temporary name. The name of a stage that is over
  would stay in every path a user reads, for good.

## Consequences

- Someone who updates from the old Adroit sets it up afresh, and can go back
  with what they had.
- The old and the new Adroit no longer run side by side on one machine.
