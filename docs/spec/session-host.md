# Session-host forwarding

A server relay can ask a host to acknowledge accepted deliveries over its
Unix socket. These controls are private to that connection. The client's
Adroit Link session stream keeps its ordinary envelopes.

Client-visible JSON-RPC request ids are opaque and can differ from the ids
the agent uses. A queued answer from an earlier host cannot answer a new
question after restoration. Open questions remain answerable across a server
reconnection while their host stays alive. A client that subscribes from a
later entry is still sent, before it, every question no one has answered yet
and the prompt queue as it last changed.

## Opening a conversation at its end

A client that subscribes from a later entry can ask for what still holds from
before it with `{"op":"standing","before":<entry number>}`, when the host's
answer to `status` carries `"standing":true`. The host answers that client
alone with `{"op":"standing","entries":[…]}`, oldest first: the latest entry
before the one named for each thing the session keeps until it is told anew,
such as its options, title, plans and whether it is running, with what was
told of the tools, subagents and terminals still at work, and the latest state
of each [progress row](progress.md) still running. Asking needs no
subscription, keeps no session awake and wakes none that sleeps.

`{"op":"earlier","before":<entry number>,"most":<count>}` reads the entries
before the one named, a page at a time. Of a progress row it tells only the
first entry and the latest, as each says the whole of the row.

## What the agent is doing now

An agent can say what it does before the conversation has anything of it, such
as thinking or writing a tool's input, with acp-adapter's
`_acp-adapter/session/activity`. Every subscribed client is sent it as
`{"op":"acp","acp":<notification>}`, and one that subscribes later is sent the
latest once it has caught up, unless what it tells of has ended. It never
enters the conversation log, so a saved conversation does not show it.

## Progress rows

A host that can follow a script's [progress](progress.md) advertises
`"progress":true` in its `hello`. The machine starts a row on a connection of
its own, never through a client's stream:

```json
{"op":"host_progress","title":"Convert images","file":"/tmp/run/progress","total":840}
```

`total` is optional. The private reply names the row, or says why there is none:

```json
{"op":"host_progress_shown","id":"adroit-progress-5f0c…","updated":false}
{"op":"host_progress_refused","reason":"…"}
```

A host without `progress` must not be sent the request; it closes the
connection. The host logs the row as ACP `session/update` notifications for a
tool call of its own, whose `toolCallId` starts with `adroit-progress-`. In
ACP v2 every one is a `tool_call_update`; in v1 the first is a `tool_call`.
Each carries `title`, `kind`, `status` and the whole of the row, so that the
latest alone suffices:

```json
{"sessionUpdate":"tool_call_update","toolCallId":"adroit-progress-5f0c…",
 "title":"Convert images","kind":"other","status":"in_progress",
 "_meta":{"adroitChat":{"progress":{"done":12,"failed":1,"total":840,
   "now":"cat.png","failures":["dog.png"],
   "startedAt":1766999940000,"at":1767000000000}}}}
```

`done` and `failed` count items, `total` is a positive count or null, `now` is
text or null. `startedAt` is when the row started, and `at` when a line was
last read from the script, or the start before any was, both in milliseconds
since the Unix epoch. `failures`, there once
an item with a name failed, holds at most 100 names. The last entry's status
is `completed`, or `failed` when items failed or when `progress` also carries
`"stopped":true`: the row ended before the script said it was through.

## Prompt queue

A client can submit an ACP prompt for a later turn with
`{"op":"enqueue","acp":<ACP request>}`. It must name this host's session
and carry a JSON-RPC request id. The host replies with
`{"op":"enqueued","id":<request id>}` when accepted, or an ordinary ACP
error when refused. Acceptance is local to the running host, does not wait
for the turn, and survives the submitting connection closing.

The host dispatches these prompts in order between root turns, while no
user question or agent response remains outstanding. A turn the agent runs
on its own holds them back as any other does; a command or subagent it left
running in the background does not, though it keeps the session from
sleeping. ACP v2 queueing requires
the adapter's idle-query capability: the host verifies there is no accepted
prompt still waiting to run, including before the native conversation has
been written. These private probes never reach subscribers or the
conversation log and request no checkpoint or permission grant. Subscribers see the
usual logged ACP prompt when it is dispatched, then
`{"op":"enqueue_result","acp":<ACP response>}` when the agent answers
its insertion request, or an error if a boundary cannot be verified. The response preserves the submitting request id;
ACP v2 insertion does not signify turn completion. Queue acknowledgments
and results do not enter the ACP log. An explicit stop ends this queue too.

The queue admits at most 256 waiting prompts and 32 MiB of their serialized
ACP JSON. A refused enqueue leaves existing queued prompts unchanged.

## Changing a session's settings

A client changes a setting the agent offers, such as its mode, model or
effort, with ACP's `session/set_config_option`, whether a turn runs or not.
The client that asked is answered, and what the settings then are enters the
conversation log as a `config_option_update`, so every window shows them,
also one opened later. A change the agent refuses is told to the client that
asked alone. Changing a setting keeps no idle session from sleeping once it
is answered.

## Reading what fills the context

A client can ask what fills the context window with acp-adapter's
`_acp-adapter/session/context`, when the agent's `initialize` says it tells.
Only the client that asked is answered. Neither the question nor its answer
enters the conversation log, and asking keeps no idle session from sleeping
once it is answered.

## Managing the agent's MCP servers

A client can read the agent's MCP servers with acp-adapter's
`_acp-adapter/session/mcp` and change one with `_acp-adapter/session/mcp/change`,
when the agent's `initialize` says it manages them. Both are answered to the
client that asked alone and stay out of the conversation log, as above. The
other windows see a change when they read the servers again.

## Machine correspondence

A host configured with a machine inbox advertises `"correspondence":true`
in its `hello`. A client may send `{"op":"deliver","id":"<message id>"}`
to notify it of a record already committed to that inbox. It answers with
`enqueued` under that id, or an ACP error if the record does not belong to
its inbox. The notification carries no message body or sender identity.
The host also discovers committed records without a notification.

A host also advertises `"requests":true` when it applies live work-request
grants at handover. Missing or false means it cannot receive work requests;
clients must refuse them before committing a request to its inbox. `"notices":true`
says likewise that it can take in what the machine tells a
[parent](families.md) of its children.

Correspondence remains in the machine store when either connection ends.
The receiving host keeps the native insertion receipt there even while the
server is absent. Taking over an interrupted handover preserves an uncertain
result rather than repeating it. The ordinary `enqueue` queue remains local
to the running host.

## Negotiating a relay

The relay negotiates before sending client input:

```json
{"op":"host_attach","version":1}
```

A private reply starts with the record-separator byte `0x1e`, followed by
one JSON object and a newline:

```json
{"op":"host_attached","version":1,"max_entry":33554432}
```

If negotiation fails, the relay reconnects and sends ordinary session
envelopes. Attachment is allowed once per connection. After attachment,
client envelopes use this wrapper:

```json
{"op":"host_forward","delivery":1,"request":{"op":"subscribe","from":1}}
```

`request` is an ordinary session request. Its serialized JSON must fit
`max_entry`. The relay assigns increasing delivery ids and retains input
until the host acknowledges it, in delivery order:

```json
{"op":"host_accepted","delivery":1}
```

Acknowledgment means the host accepted the envelope, not that the agent
finished its operation. A stop ends the host and may close the connection
without an acknowledgment. Private replies share the output queue's bounds
with ordinary replies and never enter the conversation log or client stream.

## Relay input boundaries

A relay that supports input fences includes `"fence":true` in its attachment.
A host can send it a private pause control:

```json
{"op":"host_pause","epoch":17}
```

The relay stops forwarding new input and replies on the same socket, after
all previously forwarded envelopes:

```json
{"op":"host_fence","epoch":17}
```

The boundary covers complete forwarded requests; a partial client envelope
remains with the relay. Input received while paused is retained within the
relay's normal delivery budget, with backpressure beyond it. The host
releases that boundary with:

```json
{"op":"host_resume","epoch":17}
```

Epochs increase on each connection. Pause and resume controls never reach the
client. A repeated or nested pause or a resume
for a different boundary ends the relay. Older relays do not advertise fences
and cannot participate in a host handoff. An input half-close is the final boundary: the relay sends no later fence
bytes, while remaining host replies still reach the client. These controls
do not themselves checkpoint or stop the host.

## Preparing a native terminal continuation

A supervising connection can provisionally obtain the adapter's native TUI
descriptor. It does not attach as a relay and sends:

```json
{"op":"host_native_tui"}
```

The host requires explicit idle state with no outstanding work, native TUI
support, and input fences from every attached relay. It pauses the relays,
and waits for every connection that is no relay to leave, before asking the
adapter. Prior input cancels preparation and is delivered
normally. Preparation has a bounded wait; its controller disconnecting also
resumes the relays. Ordinary checkpoint retention is suspended meanwhile.

The successful private reply is provisional:

```json
{"op":"host_native_tui_ready","epoch":17,"terminal":{"sessionId":"native","command":"agent","args":["resume","native"],"cwd":"/work"}}
```

`terminal` is the adapter's opaque ACP `terminal/create` descriptor. It may
contain credentials; it is never logged, relayed to clients or exposed to
agent tools. New relays must also pause and reach the same input boundary.
A connection that is no relay does not hold a ready boundary up.
Once ready, input violating a pause is disconnected without an acceptance
acknowledgment, so its relay retains it for later delivery.

Only the preparing connection can commit its current boundary:

```json
{"op":"host_native_tui_commit","epoch":17}
```

The host rechecks the session and every fence atomically, sends the private
reply below, then stops its ACP writer. The supervisor must receive this
reply and establish that the old host's entire process group has ended before
executing the descriptor. It must also exclude another writer while the
native interface runs. Merely receiving the descriptor authorizes no launch.

```json
{"op":"host_native_tui_committed","epoch":17}
```

Cancelling an active preparation resumes its paused relays. Refused requests
answer privately:

```json
{"op":"host_native_tui_refused","reason":"the session is not ready"}
```

## Retaining an idle checkpoint

A host started with `--checkpoint-after-seconds` can retain private adapter
state after continuous idle time. It requires the adapter's checkpoint
support, a root idle report with no background work, and no pending request
or user answer. Every connected relay must support input fences. New input
cancels preparation; an unsupported client or an expired boundary leaves the
host running. Status polling does not restart the idle period.

The host obtains an authoritative adapter checkpoint only after all input
boundaries are reached. It durably retains the corresponding log and private
checkpoint before resuming relay input. A refused or failed snapshot also
releases the boundaries. Checkpoint replies never enter the conversation
log. Retaining a checkpoint does not stop the host; later activity can make
that saved log position unsuitable for restoration.

## Checkpoint restoration

A host started with `--resume` and `--checkpoint` restores private adapter
state before listening for clients. It resumes without native conversation
replay and appends to the existing log. The previous title and unread
completion remain available. An unsupported or refused restoration ends the
new host; it never admits clients with partially restored settings.

The checkpoint file is private to its owner. It contains:

```json
{"version":1,"session":"native-session-id","through":42,"checkpoint":"opaque adapter token"}
```

`session` names the resumed native session and `through` anchors the saved
state in the log. The saved host identity must name the same native session.
A mismatch is refused before starting the agent. A completed
opening can advance that position across startup snapshots, but cannot skip
later conversation activity.
The native session id is at most 1024 bytes; the opaque token is nonempty
and at most 8 MiB. Readers reject files larger than 64 MiB or an unknown
version. The token must be preserved unchanged. It contains permission grants and
never belongs in conversation entries or client replies. Clients cannot
invoke the adapter checkpoint or restore methods through a session stream. The writer stores
it atomically with owner-only permissions. This file does not authorize
suspension; the caller must fence input, obtain a successful adapter
checkpoint, and durably retain the matching log first.

The host retains its opening boundary privately beside the log:

```json
{"version":1,"anchor":42,"bytes":4096,"last":42,"completed":40,"committed":null}
```

`anchor` is the checkpoint position; `bytes` and `last` describe the existing
committed prefix, and `completed` retains its completion position. Before
clients are admitted, `committed` becomes the new last sequence. Until then,
archived readers show only that prefix and completion, and reopening rolls
back any interrupted batch. A complete startup batch without later activity
can retry the same checkpoint. An unknown or invalid journal is refused.

## Sleeping and waking

A supervised host can sleep after continuous idle time, during which no
progress row runs. It must retain a valid checkpoint and drain every relay
that supports handoff before its processes stop. An older relay prevents sleeping while it stays connected.
The conversation remains available under the same session id and code.

Sleeping differs from a user stop. New input wakes a sleeping conversation
with its saved launch settings and the current host program. The existing
client stream continues from its previous log position; native history is
not replayed into it again. A user stop revokes automatic wake-up.

The host retains a private sleep marker beside its checkpoint:

```json
{"version":1,"session":"native-session-id","through":42,"instance":"host-instance"}
```

`session` and `through` bind the marker to the checkpoint. `instance` names
the host launch that slept. The session is nonempty and at most 1024 bytes;
the instance is nonempty and at most 128 bytes. Unknown versions are refused.

Readers reject sleep marker files larger than 16 KiB. A new launch holds an
exclusive log lease and uses a fresh instance and MCP credential. A retained
PID alone never authorizes signalling a process during wake-up.

A handoff-capable relay includes `"handoff":true` and `"fence":true` in its
attachment. The host echoes `"handoff":true` in `host_attached`. It can
include `"from":43` to subscribe atomically after attachment when replacing
a sleeping host. `from` requires handoff support.

After checkpointing a paused host can request the final output boundary:

```json
{"op":"host_park","epoch":17,"last":42,"accepted":8}
```

`last` is the log position the relay has drained; `accepted`, when present,
is the last delivery the host accepted on this connection. The relay retains
later input and confirms only after earlier accepted deliveries have been
acknowledged and prior output has reached the client queue:

```json
{"op":"host_parked","epoch":17}
```

The host commits its sleep marker only after every participating relay
confirms. It may cancel with `host_resume` instead. Park controls never reach
clients. A relay keeps the Link stream open across a committed handoff,
restores on new input, subscribes after the drained position and forwards
its retained complete input to the replacement. A reset cancels the relay
even while it is paused, sleeping or waiting for output capacity.

A supervised wake keeps a private version-1 journal before replacing the
session record. Its `prior` field is the complete private record of the
sleeping launch, and `replacement` names the new launch instance. Readers
reject journals larger than 16 MiB. The journal and its previous MCP
credential remain owner-only and never reach clients.

After an interrupted wake, a ready replacement is reused. A replacement
known to have ended permits rollback to the saved sleeping launch; a process
or log lease still owned by it prevents another writer. A client disconnect
does not cancel wake supervision. A server restart retains the recovery path.

A managed host does not open its log or start its agent until its parent has
recorded that exact kernel process identity. A pending launch whose PID was
never recorded can therefore roll back without signalling an unknown child.
A later valid sleep cycle supersedes a leftover wake journal.

A marker whose instance differs from the session record is inert. A wake may
leave that older marker in place; only the current instance can authorize
sleep. A user stop removes retained sleep state after the host has ended.

A host advertises `"relays":true` when it can receive reviewed user words and
retain their origin. Missing or false prevents relayed words from being
queued for that host, even when it supports ordinary correspondence.
