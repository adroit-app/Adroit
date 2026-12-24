# Menus of a file tree

The button beside the search opens the tree's own menu: it makes files and
directories, pastes, and reads the tree again. Each row has a menu of its own,
opened with the button at its end or a right click. A file is opened there,
and one version control sees changed has its changes shown; in a directory,
files and directories are made, what was copied or cut is pasted, and a
session or a terminal is started. On the machine the app runs on, a file is
shown in Finder, or the system's file manager elsewhere, and a directory is
opened there. A row's menu acts on that row, or on every
one marked when it is one of them, and says how many. Each choice with a key
names it.

# Creating files

Files and directories can be created in the folder selected in a file tree,
or beside a selected file. With no selection they are created in the tree's
root; Escape in the tree clears the selection. A relative name can make parent directories too; a trailing slash
makes a directory. Existing entries are never overwritten. Names cannot
contain `.` or `..` components, and links within a name are not followed.
A refused creation keeps the name being written so it can be corrected.

The machine's `file` stream accepts
`{"op":"create","folder":"/work","name":"docs/note.md","directory":false}`.
`folder` is an absolute path; `directory` defaults to false. The answer is
`{"op":"created","path":"/work/docs/note.md","directory":false}`, or
`{"op":"refused","reason":"…"}`. Each stream carries one request and answer.

# Copying, moving and trashing files

Files and directories are marked in a file tree, or unmarked, one at a
time; copying, cutting and trashing take every one marked, or the one
selected when none is. What was copied or cut is pasted where a new file
would be created, on the machine it came from. A paste of what was cut
moves it, after asking; trashing asks first and puts it in the machine's
trash. A name taken where it is pasted is skipped and said so; nothing
there is overwritten. One that cannot be done is said so with why, and the
rest still go; what was cut and did not move stays to be pasted elsewhere.
A directory is never pasted inside itself, and a link is copied as a link.

The `file` stream accepts
`{"op":"transfer","paths":["/work/a.md"],"folder":"/work/docs","moving":false}`,
answered with `{"op":"transferred","paths":["/work/docs/a.md"],"skipped":[]}`,
and `{"op":"trash","paths":["/work/a.md"]}`, answered with
`{"op":"trashed","paths":["/work/a.md"]}`. Either answer carries
`"failed":[{"path":"…","reason":"…"}]` when some could not be done, and
either request may be answered with `{"op":"refused","reason":"…"}`.

# Reading and writing text

The `file` stream accepts `{"op":"read_text","path":"/work/a.md"}`, answered
with `{"op":"text","text":"…","version":"…"}`. The `version` names the text: it
is the same wherever the text is. Text that is not UTF-8, or over 4 MiB, is
refused.

`{"op":"write_text","path":"/work/a.md","text":"…","over":…}` writes a file
whole, where it holds what `over` says: `{"is":"version","version":"…"}`, the
text of that version; `{"is":"nothing"}`, no such file yet; or `{"is":"any"}`,
whatever is there. It is answered with `{"op":"written","version":"…"}`, or
with `{"op":"changed"}` when the file holds something else, which is left as it
is. Either request may be answered with `{"op":"refused","reason":"…"}`.

# Marks of what is being changed

A file tree marks at the end of its row each file the version control
keeping it sees changed in what is being worked on, with the letter it
gives the change: a file new to git with `?`. A directory holding one is
marked with a dot. The marks follow the disk while the tree is shown.
