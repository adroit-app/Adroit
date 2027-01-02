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

A new session's draft offers the paths under the folder chosen to start in,
whichever is chosen as the user types; one starting in scratch offers none. A
file taken is sent as a link to it only while the session starts in the
folder it was found in. For a new worktree of that folder, or another folder
chosen since, the path is sent as written, for the agent to find where it
works.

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

## Opening, images and the clipboard, beside the window

A path the user clicks in the conversation is shown in the window's own
file view, on the session's machine. In the desktop app, a path of a
session on the app's own machine opens in the system's app for it instead.

A link to `localhost` opens in a [web page tab](pages.md) of the session's
machine. Any other web link, or a mail one, the user clicks opens in the
system's browser in the desktop app, and in a tab of its own in a browser.

Images may be attached by pasting or dropping them into a conversation's
prompt or the draft that starts one. In the desktop app, choosing images
opens the system's file dialog in both places, and an image the conversation
shows can be opened in the system's app for
it, shown in the file manager, offered to the share sheet where the system
has one, and copied to the system's clipboard. An image of a session on
another machine is opened and shared from what the conversation shows of
it, never from a file of the same path on the app's machine, and is not
shown in the file manager.

An image listed in a session's details opens on its own over the window, as
one clicked in the conversation does, and offers the same.

In a browser, images are chosen with the page's own file input, copying uses
the page's clipboard, and an image is offered to the share sheet only where
the browser has one.
