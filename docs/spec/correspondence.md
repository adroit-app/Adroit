# Correspondence between conversations

A machine retains peer messages independently of either conversation's host.
Both conversations can read the same body, the sender and recipient as they
were named when it was saved, and the delivery result. A native insertion
receipt means the agent accepted the message, not that it finished the work.
An interrupted attempt without a receipt stays uncertain and is not sent
again automatically. Later messages for that conversation wait behind it.

A window shows what a session and others said to each other in the Messages
of its details, which are there once there is any: for each other session, its
messages both ways, the work asked for, the [user's words](relays.md) and what
did not arrive. From there the other session is opened, and whether this one
[takes work from it](work-requests.md) is chosen.
Reading them does not start either agent. Stopped conversations retain their
correspondence and a continued conversation keeps it under its stable code.

In the conversation itself, a message from another session or of Adroit about a
child, and one its agent sent with Adroit's [tools](mcp.md), is told to the
Chat as a message between sessions rather than as the user's prompt or any
other tool call: with the other session, what was said without what Adroit adds
for the agent, and what it is, such as a work request or how a child stands.
This holds for conversations already kept as for new ones. A prompt without
Adroit's own heading, and a call that does not say which session it is for, are
shown as any other.

## Window stream

An admitted window opens `correspondence` and sends one JSON request:

```json
{"op":"list","session":"<session id or conversation code>","after":0}
```

`after` is an optional sequence cursor, defaulting to zero. The response is
one newline-terminated JSON object, possibly split across Link messages:

```json
{"op":"messages","messages":[],"next":null,"has_imported":false}
```

The records follow their shared sequence. A non-null `next` is the cursor
for the following page. A refused read answers
`{"op":"refused","reason":"<explanation>"}`.

A record contains `sequence`, `id`, `sender`, `recipient`, `body`, `at`, and
`delivery`, and `kind`: `message`, `request`, `relayed` for the
[user's words](relays.md), or `notice` for what Adroit tells a
[parent](families.md) of its child, which is then the sender. It defaults to
`message` in older records. After handover, `handling` records `message`,
`work`, `information`, `user_words`, `parent` for the words of the recipient's
parent, or `notice`;
it is absent while no handling has been recorded. Each party contains its stable `code`, launch `session`, nullable
`name`, and `cwd`. Times are milliseconds since the Unix epoch. Delivery has
a `state`: `pending`; `sending` with `host` and `at`; `accepted` with `host`,
`at`, and nullable `native_message`; `failed` with `host`, `at`, and `reason`;
or `uncertain` with `host` and `at`. Host identities distinguish attempts;
they grant no authority to a window or an agent.

This stream is read-only and belongs to admitted windows. A session's private
MCP entrance does not expose it or allow a caller to replace a stored sender.

## Imported history

The local owner can import old Adroit correspondence into conversations that
already exist here. Messages, requests, relay proposals and their past decisions,
task changes, openers and work-request permissions remain readable as history.
Importing never delivers a message, opens an agent, restores a current task plan,
or grants permission to request work. A past relay approval does not establish
which recipients received it.

Use `adroit import-correspondence --state <state> --from <old database>
--map <mapping.json>`. The source must be a closed, checkpointed database or
a consistent SQLite backup. A source with a write-ahead log or rollback
journal is refused; stop old Adroit or export a backup before importing.
The source is read without migration or modification, including auxiliary files.
An unsupported source is refused. The command writes all selected history
atomically; repeating an unchanged import does not duplicate it. Conflicting
records or changing an established mapping refuses the import.

The mapping is a JSON object with `source`, a nonempty name identifying this
source across imports, and `conversations`, an object from old conversation
codes to current session ids or conversation codes. Only records involving an
explicitly mapped old conversation are retained. Keep the same source name
when importing that database again. For example:

```json
{"source":"old-laptop","conversations":{"ab23":"<current session id>"}}
```

The command prints a JSON report containing `inserted`, `existing`, and
`skipped` record counts. Credentials and launch configuration are not imported.

The Messages show imported history separately, with its old
identities and past states. It is read-only. Its pagination is independent
of current correspondence. The `messages` response's `has_imported` indicates
whether this conversation has imported records; older servers omit it.

A window reads imported records through the same stream with
`{"op":"imported","session":"<id or code>","after":0}`. It receives
`{"op":"imported","records":[],"next":null}` or the same refused response
as a current read. The cursor and newline framing follow the current read.

Each imported record has `sequence`, `source`, opaque source-local `key`,
nullable `at` in Unix milliseconds, and a tagged `kind`. Its old parties have
`id`, `code`, `agent`, `name`, and `cwd`, all strings. The kind supplies:

- `opener`: `parent` and `child` parties.
- `message`: nullable `sender` party, nullable `outside` sender label,
  `recipient` party, `message_kind`, `body`, `delivered`, and nullable
  `delivered_at`. Message kinds are `message`, `request`, `declined`, and
  `relayed`; outside labels take precedence when present.
- `relay`: `proposer` party, proposed `recipients` parties, `body`, nullable
  `decision` (`approved` or `declined`), and nullable `decided_at`.
- `timeline`: `conversation` party and `ops`, historical task operations as
  defined by [the timeline format](timeline.md). These are not applied to the
  current timeline.
- `grant`: `sender` and `recipient` parties and past `allowed` boolean.
