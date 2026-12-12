# Make the prompt editor a window extension carried as an editor surface

Status: Superseded by 20261213-write-prompts-in-neovim-through-adroit-chat.md.

## Context

A prompt written in Neovim is the desktop's alone and is now the user's
choice. The editor has to run where the user types, whatever machine the
session is on, and what it draws has to sit in the conversation where the
input field is.

## Decision

The prompt editor is a window extension. Its editor runs beside the desktop
shell, and its screen is carried to the window as an editor surface — the
lines, the cursor, the completion menu and the command line, as Neovim's UI
attach tells them — for the window to draw in the conversation's input slot.

## Alternatives considered

- Run the editor on the session's machine. Typing would wait on the network,
  and the editor would not be the user's own.
- Run the editor in a terminal drawn in the window. Its menus and command
  line would be the terminal's, apart from the window's look.

## Consequences

- adroit-chat needs no change: the editor fills the input slot it offers.
- Editors that speak a terminal only can come later, carried as a terminal.
- The editor does not see the remote machine's files; names to complete come
  through the core.
