# Editors

A file opens the same way from the tree, the command picker, a session's
details and its conversation: in the editor files open in when it is text that
can be edited, and in a viewer otherwise. An editor opens a file, never a folder.

Text with a drawn form, which is Markdown, HTML and SVG, opens in the viewer.
Edit there goes to the editor files open in, in the same pane, and View goes
back; the session the file was opened from stays beside both. The viewer draws
what was typed in Monaco and is not saved yet, and what the disk holds of a file
in any other editor, which keeps running meanwhile. A file already shown is
selected as it stands, in either.

## Monaco

Every window has an editor of its own, Monaco, in the desktop app, a browser and on a
phone, for a file of any machine it lists. It opens as a tab, can be split and
moved as other views are, and colours the languages it knows. Completion and
checking are off until the user turns them on, language by language, in the
settings, which offer them while files open in Monaco. On a device used by
touch it is plain text.

A file is written when the user saves it. One that something else changed since
it was opened is not written over until the user says so. Closing the last view
of a file with changes not saved asks first. What is shown of one file in
several views is the same text.

## Those of the user's computer

The desktop app also offers the editors found on the computer it runs on:
Neovim, Helix, Emacs and one whose command the user names, each
[provided by an extension](extension.md). They run in a terminal there, with
the user's own configuration, whichever machine the file is on. Which editor
files open in is chosen in the settings; until then it is Monaco. Each is
turned on and off there among the app's extensions, whatever the machine. Where
there are several, a file's menu offers the others, and opens the file in the
one chosen at once.

A file of another machine is opened as a copy, and each save is carried back to
that machine. One changed there meanwhile is not written over until the user
says so. A save that cannot be carried, as when the machine is out of reach, is
kept and tried again once it is linked, the editor and the app closed meanwhile
included. The copy is deleted once its editor has ended and what was saved in
it is carried back, or the user lets it go.

## What can be edited

Files of UTF-8 text up to 4 MiB can be edited.
