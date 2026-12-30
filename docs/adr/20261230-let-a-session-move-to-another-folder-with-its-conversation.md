# Let a session move to another folder with its conversation

Status: Accepted

## Context

A session worked for good in the folder it was started in. Which folder that
should be is often known only after some talk, so the user had to choose a
place before the first word, or start in scratch and see the work handed to a
new session once its repository was known. The new session began without the
conversation, and even a small fix took a second session.

## Decision

A session can move to another folder of its machine and go on there as the
same session, with its whole conversation. The user can move one, and so can
its own agent.

## Alternatives considered

- Hand the work to a new session in the right folder. What was said has to be
  told again, some of it is lost, and small work costs as much as large.
- Continue the conversation as a second session in the other folder. The
  conversation then has two places and two names, and what refers to the first
  session has to be led on to the second.
- Keep the session where it is and have its agent work on files elsewhere.
  Agents take their instructions, skills and permissions from the folder they
  run in, so the repository's own would not apply.

## Consequences

- A conversation can begin before anyone knows where its work belongs.
- The agent starts again in the new folder, so that folder's instructions,
  hooks, settings and writable area take effect from then on, those the user
  has not looked at included.
- A permission given for good in the old folder is dropped, as it was given
  there; the model and the other choices made for the session stay.
- A session cannot move while it cannot sleep, nor with an agent that cannot
  take its conversation to another folder.
- Files made in the old folder stay there, and terminals opened from the
  session keep running where they are.
- The conversation still refers to the folder it left, which the agent has to
  read as the past.
