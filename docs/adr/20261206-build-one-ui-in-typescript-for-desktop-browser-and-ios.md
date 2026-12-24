# Build one UI in TypeScript for desktop, browser and iOS

Status: Superseded by 20261225-build-one-ui-in-typescript-and-reach-it-from-a-phone-s-browser.md.

## Context

The current Adroit has a Dioxus desktop window, a Dioxus web build and a
SwiftUI iOS app over a shared Rust state machine. Every feature is written up
to three times, and the iOS app lacks most of them. adroit-chat, which draws
the conversation, is a web component.

## Decision

The window is one TypeScript UI, packaged with Tauri 2 for the desktop and
for iOS, and served to browsers by the server. What differs between them —
how Adroit Link is reached, the prompt editor, the operating system — sits
behind small interfaces each build implements.

## Alternatives considered

- Keep a native app per platform. Each feature would still be written per
  platform.
- A Rust UI compiled to WebAssembly for every build. adroit-chat would have to
  be embedded across a language boundary, and iOS would still need a shell of
  its own.

## Consequences

- The rules the window changes by are TypeScript, tested with Vitest.
- iOS gets the features the desktop has, files and terminals included.
- Embedded Neovim remains a desktop feature, behind the prompt editor's
  interface.
