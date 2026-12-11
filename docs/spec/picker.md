# Picker sources

The picker and the directory chooser offer the folders Adroit has worked in,
the repositories ghq keeps, and the visible child folders of configured roots.
Roots themselves remain available in the directory chooser. Each opening
reads the sources again, so newly created folders can be offered.

An address naming a repository offers a ghq clone after matching work folders,
unless ghq already keeps it. The clone runs in a terminal on the machine so
the user can answer authentication and trust questions there. A successful
clone takes its directory as the chosen folder, for a new-session draft,
shell or Neovim. A failed clone stays in its terminal with its output. When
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
