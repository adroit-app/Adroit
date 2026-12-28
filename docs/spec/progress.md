# A script's progress in the conversation

An agent whose script handles many items can show the user one row in the
conversation with a progress bar, which the script moves by appending lines to
a file. The model takes no part between the start and the end. The row belongs
to the conversation the agent started it in; the steps of a plan belong on the
[timeline](timeline.md) instead.

## Starting a row

The `progress` tool takes `title`, `file`, the absolute path of the file the
script will append to, and optional `total`, how many items there are. It
returns at once with the row's `id`, whether it `updated` a row already there,
and `how`, the lines to write. The file need not exist yet. Lines already in it
count, so each run takes a new file.

Calling it again with the `file` of a row still running changes that row's
title, and its total when one is given, instead of adding a second. Once the
row has ended, the same call starts a new one.

A conversation has at most eight rows running. One more is refused until
another ends. Only the session's own conversation may start a row, not its
subagents, and only its own.

## What a script writes

Each line is one event, ended by a newline:

| Line | Says |
| --- | --- |
| `+ <item>` | an item succeeded |
| `! <item>` | an item failed |
| `> <item>` | an item is being handled now |
| `= <n>` | `n` items have been handled so far, failed ones among them |
| `total <n>` | there are `n` items |
| `done` | the script is through |

The item's name may be left out. A line that is none of these is ignored, and
one not yet ended by a newline waits for its end. Several processes may append
at once, as long as each writes a line in one append. Text that is not UTF-8
is shown with replacement characters, control characters are taken out, and
long names are cut; their lines still count.

```sh
for item in "$@"; do
  printf '> %s\n' "$item" >>"$file"
  if convert "$item"; then mark=+; else mark='!'; fi
  printf '%s %s\n' "$mark" "$item" >>"$file"
done
echo done >>"$file"
```

Emptying the file or putting another in its place starts the count over.

## What the user sees

The row shows how many items succeeded and failed out of how many, what is
being handled, and the names of the first hundred that failed. The text of the
lines is shown to the user and kept in the conversation's log. It is never
given to the agent, and is never taken as an instruction. When more items are
handled than the total said, the total shown grows with them.

The row changes at most about twice a second, less often the longer it has
run, and its last state is always shown.

It ends as completed with `done`, or as failed when items failed. It ends as
stopped, before the script said it was through, when the file is removed, when
the session ends, or when nothing was read from the file for half an hour. One
whose items were all handled by then counts as through. A script that died is
seen until then only by how long ago it last told anything. A session host that
is killed leaves the row as it last stood.

A running row does not make its session count as working, and the session's
turn ends as it would without it. It does keep an idle session from being put
to sleep, which would end the row; removing the file ends it earlier.

## What Adroit reads

Adroit reads the file outside the agent's sandbox. It opens only a regular
file, never through a link in its last place, and waits on no pipe or device;
until there is such a file there is nothing to read. The tool's answer says
nothing of whether the file exists or what it holds.
