# Adroit Link: the wire format

How an Adroit server and a client speak to each other, written so that a
client in another language can be built from this file alone. The fixed
vectors in `crates/link/tests/vectors/` check an implementation against it.

Integers are unsigned and written most significant byte first. Text is UTF-8.

## Transports

A link runs over a byte stream (a Unix socket, a Windows named pipe, TCP) or
a WebSocket. Either carries **wire messages** of 0 to 65535 bytes:

- On a byte stream, each message is its length as a 16-bit integer, then the
  message.
- On a WebSocket, each message is one binary WebSocket message. A text
  message breaks the link.

The end of the stream, or a WebSocket close, ends the link.

## Handshake

The first wire messages are a Noise handshake,
`Noise_XX_25519_ChaChaPoly_SHA256`, with the prologue `adroit-link/1`. The
client is the initiator.

| Message | From | Payload |
| --- | --- | --- |
| 1 | client | empty |
| 2 | server | empty |
| 3 | client | what the client wants, as JSON |

What the client wants is `{"want":"link"}`, the server's streams, or
`{"want":"pair"}`, to pair with a code.

Each side's key is known by its **fingerprint**: the SHA-256 of its 32-byte
X25519 public key, written as 64 lowercase hexadecimal digits. A client that
links checks the server's key in message 2 against the fingerprint it holds
and gives up when they differ, before it sends message 3.

After the handshake, every wire message is one Noise transport message: a
**message** of up to 65519 bytes, encrypted, with its 16-byte tag. A message
that fails to decrypt breaks the link.

## Admission

A client that wants `link` reads one message before anything else:

- `01`: the server admits it. The link carries streams from here on.
- `02` followed by a reason as text: the server refuses it and closes the
  link.

A server admits a client whose key has paired. On its own machine it also
admits a client of its own user, which it learns from its socket's peer
credentials, with no pairing, and does not record its key. A client on the
same machine finds the server's fingerprint in `server.json`, in a state folder
that only the server's user can read: `{"fingerprint":"<64 hex digits>"}`, and
links through the socket `link.sock` beside it, which is never there before a
server listens on it.

## Being found

A server that accepts TCP links from other machines may announce itself on
the local network with DNS-SD over multicast DNS, as a service of the type
`_adroit-link._tcp` in `local`. Its SRV and address records say where it
accepts them, and its TXT record holds:

| Key | Value |
| --- | --- |
| `key` | the server's fingerprint |
| `name` | what its machine calls itself, which may be left out |

Anyone on the network can announce anything, so a client takes only where to
connect from it: it pairs with the code, and links only to the fingerprint it
holds. A record without a fingerprint in `key` is ignored.

## Streams

Every message after admission is one **frame**: its kind as one byte, a
stream id as a 32-bit integer, and a body.

| Kind | Name | Body |
| --- | --- | --- |
| 1 | open | the stream's name, 1 to 1024 bytes of text |
| 2 | data | a flags byte, then a fragment of a stream message |
| 3 | end | empty |
| 4 | reset | a reason as text |
| 5 | credit | a 32-bit count of bytes |

- **Ids.** The client opens streams with odd ids, the server with even ones,
  each side counting up from its first and never using an id twice. Id 0 is
  never used. Opening an id no higher than the last one that side opened, or
  one of the other side's, breaks the link.
- **Open streams.** A side resets, with the reason `too many streams`, a
  stream the other side opens while 64 it opened are open, or 64 wait to be
  taken up.
- **Stream messages.** A stream carries messages of up to 16 MiB. A message is
  sent as one or more data frames whose fragments, joined, are the message;
  the flags byte is `01` on the last fragment and `00` on the others. No other
  flag is defined. A sender that gives a message up halfway resets the stream.
  A sender waits until the window holds a whole fragment, of 65513 bytes or
  the rest of the message, rather than send a shorter one.
- **End.** After an end frame, the side that sent it sends no more data on the
  stream. A stream is gone once both sides have ended it. A reset gives the
  stream up in both directions at once.
- **Flow control.** Each data frame takes its fragment's length plus one from
  its stream's window, which starts at 17 MiB on each side. A receiver sends a
  credit frame for what the frames of each message it has taken took, and for
  frames it drops unread, and the sender may send that much more. Sending
  beyond the window, or crediting more than was sent, breaks the link.
- **Unknown frames.** A frame of another kind, or one whose body does not read
  as above, breaks the link. Data, credit, end or reset frames for a stream that
  is gone are ignored.

### Names and messages

A stream's name, and what its messages hold, are the program's that uses the
link: the link carries a message as the bytes it was given and reads none of
it. A side that does not know a name resets the stream.

## Pairing

A client that wants `pair` does not read an admission message. Each message
that follows is a tag as one byte, then a body.

| Tag | Name | From | Body |
| --- | --- | --- | --- |
| 1 | hello | client | the name's length as one byte, the name (up to 64 bytes, no control characters), then the client's SPAKE2 message |
| 2 | reply | server | the server's SPAKE2 message, then its 32-byte proof |
| 3 | confirm | client | the client's 32-byte proof |
| 4 | done | server | empty |
| 5 | refused | server | empty |
| 6 | closed | server | empty |
| 7 | busy | server | empty |
| 8 | queued | server | empty |

- **The code** is six decimal digits, shown as `123-456`. The operator types on
  the server the code the client shows, or, for a browser on the server's own
  machine, gives the page the code to pair with in its address's fragment,
  `#pair=123456`, and approves its request with that code.
- **The flow.** The server answers hello with queued once the operator can see
  the request, or with closed when it accepts no requests, or with busy when
  too many wait. A client may ask again after closed or busy. After queued, the
  client sends nothing until the server sends reply or refused; sending
  anything, or closing, withdraws the request.
- **SPAKE2** runs on Ed25519 with the code's six digits as the password, the
  client's fingerprint as identity A and the server's as identity B.
- **The proofs.** From the SPAKE2 key and the handshake hash, HKDF-SHA256
  (with the handshake hash as salt and `adroit-link pair v1 confirmation` as
  info) derives 64 bytes: the client's key, then the server's. Each proof is
  HMAC-SHA256 under that side's key of `client` or `server` followed by the
  transcript. The transcript is `adroit-link pair v1`, then each of the
  handshake hash, the client's fingerprint (32 bytes), the server's
  fingerprint, the client's SPAKE2 message and the server's, each after its
  length as a 16-bit integer.
- **The outcome.** The server sends done once it has checked the client's proof
  and recorded the client's key, and refused when the proof does not match. A
  client that checked the server's proof but read no done does not know
  whether it paired, and finds out by linking.
