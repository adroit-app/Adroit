# The desktop app

`adroit-next-desktop` shows the same window a browser does, in a window of
its own, for the machine it runs on.

The app links to that machine's server as its own user, with no pairing, as
soon as the server runs, and links again whenever the link is lost. It keeps
no key of its own, and adding another machine is offered in a browser, not
in the app.

New Window in the Session menu opens another window on the same machine. Each
window is a page of its own, sharing the conversations' drafts, and a
conversation that comes to need the user is told of once, not once a window.
A new window opens with no panes; only the first window's panes are there
again when the app starts again.

The settings open in a window of their own, from the key that opens them or
the header's settings button; when it is open it is brought forward instead.
It shows the settings of the machine the window it was opened from is on,
without the tree and the details, and closes with the last of the other
windows. A terminal it starts, to sign in to an agent, is shown in the window
of the work last in front. In a browser the settings are a page of the window instead.

The menu bar holds the page's actions under menus as the old Adroit's did:
Session, Edit, View, Go, Layout, Window and Help, with Settings… in the app
menu. An item does in the window in front what its key would, and shows the
key the page binds it to, so a keys.toml is followed there too; the menu never
takes a key the page binds to something else. Close Window does not take the
key that closes a tab.

A folder of the machine the app runs on can be shown in Finder, or the
system's file manager elsewhere, from its row's context menu.

While this machine's server is not running, the app says so and offers to
start it as the user's service, as `adroit-next service enable` does, with
the PATH the user's login shell sets up, so the server finds the agents a
terminal finds; it links as soon as the server runs. The app as it is installed carries the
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
