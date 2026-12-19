# Keys

The footer names the area receiving keys. While a Neovim prompt has focus,
it follows that editor's actual mode, including changes that leave focus
in place. Moving to the tree, details or conversation replaces the editor's
mode with the area that now receives the keys.

The key list can be opened while working, including while writing a prompt
or using a terminal. It shows the current bindings, their actions and where
they apply, with the current area first. Closing it returns to the work
without changing the text being written.

A conversation's focused transcript takes adroit-chat's Vim keys for moving
through items, scrolling, searching, folding and copying. Adroit's own key
sequences still finish there and move between the prompt and transcript.
The embedded chat owns its transcript bindings; `keys.toml` changes Adroit's
host bindings.

An action that steps through something, such as the tabs, the waiting
sessions or a window's size, repeats: once a sequence bound to it runs, its
last key alone runs it again, and so does another key that completes, after
the same keys before it, a binding stepping through the same. A key held with
Ctrl repeats only as it is bound. The mode chip says `REPEAT` meanwhile, and
any other key ends it and does what it does.

The bindings can be changed with a `keys.toml`, kept by the browser:

```toml
[tree]
"Ctrl+n" = "cursor.down"
j = "none"

[global]
"Ctrl+q w" = "window.next"
```

Each table is an area, or `global` for every area after its own, and each
entry binds a sequence of keys to an action; `none` takes the keys away
there. The keys list names each binding's action and table, and marks those
the file changed. A file with a mistake is kept as written and reported, and
the bindings in force stay as they were.

Settings lists every binding, action by action or area by area, and changes
the `keys.toml` for whoever would rather not write it. Keys are recorded as
they are pressed, or typed as the file writes them; keys that clash with
another binding there, or that a plain key bound everywhere would take from
typing, are warned of before they are kept. Each change is written into the
file at once and goes into force; a file that writes one binding to a line
keeps its comments and order. A binding, an action's
keys or every binding can be put back to Adroit's own. The file itself can
still be written by hand there.

The keys that stop a session, pressed on one already stopped, offer to forget
it, which the user confirms. Holding them down only stops it.

A confirmation is answered from the keyboard alone: the first letter of what
it offers to do, such as `f` for Forget, does it, and Escape cancels. Its
buttons name these keys. A key still held from before the question was asked
does not say yes.

A row of the tree has a context menu offering what its keys and its own
buttons do there, and copying its name or its path. A machine's, a workspace's
and a worktree's is behind a button on the row too. The menu names the keys
that do the same, is moved through with the arrow keys and closed with Escape.
