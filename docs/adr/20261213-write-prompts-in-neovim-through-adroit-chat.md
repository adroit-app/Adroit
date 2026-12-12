# Write prompts in Neovim through adroit-chat

Status: Accepted. Supersedes 20261207-make-the-prompt-editor-a-window-extension-carried-as-an-editor-surface.md.

## Context

Adroit wrote prompts in Neovim with parts of its own: an extension that ran
Neovim, an editor surface carried to the window, and a page that drew it in
the slot adroit-chat offered. adroit-chat now writes prompts in Neovim
itself, run by its host beside the window, and no longer offers the slot.

## Decision

Prompts are written in Neovim through adroit-chat. The desktop app runs
adroit-chat's Neovim and relays it to each window's page, which hands
adroit-chat's Neovim input to the conversation in place of its own.

## Alternatives considered

- Keep Adroit's own editor and ask adroit-chat for the slot back. Two
  implementations of the same input would drift apart, and the Chat would
  carry a slot only Adroit fills.

## Consequences

- Adroit has no editor of its own: no editor kind of provider for
  extensions, and no extension that runs Neovim.
- How Neovim is drawn and typed in changes in adroit-chat, not here; what
  it lacks is added there.
- Reading the conversation in Neovim, and completions offered in Neovim's
  own menu, go with Adroit's editor.
