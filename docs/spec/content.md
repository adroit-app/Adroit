# Content

A window can keep sessions, terminals, files, [web pages](pages.md) and new-session drafts in tabs.
A draft that starts its session gives its place to that session. Each tab can be split beside or below a view, and splits can nest. Opening
something already shown selects its existing view. Tabs can be reordered,
a pane moved into its own tab, and a tab merged into the previous one.
Panes can be exchanged, rotated, moved beside another view or to the edge of
a tab, or reduced to the focused view alone. Rearranging preserves each
view's unsubmitted input. Equalizing gives the same share to parts along the
same axis, including those made by repeated splits.

Every scrollbar in the window looks the same, and is in sight only while the
user scrolls what it belongs to, and a moment after.

Each pane has one bar, as Vim's winbar: how what it shows stands, its name,
its menu and closing it. A terminal's menu stops it, last and apart. A session's name is changed in place there, from a
double click, its key or the menu. The menu also splits the pane or keeps it
alone, opens the conversation in the agent's own terminal, and, last and apart
from the rest, puts the session to sleep, closes it, or deletes one closed, naming the keys
that do each. While the conversation is in the agent's terminal, the bar says
so and takes it back to the chat. A closed session shows, in the place of its prompt, that it is
closed and a way to continue it, with the mode, model and effort it last ran
with to change first; its new agent starts with those chosen. There, and in
its menu, it can be deleted instead. One that failed or was interrupted shows
the same, and can be closed instead.

The chat's ring shows how full the session's context window is. For an agent
that tells what fills it, the ring opens the breakdown, and so does
`/context` in the prompt, also while a turn runs and without adding to the
conversation. A stopped session offers no breakdown.

For an agent that manages its MCP servers, `/mcp` in the prompt shows how each
stands and turns one on or off, connects it again, and signs in to it or out.
A sign-in's page opens as a web link of the conversation does, beside the
window. Where that is another machine than the session's, the browser cannot
open the last page of the sign-in, and its address is pasted into the chat
instead. A stopped session offers none of it.

Each tab has its own close button. Closing a pane or tab gives up its view,
without stopping the session or terminal. Stopping a program is a separate action. The header and details
follow the focused pane. A file opened from a session keeps that session's
details beside it, as they were, and leads back to it, while the session is
open. In the session's place, the file keeps the session open behind it, and
closing its pane shows the session again. While the tree's cursor is on a machine, the details
describe that machine instead. A terminal shown more than once uses the focused
pane's size.

A session, terminal or file opened from the tree, and a file opened from a
session's details, takes the place of the focused
pane's view, whose session or terminal keeps running. A click or Enter opens
it so; with Shift, or from the row's menu, it opens in a tab of its own. A
new-session draft holding text or images not yet sent, or starting its session, and
an [editor](editors.md) holding changes not saved are not replaced: the row then opens in a tab of its own too. What is already
shown is selected either way. The focus moves to what was opened or selected,
except after a touch, which would open the keyboard. What is started from the tree, and what the
command picker finds, opens in a tab of its own.

The keys that start a session or a terminal in the folder selected or shown
open it in place of the focused pane's view, by the same rules, so that it
lands in the pane the user is in; with Shift they open it in a tab of its own.

Tabs, focused panes and split sizes are restored in the same browser for
the paired machine. Layout storage holds references to resources, not their
contents. Invalid stored layouts are ignored.

A command picker finds sessions and known work folders by name or path,
without closing the current views. It can narrow sessions by their state and
brings those waiting on the user first. A chosen folder can start a session
or a terminal on its machine.

The log of a worktree goes back through the trunk it left, and shows where its own
changes end and what the trunk already held begins.

The details panel of a session is laid out on a page of the browser's
settings, on a picture of the panel: its tabs, each named and with an icon
or none, the components each tab shows, and a foot shown under every tab.
Usage and Machine are components of this layout, placed in the foot by
default; they can be moved, folded or removed like the other components.
Machine shows processor, graphics, memory and storage readings; readings
that cannot be obtained are shown as unavailable.
Components are placed by tapping their entry, dragging them onto the picture or with the keys,
one beside another or under it, and each can start folded to its heading.
One component can stand on several tabs and in the foot, once on each, and
shows there on its own terms. Tapping the entry of one placed goes to where
it is, and to its next place when tapped again; it never moves it. Usage and
Machine draw the meters picked for that place, at least one.
The layout is kept in that browser and can be restored to Adroit's own. A
change applies at once to the sessions open in every window of that browser,
and each panel keeps its chosen tab while the layout still has it. An arrangement kept by an
earlier version is read as the same tabs. A component a session does not
have is skipped, as is a tab left with nothing it has, and the panel keeps
its first tab when it would keep none.

As Adroit ships it, the panel opens on an overview of the session, followed by
a tab each for its activity, its conversation, its files, its changes, its
timeline, what GitHub holds for it and its messages with other sessions. The
overview says first how the session stands: what it does and for how long, or
what it asks the user or its [parent](families.md), in a dialog or in words,
which leads to where that is answered in the conversation; once it rests, since when and what it answered. Its agent and
model, branch and folder stand with it. Under that are its
timeline, the files it changed, the pull request of its branch, what runs
and the links of its conversation. A part with nothing in it is not drawn, and the tabs of the timeline,
of GitHub and of messages are there only once they hold something.

Changed files are those that differ from the branch the worktree goes back to,
committed or not, each with the lines added and removed, and opening in place to
its diff. The Changes tab instead shows what is not committed yet, and the
history.

Activity gathers what a session has running and has run: the agents it handed
work to, the shells it left in the background, and the other processes its
agent started, what runs first. Each opens in place to tell more: an agent's
task, what it does now and what it answered; a shell's command and the end of
its output; a process's command, folder, ports, and the processor and memory
it uses. From there an agent or a shell is shown in the conversation. The
processes one started stand under it and can be folded away. A shell or a
process can be stopped, a shell with all it started; one that does not end
when asked can then be forced to. Running is the same list in short, with only
what runs.

Prompts lists what the user asked, the last first: when, how the work it led
to went and how long it took, and how many files it changed. It marks the one
whose part of the conversation is being read. Each opens to what was asked and
answered, drawn as Markdown as the conversation draws it, and to the changes
made for it. From each the conversation can be taken to it, or the prompt put
back in the composer to change and send again, or used in a new session. What
is listed is the history this window holds, so earlier prompts join as it is
read further back.

Links lists where the conversation leads, whoever brought it up: pull
requests and issues, pages, and what the session's machine serves. Each is
called what the conversation calls it, and says whether the user gave it or
the agent made it. Adroit never asks a page what it is called. An address
served on the session's machine opens only in a window that machine serves.

Each section an extension adds about a worktree is a component of its own,
listed under the extension's name with the sections the machine's extensions
declare; one placed that the machine does not have is said to be missing
there and kept. A section appears while the extension adds it, where it is
placed. Previously fixed meters move into the foot when reading an older
layout, without changing its tabs; removing them afterwards keeps them
removed.

The page and its conversations are drawn in a named theme of each kind,
light and dark, chosen in the browser's settings among the themes Adroit
comes with (Nightfox and its sibling themes, TokyoNight, Catppuccin,
Gruvbox, Kanagawa and Rose Pine among them); the theme of the kind in force
is drawn, following the system when the browser is set to. Without a choice
the dark one is Nightfox and the light one Catppuccin Latte. The choice is
kept in that browser and takes effect at once.

Themes of the user's own are offered beside Adroit's. They are kept in a
machine's themes folder, `themes` beside its settings file, each a file in
Ghostty's theme format named as the theme, and are read when the settings'
Appearance page shows that machine and when asked again there. A file that is
not a theme, or takes the name of one of Adroit's, is named there and not
offered. The browser keeps what it read, so a theme of one's own chosen there
is drawn without the machine it came from.

On a phone, the conversation has the screen to itself. The tree and details
open one at a time over it and can be dismissed by tapping outside them.
By touch, swiping a session or a terminal of the tree to the left shows its menu
and the ways to end it that its menu offers; the swipe alone does nothing.
Phone panel choices do not replace the desktop arrangement. Split panes
are shown one at a time on a phone, with a touch control to choose between
them; returning to a wide window restores the split. Splitting and arranging
panes are desktop operations and are unavailable on a phone. Touch navigation
chooses what to read without opening the input keyboard. Swiping the content
sideways turns to the tab beside it, and so does swiping the details; neither
goes past the last. A one-finger horizontal drag does not pan the conversation
or the page. Wide code and
tables can still be scrolled within their own boundaries, and vertical
scrolling remains available. Pinching the conversation changes the size of its
text, which is kept in that browser, and pinching a file shown sizes what it
shows; elsewhere two fingers zoom the page.

In a browser or a home-screen app, controls stay clear of the device's
safe areas and the on-screen keyboard. While the keyboard is open, what is at
the foot sits directly on it, and once it closes the page fills the screen
again. Focusing a field does not zoom the page, whatever size its text has.
Two fingers can still zoom it, except, in a home-screen app, while typing.

Recently read conversations are saved in this browser. A bounded recent part
is kept even when the full conversation is large. When reconnecting, a
saved conversation is shown at once as a read-only preview, and the live
conversation goes on from it: only what the machine logged after the saved
part is fetched, so the preview gives way as soon as that has arrived.
Questions still waiting for an answer are asked again however long ago they
came. Old permission requests are never replayed from the saved copy. Saving
is bounded and optional: denied or full browser storage does not prevent a
live conversation. Deleting a session or removing its machine removes its
saved conversation copies too. A brief loss of the connection leaves the
displayed conversation in place while the link reconnects; fresh history
replaces the preview when it has caught up.

A conversation opens at its end, however long it is: only its latest part is
fetched, with what still holds from before it, such as the session's settings
and whether it is running. Older history is fetched as the reader scrolls back
towards it, ahead of reaching it. A conversation with no saved part, or one that went on far beyond it or
does not go on from it, opens the same way. A session started by an older
version of Adroit sends the whole history until its host is started anew.

On a phone, settings open as a category list, with a way back to the conversation. Components in the Details panel can be selected and placed by touch without dragging.

Every settings page can be reached by touch without navigating the desktop
sidebar. Dialogs stay within the visible safe area while typing.

Short conversation connections do not flash a waiting page. Longer waits
show a quiet opening notice; a saved conversation remains readable with
reconnection status at its foot. A ready live conversation does not wait
for browser storage before it is shown.

Markdown in conversations and in documents shown leaves out images until the
browser's settings allow them, local images and web images each on its own.
Local images allowed, a conversation shows those within its session's folder,
and a document those within its session's folder when it lies there, else
within its own folder; either also shows those within the machine's temporary
folders, where agents keep what they make to show. Any other image, reached
through a link or otherwise, stays left out. The choice is kept in that browser
and applies to what is shown at once. An image left out while local images are
allowed says why in its place: the machine has no file at its path, the path
lies outside those folders, or the file is larger than is shown.
