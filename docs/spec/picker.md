# Picker

The picker goes to anything by its name, from wherever the keys are:

- the sessions, terminals and editors of every machine and environment in the
  window
- the folders worked in before, the repositories ghq keeps, and the visible
  child folders of configured roots
- the files of the repository that what the window shows works in
- the actions keys run, told with their keys

Each word typed has to be in a thing's name or in where it is, in any order;
a session is also found by its code and its agent, and what is on another
machine or in another environment by that one's name. A word is found as it is
typed, in any case and width, or as the first letters of consecutive words of
a name, and never as letters scattered over it. What was found is marked.

The best match comes first, whatever kind of thing it is: a name ahead of a
place, and among equals what the window showed lately. With nothing typed,
what waits for the user and what was shown lately come first, and Enter goes
back to what was shown before.

- `>` offers the actions alone.
- `@waiting`, `@running`, `@idle` and the other states offer the sessions in
  that state.
- The address of a [web page](pages.md), such as `localhost:5173`, offers to
  open it, on each machine that may serve it. One of the web is offered after
  what else it names.
- A path from `/` or `~` is followed through the machine's folders, those the
  picker would not offer otherwise included. Tab goes on into the one selected.

Enter opens what is selected: a folder as a new session's draft, a file in the
editor files open in. Ctrl+s opens a terminal in its folder instead. What the
window has found opens at once, though a machine or an extension is still
being asked; what an extension finds is added after it.

## Choosing a folder

Where Adroit asks for a folder on a machine, such as one to add as a
workspace, its own chooser is the picker over that machine's folders alone,
worked by the same keys. It finds them by name or by path, and Enter chooses
the one selected. Tab looks inside the one selected and Shift+Tab goes to the
folder above, so every folder the machine lets its user read can be reached
from the keyboard.

## Sources

The picker and the directory chooser offer the folders Adroit has worked in,
the repositories ghq keeps, and the visible child folders of configured roots.
Roots themselves remain available in the directory chooser. Each opening
reads the sources again, so newly created folders can be offered.

An address naming a repository offers a ghq clone after matching work folders,
unless ghq already keeps it. The clone runs in a terminal on the machine so
the user can answer authentication and trust questions there. A successful
clone takes its directory as the chosen folder, for a new-session draft
or a terminal. A failed clone stays in its terminal with its output. When
the user has moved elsewhere, completing a clone does not change their view.

The `adroit.github` extension offers `github:` to search the accounts the
machine's `gh` login can see. Choosing an owner writes `github:owner/` to
look through its repositories. Typing after the slash narrows their names.
A complete `github:owner/repository` can still offer that address when the
login cannot be read. Adroit keeps no GitHub token of its own.

The machine's settings file accepts a `[picker]` table. `ghq` is a boolean,
true by default; false leaves ghq's repositories and roots out of these
offers. `roots` is an array of directory strings, empty by default. Each
nonempty directory is an absolute path, or `~` or `~/…` for a path under the
machine user's home folder. Unreadable roots do not prevent other sources
from being offered. Both can be changed in the machine's General settings; the change is
written into the settings file, and the picker offers from it at once. A root
that is neither absolute nor under `~` is refused.
