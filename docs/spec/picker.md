# Picker sources

The picker and the directory chooser offer the folders Adroit has worked in,
the repositories ghq keeps, and the visible child folders of configured roots.
Roots themselves remain available in the directory chooser. Each opening
reads the sources again, so newly created folders can be offered.

The machine's settings file accepts a `[picker]` table. `ghq` is a boolean,
true by default; false leaves ghq's repositories and roots out of these
offers. `roots` is an array of directory strings, empty by default. Each
nonempty directory is an absolute path, or `~` or `~/…` for a path under the
machine user's home folder. Unreadable roots do not prevent other sources
from being offered.
