# Session-host forwarding

A server relay can ask a host to acknowledge accepted deliveries over its
Unix socket. These controls are private to that connection. The client's
Adroit Link session stream keeps its ordinary envelopes.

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
