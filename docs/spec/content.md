# Content

A window can keep sessions, terminals, files and new-session drafts in tabs.
Each tab can be split beside or below a view, and splits can nest. Opening
something already shown selects its existing view. Tabs can be reordered,
a pane moved into its own tab, and a tab merged into the previous one.
Panes can be exchanged, rotated, moved beside another view or to the edge of
a tab, or reduced to the focused view alone. Rearranging preserves each
view's unsubmitted input. Equalizing gives the same share to parts along the
same axis, including those made by repeated splits.

Closing a pane or tab gives up its view, without stopping the session or
terminal. Stopping a program is a separate action. The header and details
follow the focused pane. A terminal shown more than once uses the focused
pane's size.

Tabs, focused panes and split sizes are restored in the same browser for
the paired machine. Layout storage holds references to resources, not their
contents. Invalid stored layouts are ignored.

A command picker finds sessions and known work folders by name or path,
without closing the current views. It can narrow sessions by their state and
brings those waiting on the user first. A chosen folder can start a session,
a shell, or a Neovim terminal on its machine.

The details panel of a session can be arranged in the browser's settings:
which of its tabs it shows and in what order, and likewise for what its
overview shows. The arrangement is kept in that browser, applies to sessions
opened after it changes, and can be put back to Adroit's own. A tab or part
a session does not have is skipped, and the panel keeps its first tab when
every tab is left out.

The page and its conversations are drawn in a named theme of each kind,
light and dark, chosen in the browser's settings among the themes Adroit
comes with (Nightfox and its sibling themes, TokyoNight, Catppuccin,
Gruvbox, Kanagawa and Rose Pine among them); the theme of the kind in force
is drawn, following the system when the browser is set to. Without a choice
the dark one is Nightfox and the light one Catppuccin Latte. The choice is
kept in that browser and takes effect at once.
