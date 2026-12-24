# Machines in one window

The browser page lists, besides the machine that served it, every other
machine the browser was paired with from it, and the desktop app, besides the
machine it runs on, every other one it was paired with. Each machine's sessions and
terminals are under a heading of its own in the tree, or one for each of its
[environments](environments.md) when it holds several, and the window works
with each as it does with its own: starting sessions and terminals, reading
and answering them, its settings and its details.

## Serving the page

A machine's server carries the page of its own version. It serves the page
while the top-level boolean `serve_page` in the machine's settings is on,
which the General settings switch; it is off by default. A change takes effect
at once, with no restart. Turning it off stops new pages from opening; windows
already open and paired devices stay linked. A browser running from a
machine's page cannot turn that machine's off, only on. `adroit serve --page`
serves a page from a folder instead, whatever the setting says.

The page is served to browsers on the machine itself and to what proxies
there, never over the local network's plain HTTP.

## Adding a machine

Adding a machine asks for the address of that machine's page, which it serves
over HTTPS (`tailscale serve` in front of its server); the page's own machine
may be given as a `localhost` address. The [desktop app](desktop.md)
asks for the machine's host name or IP address instead, and offers the
machines it hears on the local network, whose address need not be typed.
Until the machine accepts pairing requests, the window asks the user to allow
pairing in an already connected Adroit or with `adroit pair` on the
machine. Once its request is waiting,
it shows the code to type in that connected Adroit or on the machine, and
lists the machine once it has paired. Pairing
again with a machine already listed keeps it, at the address given.

The Accept connections settings allow pairing for a while, show each device
that asks, pair one when the code it shows is typed or refuse it, and list
the devices paired: what each calls itself, when it paired, whether it is
linked now or else when it last was, and which one the window is on. One that
paired or linked before the machine kept those times shows none. Each can be
forgotten, so that it must pair again to link. Only devices that paired are
listed: the desktop app and the command line reach their own machine without
pairing. An already paired client can do this too; an agent connection cannot.
Active connected windows notify the user when a device asks to pair, even
when pairing is closed. Allowing requests and approving a device are separate
actions: notification never pairs a device by itself.

A page no machine served, as an app carries it, first asks in the same way
for the machine it is to pair with, and keeps that machine as its own. While
it waits for the code, or when the machine cannot be reached, it can be told
another address. Adding its own machine again, at a new address, moves it
there. A link that leads out of such a page opens in the phone's browser.

## Finding machines on the network

A server that links devices over the network announces itself on the local
one, with its machine's name, so that a [desktop app](desktop.md) there can
offer it. The announcement admits nobody: the machine is still paired with by
its code. A browser cannot hear announcements, and is given the address.

The General settings switch the announcement, which is on by default; a change
there takes effect at once. The machine's settings file keeps it, and is read
for it when the server starts:

```toml
[link]
announce = false
```

A server that listens for its own machine alone is never announced.

## Keeping the list

The Machines settings show every machine the window lists, whether each is
linked, and each one's [environments](environments.md), with which of them the
tree shows. Machines are added, renamed and removed there too.

The list is kept in the browser, for the address the page was opened at, and
comes back when the page is opened again there. Each machine's heading tells
whether it is linked, and why not when it is not. A machine that cannot be
reached stays listed with what it last told, the window keeps trying it, and
the other machines stay usable.

A machine the window added can be renamed and removed from its heading. The
name is the window's own. Removing it only stops the window listing it: its
sessions and terminals go on there, and it is listed again once paired again,
or restored from the browser's Removed settings, which keep it as it
was when removed.
The machine that served the page is always listed.

## Restarting a machine's server and terminal host

Any machine listed, the page's own too, can be asked to restart its server or
its terminal host, from its heading's context menu, from the actions the keys
can be bound to, and in the app from its menu bar; these act on the machine of
the row selected in the tree, or else on the one the window shows. The window
asks first. Restarting the server runs the program installed there now, and
sessions and terminals go on while windows link again; restarting the
terminal host ends every terminal there. The window says whether the machine
did it, and why not when it did not. Either restart is of the whole machine,
every [environment](environments.md) on it included.

## Places in the window

A place on the page's own machine keeps its address. A place on another
machine is addressed under that machine's fingerprint, so an address opened
again shows the same thing on the same machine.
