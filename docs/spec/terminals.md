# Terminals

A machine keeps terminal programs in its terminal host. Closing a view or
restarting the server leaves the program running. Opening the terminal
again attaches to its current screen. Stopping it ends the program.

A terminal whose program ends, by itself or stopped, closes its views in
every window, and a tab left with nothing else closes with them. What was
shown before it is shown again, and takes the focus only when the terminal
held it. While the terminal host does not answer, its terminals are taken to
run still. A failed clone waits for Enter before it ends, so that why it failed
can be read.

A session's agent can ask to be [told](mcp.md#terminal-tools) when a terminal
ends or shows a line it waits for.

Restarting the terminal host, which a window asks of its machine, ends every
terminal there and starts the host again on the program the machine's server
runs, so terminals started after it run there. The terminal host is shared by
the machine's [environments](environments.md), so this ends the terminals of
all of them.

The page can open the user's shell in a worktree, and a file in an
[editor](editors.md). A terminal an editor runs in is listed among the editors
rather than the terminals, by the file it was opened for. A terminal opened
from a session, by the user or by its agent, is listed in the tree under that
session, and goes on under the session that continues its conversation, after
the server restarts too. A terminal opened from no session, or whose session
is no longer listed, is grouped by the directory it started in, independently
of later directory and title reports from its program. A terminal whose
starting place is then unknown remains listed at the machine.

A terminal's folder is the one its shell last reported, when that is on the
machine itself; while the shell is logged in elsewhere, or reports none, it is
the one the terminal started in. A terminal opened from it starts there.

A terminal is listed by what it was opened for, in the words of whoever
opened it: an agent names each terminal it starts, and one Adroit opens for a
sign-in, a clone or an agent's own screen says so. The name stays until the
terminal ends. A terminal opened with no name, as a shell opened by hand is,
is listed by the title its program set, or else by the program in front in it.

The machine's settings file accepts `[shell]` and `[neovim]` tables, each
with a `command`, an array of the program and its arguments, and `env`, a
table of variables set for it. A shell terminal runs the shell's command,
the user's login shell when it is empty; a terminal asked to run `nvim` runs
the Neovim command in its place, with the arguments it was given, `nvim`
when it is empty. Both can be changed on the machine's Programs settings
page; the change is written into the settings file and terminals started
after it take it.

However fast a program writes, a view keeps up with it: it shows the screen as
it is at each frame it draws, and leaves out the states in between.

Each open view sends its keyboard input, committed composition text, paste
and size to the same program. Text can be selected and copied from its
screen. Adroit's pane navigation remains available while input is in the
terminal. The terminal host owns terminal modes and escape-sequence handling;
the page receives felis frames and sends felis input frames. An input method's
unfinished text does not stay on the terminal once its view is left.

When a program requests mouse input, clicks, drags and wheel actions reach
it through felis. Holding Shift leaves text selection and copying with the
browser. A pointer pressed in the terminal is released even when the pointer
leaves its view.

The wheel browses retained scrollback when the program is not taking mouse
input; Shift also permits browsing while it does. Each view keeps its own
scroll position. Typing, pasting, or choosing Back to live returns that view
to the program's current screen. Selected text remains available to copy
even when its rows move outside the viewport.

Programs can display kitty graphics alongside their text. Images follow the
native terminal's placement, scrolling and layering; they do not prevent
selecting and copying the text beneath them. Reopening a view restores its
images along with its screen.

A terminal is drawn in the page's named theme of the kind in force, its
sixteen colours, text and ground; one already open is drawn again in a new
theme at once. The terminal follows a program's palette and default-color
changes over the theme, and its cursor shape, color and blink requests.
Reduced-motion preferences keep a blinking cursor steady.

A browser keeps a font for its terminals: a family installed on its system,
named as the system knows it, drawn ahead of Adroit's own, and a size from 10
to 24 pixels. Terminals opened after the choice take it.
