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
selected when none is. What was copied or cut last is pasted where a new file
would be created, on the machine it came from or on any other the window
lists. A paste of what was cut
moves it, after asking; trashing asks first and puts it in the machine's
trash. A name taken where it is pasted is skipped and said so; nothing
there is overwritten. One that cannot be done is said so with why, and the
rest still go; what was cut and did not move stays to be pasted elsewhere.
A directory is never pasted inside itself, and a link is copied as a link.

What is copied or cut goes to the system's clipboard too. In the desktop app,
files of the machine it runs on go there as files, which other programs can
paste, and files another program copied since are what is pasted in a tree. On
Linux a link goes there as what it leads to. In a browser, and for files of
another machine, their paths go there as text.

Between machines, the window passes the files on, so it has to stay open and
linked to both until they arrived; the tree says how much went. Each file or
directory chosen appears in the folder only once it arrived whole. What is
moved to another machine goes to the trash of the one it was on, once the
other holds it, with what was changed in it since it was sent; one that cannot
be trashed is said to be still there. Contents, links and permissions are
carried, but not owners or times.

The `file` stream accepts
`{"op":"transfer","paths":["/work/a.md"],"folder":"/work/docs","moving":false}`,
answered with `{"op":"transferred","paths":["/work/docs/a.md"],"skipped":[]}`,
and `{"op":"trash","paths":["/work/a.md"]}`, answered with
`{"op":"trashed","paths":["/work/a.md"]}`. Either answer carries
`"failed":[{"path":"…","reason":"…"}]` when some could not be done, and
either request may be answered with `{"op":"refused","reason":"…"}`.

## Between machines

`{"op":"receive","folder":"/work/docs","names":["a.md","img"]}` asks a machine
to take in what another sends under `names`. It answers
`{"op":"receiving","taken":["a.md"],"stage":"…"}`, with those of the names the
folder holds already, which are not to be sent, and the name of the folder in it
that keeps what comes until it is whole. The client then sends it the messages
below, ends its side, and is answered as a transfer is, with `skipped` and
`failed` naming what was sent rather than paths. A stream reset before its end
leaves nothing of what had not arrived whole.

`{"op":"send","paths":["/work/img"],"stage":"…"}` asks a machine for those
messages, leaving out what has the name the other told as `stage`; it answers
with nothing else and ends the stream after the last. The first byte
of a message says what follows it: `1`, bytes of the file last begun, and `0`,
one of these as JSON:

- `{"is":"file","path":"img/a.png","mode":420}` begins a file;
- `{"is":"directory","path":"img","mode":493}` is a directory, sent before what
  it holds;
- `{"is":"link","path":"img/b.png","target":"a.png"}` is a symbolic link;
- `{"is":"whole","name":"img"}` ends one of the names asked for;
- `{"is":"failed","name":"img","reason":"…"}` ends one that could not be sent,
  of which nothing is to be kept.

Paths are relative, parted by `/`, and begin with the name; `mode` holds the
Unix permission bits. A path that leads out of what was sent under its name is
refused.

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
