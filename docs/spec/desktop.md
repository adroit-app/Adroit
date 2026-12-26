# The desktop app

`adroit-desktop` shows the same window a browser does, in a window of
its own, for the machine it runs on.

Where an Adroit before 0.12 was used, the first start keeps its settings,
state and scratch folders whole, under another name beside Adroit's own, and
imports nothing from them. The command line does the same when it comes first.

The app links to that machine's server as its own user, with no pairing, as
soon as the server runs, and links again whenever the link is lost. It needs
no key for that.

Other machines are [added](machines.md#adding-a-machine) from below the tree,
by a host name or an IP address that reaches the machine on the local network
or over Tailscale, with a port unless its server links devices at 7413. The
address of the machine's page is taken too, for its host alone; the machine
need not serve a page. The app pairs and links with the key this computer's
[command line](command-line.md) uses, kept in the state folder and never given
to the page, so the machine lists both as one device, and forgetting it there
ends both. The app offers the machines it hears
[on the local network](machines.md#finding-machines-on-the-network), and when
a machine it lists no longer answers at its address, links to it where it is
heard instead. The machines the app lists are its own: one added in the command
line or in a browser is not listed in it, nor the other way round.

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
Session, Edit, View, Go, Layout, Window and Help, with About Adroit,
Settings…, Restart Server… and Restart Terminal Host… in the app menu. About
Adroit opens the settings at their About page, which tells the version of the
app and, while its machine is linked, that of the server there. An item does
in the window in front what its key would, and shows the key the page binds it
to, so a keys.toml is followed there too; the menu never takes a key the page
binds to something else. Close Window does not take the key that closes a
tab. On macOS Cmd++, typed with Shift, zooms in as Cmd+= does unless a
keys.toml binds it to something else or takes it away. The keys that zoom work
while the prompt is edited in Neovim too, and type nothing there.

A workspace, a worktree or a folder of the machine the app runs on can be
opened in Finder, or the system's file manager elsewhere, from its row's menu,
and a file is shown there where it lies. A folder to
start a session or a terminal in on that machine is chosen in the system's
folder dialog; when the system cannot open it, the page's own chooser is shown
instead, as it is for every other machine.

Every link that leads out of the window, in a conversation, the details or
the settings, opens in the system's browser. A conversation's files, when the
session runs on the app's own machine, open in the system's app for each.
Images to attach are chosen in the system's file dialog, and an image the
conversation shows can be opened, shown in Finder, shared and copied with
the system, as [the Chat's requests of its host](chat-host.md) say.

While this machine's server is not running, the app says so and offers to
start it as the user's service, as `adroit service enable` does, with
the PATH the user's login shell sets up, so the server finds the agents a
terminal finds; it links as soon as the server runs. The app as it is installed carries the
`adroit` it starts, so nothing else need be installed first.

The General settings of the machine the app runs on switch whether its server
starts at login, as `adroit service login` does. Starting the server from the
app leaves that as the user set it. A server run in a terminal has no service
to switch, and the app says so rather than start a second one.

Prompts are written in Neovim: the app runs Neovim beside it, through
adroit-chat, and the conversation's prompt is drawn from it, holding the
conversation's draft. The user's own Neovim configuration applies, under its
own application name, `adroit-prompt`. The conversation's own keys, such
as the one that sends, act before Neovim sees them. Text an input method
composes is shown at the cursor and typed as it is committed. When Neovim
cannot be started, or ends, the conversation's own prompt is used instead.
