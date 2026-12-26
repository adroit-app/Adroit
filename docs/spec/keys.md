# Keys

The footer names the area receiving keys. While a Neovim prompt has focus,
it follows that editor's actual mode, including changes that leave focus
in place. Moving to the tree, details or conversation replaces the editor's
mode with the area that now receives the keys.

The keys that move between panes go to the pane lying that way in the
content, whatever the one left shows, and to the tree or the details only
from the content's edge. Coming back from them, the pane along that edge is
the one selected. Coming to a conversation so, or leaving its prompt, the keys
go to what it says, to read back through it at once. Only what is being typed
in shows a cursor.

Coming to the tree, the keys are on the row of what is shown, or else on the
one they were last on. A row that leaves the tree, as a session closed does,
leaves the keys to one near it, and closing something from the tree keeps them
in the tree.

The row the keys are on is ringed, in the tree and in the details, apart from
the one that is shown. In the details, the keys that move in the tree move
through what can be pressed there, and scroll through what a view has left to
read before they leave it. Coming to the details, or to another of their tabs,
the keys are on its first row, or on the one being read. The keys for the next
and previous tab, and those for a tab by its number, work in every tab, the
files' included, and each tab names the key that shows it while the keys go to
the details.

The key list can be opened while working, including while writing a prompt
or using a terminal. It shows the current bindings, their actions and where
they apply, with the current area first. Closing it returns to the work
without changing the text being written.

A conversation's focused transcript takes adroit-chat's Vim keys for moving
through items, scrolling, searching, folding and copying. Adroit's own key
sequences still finish there and move between the prompt and transcript.
The embedded chat owns its transcript bindings; `keys.toml` changes Adroit's
host bindings.

An action that steps through something, such as the tabs, the sessions that
need the user or a pane's size, repeats: once a sequence bound to it runs, its
last key alone runs it again, and so does another key that completes, after
the same keys before it, a binding stepping through the same. A key held with
Ctrl repeats only as it is bound. The mode chip says `REPEAT` meanwhile, and
any other key ends it and does what it does.

The keys that start a session or a terminal open it where the
[content](content.md) says. What a browser keeps a chord for has a sequence
too. Beside macOS, where the key every such chord holds includes Shift, only
the sequence opens it in a tab of its own, and the key list leaves the chord
out.

The bindings can be changed with a `keys.toml`, kept by the browser:

```toml
[tree]
"Ctrl+n" = "cursor.down"
j = "none"

[global]
"Ctrl+q w" = "pane.next"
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

The keys that stop what is shown or selected end a session step by step: they put a running one to sleep, close
one asleep, failed or interrupted, and offer to delete one closed, which the
user confirms. Holding them down takes one step only. Where a running one cannot
sleep now, the window says why and offers to close it instead, which pressing
the keys again does.
They do so wherever the focus is, also while text is being written. Deleting
with a modifier is always the text's own.

They also end a terminal or an editor, shown or selected in the tree. A
terminal whose shell waits for a command, and an editor of Adroit's own with
nothing unsaved, end at once. Otherwise the window says what is running or
would be lost and asks, and pressing the keys again ends it all the same. An
editor that runs in a terminal is always asked about, as is any terminal not
opened for a shell or whose program the machine does not tell. What a shell
runs in the background, or in a script of the same shell, is not noticed.

A confirmation is answered from the keyboard alone: the first letter of what
it offers to do, such as `d` for Delete, does it, and Escape cancels. Its
buttons name these keys. A key still held from before the question was asked
does not say yes.

A row of the tree has a context menu offering what its keys and its own
buttons do there, and copying its name or its path. A machine's, a workspace's
and a worktree's is behind a button on the row too. The menu names the keys
that do the same, is moved through with the arrow keys and closed with Escape.

On a touch screen nothing names a key, except the key list and the key
settings, which are about them. The keys still work with a keyboard attached.
