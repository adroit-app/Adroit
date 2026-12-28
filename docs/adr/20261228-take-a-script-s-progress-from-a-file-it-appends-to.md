# Take a script's progress from a file it appends to

Status: Accepted

## Context

An agent that handles many items does so in a script, and the user wants to
see how far the script is. Only the script knows. Agents run their commands in
a sandbox, where the machine's sockets cannot be connected to and Adroit's own
folders cannot be written, while the working folder and the temporary folder
can. The agent's tools do reach Adroit, but each use of one is a step of the
model.

## Decision

A script tells its progress by appending lines to a file. The agent names the
file to Adroit once, and Adroit reads it from outside the sandbox for as long
as the script runs.

## Alternatives considered

- A socket the script connects to. The sandboxes agents come with refuse the
  connection, and asking the user to open them for Adroit weakens them for
  everything else.
- A command of Adroit's that the script runs. It would have to reach the
  server by the same sockets, so it fails where the script does.
- A tool the agent calls for each item. The model would spend a step on every
  item, which is what the script was written to avoid.
- Reading the script's output. Adroit would have to guess what in it is
  progress, and agents run scripts whose output it is not given.

## Consequences

- Any language that can append to a file can tell its progress, with nothing
  to install.
- A script that dies says nothing, so silence cannot be told from slow work.
- Adroit opens a path an agent chose with rights the agent's commands may not
  have, so what it opens, how much it reads and where the text goes need
  limits.
