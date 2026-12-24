# Build one UI in TypeScript and reach it from a phone's browser

Status: Accepted, supersedes
20261206-build-one-ui-in-typescript-for-desktop-browser-and-ios.md

## Context

One TypeScript UI was to be packaged for the desktop and for iOS, and served
to browsers. The iOS app that came of it held the browser's page and nothing
more: a phone that adds the page to its home screen has the same. Keeping an
app on an iPhone takes a paid membership of the Apple Developer Program,
which the project does not intend to hold, so nobody could be given the app.

## Decision

The window is one TypeScript UI, packaged with Tauri 2 for the desktop and
served to browsers by the server. A phone uses the page in its browser; there
is no app for phones. What differs between the desktop and a browser sits
behind small interfaces each implements.

## Alternatives considered

- Keep the iOS app for those who build and sign it themselves. It offers
  nothing the page does not, while its build, its toolchain and its own way
  to pair have to be kept working.
- A native app per platform, or a Rust UI compiled to WebAssembly. Each
  feature would be written per platform, or adroit-chat embedded across a
  language boundary.

## Consequences

- A phone needs its machine to serve the page.
- What only an app may do on a phone, such as hearing machines announced on
  the local network, is out of reach there.
- Embedded Neovim remains a desktop feature.
