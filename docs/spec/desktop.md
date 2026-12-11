# The desktop app

`adroit-next-desktop` shows the same window a browser does, in a window of
its own, for the machine it runs on.

The app links to that machine's server as its own user, with no pairing, as
soon as the server runs, and links again whenever the link is lost. It keeps
no key of its own, and adding another machine is offered in a browser, not
in the app.

New Window in the File menu opens another window on the same machine. Each
window is a page of its own, sharing the conversations' drafts, and a
conversation that comes to need the user is told of once, not once a window.
A folder of the machine the app runs on can be shown in Finder, or the
system's file manager elsewhere, from its row's context menu.

The app carries over, when asked in the appearance settings, what the old
Adroit's window kept on the machine it runs on: its appearance, its font
and its keys, under the names they have here. Keys this window already
binds stay as they are, and whatever could not be carried is named.

While this machine's server is not running, the app says so and offers to
start it as the user's service, as `adroit-next service enable` does; it
links as soon as the server runs. The app as it is installed carries the
`adroit-next` it starts, so nothing else need be installed first.

Prompts are written in Neovim: the app runs the `adroit.nvim` editor beside
it and draws it where a conversation's prompt is written, holding the
conversation's draft. The user's own Neovim configuration applies, under its
own application name. Ctrl+Enter, or Command+Enter on macOS, sends what it
holds; Escape in normal mode leaves it for the conversation. Text an input
method composes is shown at the cursor and typed as it is committed. When
Neovim cannot be started, the conversation's own prompt is used instead.
What the conversation's prompt completes, such as the agent's `/` commands,
Neovim offers in its own completion menu as it is written.

The conversation shown can be read in Neovim, its text over it and with
the user's own keys to move, search and copy, until `q` leaves it.
