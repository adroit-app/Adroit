# Keys

The key list can be opened while working, including while writing a prompt
or using a terminal. It shows the current bindings, their actions and where
they apply, with the current area first. Closing it returns to the work
without changing the text being written. The same list is available in
Settings.

An action that steps through something, such as the tabs, the waiting
sessions or a window's size, repeats: once a sequence bound to it runs, its
last key alone runs it again, and so does another key that completes, after
the same keys before it, a binding stepping through the same. A key held with
Ctrl repeats only as it is bound. The mode chip says `REPEAT` meanwhile, and
any other key ends it and does what it does.

The bindings can be changed with a `keys.toml`, written in Settings and kept
by the browser:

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

A row of the tree has a context menu offering what its keys and its own
buttons do there, and copying its name or its folder's path. The menu is
moved through with the arrow keys and closed with Escape.
