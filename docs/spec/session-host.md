# Session-host forwarding

A server relay can ask a host to acknowledge accepted deliveries over its
Unix socket. These controls are private to that connection. The client's
Adroit Link session stream keeps its ordinary envelopes.

Client-visible JSON-RPC request ids are opaque and can differ from the ids
the agent uses. A queued answer from an earlier host cannot answer a new
question after restoration. Open questions remain answerable across a server
reconnection while their host stays alive.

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
