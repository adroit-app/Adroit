# Web pages

A tab can show a web page that a machine serves to itself, on its localhost:
what a session's agent is building, say, on a computer the user is not at. It
is an ordinary tab, in the desktop app and in a browser, a phone's included,
for every machine the window lists. The machine asks for the page and Adroit
Link carries it, so nothing is opened to the network.

## Opening one

- A link to `localhost` in a conversation opens in a tab, and so does one in
  a session's details and a port one of its processes listens on.
- The [picker](picker.md) offers the page when its address is typed, such as
  `localhost:5173` or `:5173`, on each machine of the window.

The tab has the page's address, as its machine knows it, to read and to
change, and goes back, forward and loads again. A link of the page that asks
for a tab of its own opens in one. The tab is restored with the others, at
the address it was at last.

## The system's browser

Any other page of the web opens in the system's browser, or in a browser in a
tab of its own, and not in Adroit. A page on localhost can be opened there
too, from the tab, its links with a modifier key, and the details, while the
window runs on the machine that serves it. Elsewhere that browser could not
reach it, and it is not offered.

## What a page can do

Pages load with their styles, scripts, images, forms, uploads and redirects,
and their WebSocket connections and event streams go on while the tab is
open. Cookies are kept for each machine apart, until the window is closed. A
page is shown also when it forbids being put in a frame.

A page cannot reach Adroit's own: its keys, storage, links, the window around
it, or, in the desktop app, the shell. Another port of the machine shares
with a page's scripts only what it allows to, as in any browser.

These do not work:

- The address a page's scripts see is not the one it is served at. One that
  compares it, or signs in through a service that returns to `localhost`, does
  not go on in the tab.
- Pages served over `https` on localhost are not shown.
- What a script adds to a page from another port, by that port's whole address,
  may not load. What the page's HTML names there does, and what scripts
  request.
- Synchronous requests by scripts fail in a browser, and connections made by
  a page's own workers are not carried. A page's own service worker and
  content security policy take no effect.
- In a browser, all pages shown share one origin, those of other machines
  included: the scripts of one may read what another shows, keeps and is
  given, so show only pages that may know of each other there. In the desktop
  app each port of each machine has its own.
- In a browser, a page's scripts may also read the pictures, styles and
  scripts of other ports.
- The desktop app saves no file a page gives to be saved, and says so.
- In a browser, a frame inside a page, and a form it sends, reach only the
  page's own port.
- Only so many connections stay open at once for each machine; more are
  refused.
- In the desktop app, a script that reads an answer as it comes gets it once
  it is whole, and a request it gives up goes on until its page is left.

## A browser on another device

The desktop app needs no setup, nor does a browser on the machine that serves
Adroit's page. For a browser elsewhere, such as an iPhone's, that machine needs
a second HTTPS address, apart from the page's, for the frame pages run in: a
site at Adroit's own address could read the keys Adroit keeps in the browser.
It is set up once, for every machine the window lists.

The machine's General settings turn it on and off, and the tab that finds it
missing offers to turn it on. Turning it on opens one more HTTPS port of the machine with
`tailscale serve`, which the devices of the user's own tailnet reach and
nobody else does. Turning it off takes away only that. Adroit changes nothing
of the machine's Tailscale at any other time, leaves what others set up there
as it is, and takes another port where one is in use.

The switch shows how it stands on the machine, also after it was set up or
removed by hand; what was set up by hand is removed by hand. When it cannot be
turned on, because Tailscale is not installed, not running or not signed in,
the tailnet has no HTTPS, or the user may not change it, Adroit says what to do
and leaves it off.

Any other HTTPS proxy in front of the port does as well. Its address goes in
the same settings, and is then used instead of the switch:

```toml
sites_address = "https://pages.example.net"
```

The port behind it listens on the machine alone, at 7415 or where `adroit serve
--listen-sites` says, while browsers are admitted. It serves the fixed files
that run the frame and nothing else: no page's contents, and no way to the
machine's localhost.

## The stream

An admitted client opens the machine's `site` stream for each request. The
first message is a JSON object; `target` is the path with its query, `headers`
a list of name and value pairs, and `body` and `socket` may be left out:

```json
{"port":5173,"method":"POST","target":"/api?q=1","headers":[["host","localhost:5173"]],"body":true}
```

With `body`, the request's body follows in messages, ended by an empty one.
The machine answers with its status and headers, then the body in messages
until the stream ends:

```json
{"status":200,"headers":[["content-type","text/html"]]}
```

With `socket` the request opens a WebSocket connection. Once it is answered,
each message either way starts with a byte that tells its kind: 0 for text, 1
for bytes, and 2 for closing, followed by the code in two bytes, the higher
first, and the reason. What could not be asked, or broke off, resets the
stream with a reason. The machine asks itself alone, over plain HTTP.
