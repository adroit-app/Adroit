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
