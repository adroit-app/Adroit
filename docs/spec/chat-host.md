# The Chat's requests of its host

A conversation's Chat asks its host for the session's paths, for opening
what the user clicks, and for images and the clipboard. Each is answered
where what it is about is: the paths by the machine the session runs on,
the rest beside the user's window.

## Paths, from the session's machine

Typing `@` in the prompt offers the paths under the session's folder, as
git sees them: what it ignores is not offered. A relative path the user
clicks in the conversation that names no file as written is looked for
under the session's folder, and opened when one file is found or offered
when several are.

A machine answers these on a `host` stream. A window opens the stream for
one request, `{"command":"complete_path","args":{…}}`, named and with its
arguments as `@adroit-app/chat-core/host` sends them, and the machine
answers once and ends it: `{"op":"answered","value":…}`, the value as
adroit-chat's host gives it, or `{"op":"refused","reason":"…"}`.

The machine answers `complete_path`, `existing_files` and `find_files`, and
only for folders named by an absolute path; it refuses every other request.
It reads no more through them than the `file` stream lets a window list.
Nothing is ever opened, chosen or copied on a machine for a window on the
`host` stream.
