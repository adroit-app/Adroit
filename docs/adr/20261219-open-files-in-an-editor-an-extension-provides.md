# Open files in an editor an extension provides

Status: Accepted

## Context

Neovim was the one editor Adroit could open. It opened on a folder, and ran on
the machine the folder is on, so a user had to install and configure it on
each machine, and a user of another editor had nothing.

## Decision

What Adroit opens in an editor is a file, never a folder, and the editor is
one an extension provides. The editor runs on the computer the desktop app
runs on, with the user's own configuration, whichever machine the file is on.
A file of another machine reaches it as a copy, written back over Adroit Link
as it is saved, and never over a change made there meanwhile without asking.

Adroit has one editor of its own, which needs no program and no desktop app.

## Alternatives considered

- Run the editor on the machine the file is on. It is not the editor the user
  configured.
- Open folders too. A folder of another machine would have to be mounted,
  which needs a system extension on the user's computer, or copied and kept in
  step both ways, which is slow to begin and can lose work.
- List the editors Adroit knows in the core. Each new one would wait for a
  release of Adroit.
- Let the user name any command as the editor, with no provider. What to pass
  it to open a file, and which terminals hold an editor, would be unknown.

## Consequences

- A browser and a phone have Adroit's own editor only.
- An editor sees only the file it was given of another machine, not the
  project around it. To work on a whole folder in an editor, the user starts
  one in a terminal on that machine.
