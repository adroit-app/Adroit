# Correspondence between conversations

A machine retains peer messages independently of either conversation's host.
Both conversations can read the same body, the sender and recipient as they
were named when it was saved, and the delivery result. A native insertion
receipt means the agent accepted the message, not that it finished the work.
An interrupted attempt without a receipt stays uncertain and is not sent
again automatically. Later messages for that conversation wait behind it.

A window reads these records in its session's Correspondence details tab.
Reading them does not start either agent. Stopped conversations retain their
correspondence and a continued conversation keeps it under its stable code.

## Window stream

An admitted window opens `correspondence` and sends one JSON request:

```json
{"op":"list","session":"<session id or conversation code>","after":0}
```

`after` is an optional sequence cursor, defaulting to zero. The response is
one newline-terminated JSON object, possibly split across Link messages:

```json
{"op":"messages","messages":[],"next":null}
```

The records follow their shared sequence. A non-null `next` is the cursor
for the following page. A refused read answers
`{"op":"refused","reason":"<explanation>"}`.

A record contains `sequence`, `id`, `sender`, `recipient`, `body`, `at`, and
`delivery`, and `kind` (`message` or `request`, defaulting to `message` in older
records). After handover, `handling` records `message`, `work`, or `information`;
it is absent while no handling has been recorded. Each party contains its stable `code`, launch `session`, nullable
`name`, and `cwd`. Times are milliseconds since the Unix epoch. Delivery has
a `state`: `pending`; `sending` with `host` and `at`; `accepted` with `host`,
`at`, and nullable `native_message`; `failed` with `host`, `at`, and `reason`;
or `uncertain` with `host` and `at`. Host identities distinguish attempts;
they grant no authority to a window or an agent.

This stream is read-only and belongs to admitted windows. A session's private
MCP entrance does not expose it or allow a caller to replace a stored sender.
