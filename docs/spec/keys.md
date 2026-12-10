# Keys

The key list can be opened while working, including while writing a prompt
or using a terminal. It shows the current bindings, their actions and where
they apply, with the current area first. Closing it returns to the work
without changing the text being written. The same list is available in
Settings.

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
