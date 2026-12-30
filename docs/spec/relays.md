# User words passed between conversations

A conversation can propose words to pass on to other conversations.

When the proposed words are exactly the whole text of a prompt the user sent
directly to the proposing conversation, after it last received relayed words,
Adroit sends them at once to the named conversations that can receive them, as
the user's words. Adroit compares them with its own record of what the user
typed; nothing the agent says about the words takes part. A paraphrase, an
excerpt or added words do not match. A prompt a program sent under a name of
its own ([`--from`](command-line.md)) is not the user's and never matches. If
none of the named conversations can receive the words, they wait for review
instead.

Any other proposal sends nothing. One that names the conversation's own
[parent or child](families.md) is refused, as their words need no review.
Otherwise Adroit shows a banner in each window and a review containing the
entire proposed body and the named recipients. The user can exclude recipients, approve those exact words once, decline them, or leave
them for later. The Messages of each session concerned show the same words,
whole, and take the same decision. Neither an agent's tools nor the command line can approve a
proposal. The proposing conversation is told once what the user decided,
and which conversations the words did not reach.

Approved words reach the selected conversations through their normal durable
inbox, between turns, headed as the user's words with their source and approval
time, and saying whether a window approved them or they repeat a direct
prompt. They are retained in the correspondence on both ends. Approval does not
answer an open agent question or alter its native permission settings. An
unconfirmed native handover remains uncertain instead of being repeated.

A recipient cannot propose another relay after receiving relayed words until
the user writes to it directly, in its prompt or native console. Peer messages
and work requests do not count as that direct input. Uncertain relay delivery
preserves this restriction until a later direct user input is confirmed.

The machine retains proposals and decisions across server and host restarts.
An approval is for the reviewed body and selected conversation identities;
repeating the decision cannot send it a second time. Conversations that can
no longer receive it are reported to the user rather than silently replaced.

## Window stream

Admitted windows open `relays`. Each request is a JSON object followed by a
newline; the answer is newline-terminated JSON and can span Link messages.
Session MCP connections cannot open this stream.

Requests use `op`: `count`; `pending` with optional `after`; `list` with
`session` and optional `after`; `read` or `decline` with `id`; or `approve`
with `id` and `to`, the selected conversation codes from that proposal.
`after` is the last proposal sequence on the preceding page, initially zero.

Answers use `op`: `count` with `pending`; `proposals` with `proposals`,
`next` (a sequence or null) and `pending`; `proposal` with `proposal`; or
`refused` with `reason`. A proposal contains `sequence`, `id`, `proposer`,
`recipients`, the unchanged `body`, `at` and `decision`. Parties carry `code`,
`session`, nullable `name` and `cwd`. Times are Unix milliseconds.

A decision has `state`: `pending`; `declined` with `at`; or `approved` with
`at`, `selected` conversation codes, `sent` correspondence ids and `missed`
parties, and `quoted: true` when Adroit sent the words without review because
they repeat a direct prompt. Approval queues the available selected recipients
together with the decision. If none can receive the words, the proposal
remains pending.

The window reports a submitted native-console input through `wrote` with
`terminal`. Its `written` answer has `conversation`, the associated code or
null. This reports direct user input, never approval of a relay proposal.
