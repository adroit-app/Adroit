# Send relayed words at once when they repeat a direct user prompt

Status: Accepted

## Context

A conversation that receives a peer message treats it as information, never
as the user speaking. To pass the user's words on, a conversation proposes
them, and the user approves the proposal in a window. When the user has just
typed the words into the proposing conversation, that approval repeats a
decision the user already made by typing them, and the user must answer a
banner for every hand-off.

An agent's own account of what the user said cannot stand in for the
approval: the agent can paraphrase, summarise, or add to it. Adroit kept only
which inputs came straight from the user, not what they said, so it could not
tell a faithful copy from a rewritten one.

## Decision

Adroit keeps the text of every prompt the user sends directly to a
conversation. When a conversation proposes words that are exactly the whole
text of one of its direct user prompts, sent since it last received relayed
words, Adroit delivers them at once as the user's words, without a window
review. Any other proposal waits for the user's approval as before.

A program that prompts a conversation chooses whether it speaks as the user.
A prompt it sends under a name of its own is not the user's, so repeating it
still needs the user's approval.

## Alternatives considered

- Accept any contiguous excerpt of a direct prompt. A cut can reverse what
  the user meant ("do not delete the branch" contains "delete the branch"),
  so an excerpt is not the user's instruction even when every character is.
- Let the agent declare that its words are a quote. The declaration is the
  agent's word against itself; only Adroit's own record of direct input is
  outside the agent's reach.
- Keep a hash of each prompt instead of its text. The comparison would work,
  but the text is already kept in the conversation's log on the same machine,
  so the hash protects nothing while making a mismatch impossible to explain.

## Consequences

- Adroit retains what the user typed into each conversation, not only that
  an input was direct.
- A user who wants words passed on has to type them as a prompt of their own,
  addressed to the recipient; words embedded in a longer prompt still need
  approval.
- A program that delegates on the user's behalf, where no window is at hand,
  passes words on without approval only by sending them as the user.
- Relayed words a conversation received never match, and a later direct
  prompt is needed before its own words can be sent at once, so relayed words
  cannot be passed along a chain without the user.
