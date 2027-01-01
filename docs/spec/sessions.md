# Sessions

A running session can be put to sleep, closed, and then deleted. Asleep, it
stays where it is in the tree and goes on when it is next sent something. Closing a session
ends its agent and moves the session to the archive. Its
conversation can still be opened and read after the host has ended or the
machine has restarted. A closed conversation accepts no prompts or answers
to old permission requests. A closed session can be deleted, after the user
confirms: it leaves the archive and its log is deleted, while its
agent's own record stays for a new session to resume.

The archive, below the workspaces and Scratch in the tree, lists the closed
sessions of every workspace by when each was closed: in days, then weeks,
months and years, the longer ago the coarser. Each names the workspace it was
in, and continuing it brings it back there. All that was closed in one of
these periods, all that was closed up to one of them or up to one session, or
the whole archive can be deleted together, after the user confirms. While the
tree is filtered, that deletes only what the filter shows. The archive
keeps a session until the user deletes it.

A session can move to another folder of its machine and go on there with its
conversation. The user moves one from the tree, choosing the folder; its agent
moves its own with [a tool](mcp.md#moving-to-another-folder). It stays the same
session: its name, code, timeline, parent and children, correspondence and
unread mark go with it, open windows go on showing it, and the tree lists it
where it works now. The new folder's instructions, hooks and settings apply to
its agent from then on, while a permission the agent was given to keep in the
old folder no longer holds. Files stay where they are, and terminals opened
from the session run on in their folders.

A session moves while it is at rest, asleep or not. One that cannot sleep now,
is closed, was interrupted, or whose agent cannot take its conversation to
another folder is not moved, and the user is told why. When the move fails, as
when the agent does not offer the session's model there, the session goes on
where it was and the user is told why. Closed after a move, it is continued in
the folder it moved to; among the conversations its agent kept, which a draft
offers, it may still be listed in the folder it began in.

A session that failed or was interrupted stays in its workspace until it is
continued or closed. One that does not run, asleep or ended, and has been left
untouched for the days `kept_days` of the `[sessions]` setting says, `7` by
default, is closed by itself; `0` closes none.

A workspace stays in the tree once its last session is closed, so work can
start there again, until the user takes it out. It returns when a session
starts there. Its folder is offered to start in either way, while it exists.
A folder can also be put in the tree before anything has started in it.

A running session lists the processes its agent started, such as shells
and servers, each under the one that started it, with the memory and the
processor time it uses. The folder one works in and the TCP ports it listens
on are told when asked for, where the machine tells them. Any of them can be
asked to end, alone or with what it started, and one that does not end when
asked can be ended by force. The agent itself ends only with its session,
and a process is never stopped for another that took its process id.

Closing a session, or releasing it to be continued elsewhere, ends at once
every process it lists, with what each started. A process that had already
detached itself from the agent, as a daemon does, is not listed and goes on.

An agent can ask a form through ACP and receive its structured answer.
A question left open after a turn completes remains answerable until it
is answered or withdrawn.

A conversation offers the session's paths after `@`, opens what the user
clicks in it, and attaches, opens and copies images, as [the Chat's requests
of its host](chat-host.md) say. After `#` it offers the machine's other
sessions, found by code, name or folder, those closed last, and writes the
code, as `#k2m4`. A draft does too. A number alone is left as an issue's or a
pull request's. Agents are told that a code written so names the session.

A code written so in a message, or in the prompt being written, is a link
that opens the session it names, the latest of its conversation, closed ones
included; the pointer over it tells the session's name. A code that names no
session of the machine, or the conversation's own, stays text.

A closed conversation can be continued from the agent's own record, in a
new running session with the same agent and working folder. The cached
conversation of the closed session stays available by its full id. The tree
and the command picker show the conversation once, as its latest session, and
the view it was continued from shows that session in its place. Deleting a
session also deletes the ended ones its conversation went on from.

Continuing a cached conversation uses the agent program and launch settings it started with,
even if the machine's named agent configuration has since changed or been
removed. Older cached sessions without saved launch settings use the
machine's current agent configuration.

Opaque native launch metadata is retained privately with the session and
sent again when its host is reopened or recovered. Permission profiles
survive continuation and sleep; a live or sleeping conversation refuses a
different requested launch context. Older records without metadata retain
their existing defaults. The agent and its setup metadata travel privately to
the host and never appear in its command line or environment.

Continuing an agent record that is already running opens that running session;
it never starts another agent on the same record.

Sessions have names. A title the agent reports through ACP appears in the
tree and tab and remains available after the host stops. A name the user
gives is kept through later agent titles. Clearing that name keeps it until
the agent supplies another title, and lets the agent name the session again.

A name can be edited by double-clicking it in the bar of the session's pane or
pressing `R` in the tree, content or details. Enter accepts it; Escape or leaving the field cancels.
A first prompt line beginning `name:` supplies a user name as well. A
continued conversation keeps the name the user gave it.

Each conversation has a short code beside its name in the tree and tab. The
code stays through renaming, restarting and continuing the conversation. A
code is never reassigned to another conversation in its environment. A
conversation moved to another environment keeps its code unless that
environment has given it already, and is given a new one there then
([Environments](environments.md#one-conversation-one-environment)). Session operations and
streams accept the code wherever they accept an Adroit session id; a code
names the conversation's latest session, while an older session's full id
still opens that older record.

Under each workspace the tree lists its files, every session not closed, terminal and
[editor](editors.md) in it, its worktrees included, and then its worktrees, each
with its own. A session that [another manages](families.md) stands folded under
that one instead of beside it, whichever workspace it works in. A session holds
the terminals and editors opened from it, which are listed among the workspace's too. Each of these lists can be left out of
the tree, which the window remembers. A workspace, a worktree and each list
tell how many of each kind run in them.

The tree can instead be shown as a list. The two differ only in how they
present the environment's work, not in what they tell of it: the list says
of each session all the tree says, and lists the terminals and editors
opened from it under it as the tree does. It puts the sessions flat under
the environment's heading, those whose agent runs first, then those asleep
or interrupted, the newest first in each, with the folder each works in
under its name and a child under its parent, marked as one; the terminals
and editors no listed session opened follow the sessions, each saying where
it is. The files, which the tree lists by folder, it leaves out. A row of
the list offers what the same row of the tree offers, in its menu, its
buttons and its keys, and the parts the list shows can be left out of it as
they can of the tree. What hangs
under a session, its children and the terminals and editors opened from it,
rests folded until the user opens it, as in the tree, and the session's row
says how many of each there are; the window remembers which sessions are
opened. The window remembers which of the two it shows. A key switches between them too,
and the keys stay on the session they were on, or go to the nearest it has
there: the parent it is folded under, the session shown, or the environment.

The sessions, terminals or editors that run in a workspace, a worktree or the
whole tree can be closed together, after the user confirms, those asleep,
interrupted or failed included.

A worktree other than the main one can be deleted from the tree, after the
user confirms. What is not committed in it goes with it; its branch and
commits stay. The window first closes the sessions, terminals and editors in
it, which it tells before the user confirms, and keeps the worktree when one of
them cannot be closed. The machine refuses it while a session runs
or starts in it, and starts none there while it goes.

The tree distinguishes starting a host, working on a turn, waiting for the
user, idle, sleeping, failed and closed conversations. A conversation whose
agent ended its turn but left work running in the background is shown apart
from an idle one, where the agent reports such work, and so is one at rest whose
[children](families.md#what-the-user-sees) work. A host lost unexpectedly is
shown as interrupted and can be continued from the agent's record.
An agent at rest shows how its last turn ended, whether or not that was read.
It waits for the user when the agent said that it needs them, or when its answer
ends with a question. It completed only when the turn ran to its end with
nothing asked, no goal of the session's timeline left open, and no work reported
in the background. A turn that was cut short or left its plan unfinished leaves
the session idle, as one that has had no turn yet is. A turn the agent starts on
its own, such as to go on once work in the background ended, counts as any other
once it says something.

A completed turn is marked unread in each window until that window shows
its conversation in the foreground. Opening another window or leaving a
window in the background does not mark its results read. A late read
acknowledgment cannot clear a later turn's unread result.

The sessions of every machine that need the user stay in sight below the
tree, whatever is folded or filtered in it: those waiting for an answer and
those with an unread turn, whether it completed or failed. A child whose
[parent](families.md) is there to deal with it is not among them, nor told of
in a notification. Keys step through them. One leaves the list once it is answered or read, or once its session
sleeps or is closed; the tree still marks its unread turn. An interrupted
session is not listed there; the tree marks it.

While a window is not focused, it tells the user in a system notification
when a conversation comes to wait for them, and when a turn ends unread,
completed or failed, once each time. The settings choose which of the three
are told of; all are unless turned off. Conversations already standing so
when the window opens are not told of. Choosing the notification brings
forward the window that told of it and shows that conversation there. In a
browser the page asks for leave to notify at the first press in it.

Running sessions prevent idle system sleep on macOS, and ask logind and the
GNOME session to prevent it on Linux where they are available. The display
and screen lock keep their normal policy. macOS and logind inhibit idle
sleep only. GNOME's suspend inhibitor can also make the operating system
ask for confirmation or authorization when the user requests suspension.

The session host holds the inhibitor, so closing a client or restarting the
server does not release it while the session goes on.

The machine settings accept the top-level boolean `keep_awake`, which is
`true` by default. Starting the server with `keep_awake = false` lets the
session hosts it starts follow the machine's normal idle-sleep policy.
Hosts already running keep the policy they started with. The machine's General
settings change it in the settings file; the server takes it when it starts
again.

An idle session can sleep without ending its conversation. Its cached history
stays readable; opening it or initializing a client does not start the agent.
New input wakes it with the same id and code, saved launch settings and the
current host program. A closed conversation stays closed until explicitly
continued. Sleeping sessions do not hold a system-sleep inhibitor.

The `[sessions]` setting `idle_seconds` defaults to `1800`; `0` disables
automatic session sleep for newly started hosts. The user can put a session to
sleep at any time, its agent does so once its work is over, and one is put to
sleep when its workspace moves to another environment, whatever this setting
says. One that cannot sleep now says why, and the window offers to close it
instead. Sleeping requires a positive adapter checkpoint with no pending
requests, user questions or background work. A session whose last turn ended
waiting for the user does not go to sleep by itself. Agents without that
support stay running.

## Native terminal continuations

The sessions manager can hand an idle conversation to a supported agent's
native terminal interface. It first fences client input and obtains the
adapter's private continuation descriptor, then commits the boundary and
establishes that the old ACP writer and its process group have ended. A
descriptor alone never permits a second writer.

The terminal runner owns a generation-bound conversation lease. Starting,
resuming or waking an ACP session through the manager honors that lease.
Server restarts do not release a live native writer, and an abandoned
generation cannot authorize a terminal that starts late. The runner's death
alone does not release native children still running in its process group.
Retention keeps the source session's saved launch and identity until the
native reservation has been resolved. Once completion is observed, the
source is closed after a time untouched as any other session is.

A failed or closed terminal's pending generation can be explicitly revoked
without restarting its coordinator. Revocation cannot displace a live native
process group, and a late runner must still reject the revoked generation.

The native program inherits its terminal directly, with the adapter's command,
arguments, working directory and account environment. Its arguments and
environment remain private, outside conversation logs and agent tools.
Ctrl+C is handled by the native program without terminating its supervising
runner.

Once the native writer has ended, ACP can continue the same conversation from
its native history and saved launch profile. Old checkpoint choices are not
restored over changes made in the native interface.

A window can ask the machine to open a native terminal and later find that
terminal again after reconnecting. The machine returns only its terminal
identity; provider commands and account details never cross this boundary.
Returning from an ended terminal resumes the native conversation with its
Adroit name. A return request cannot displace a native writer that still runs.

Switching to the native interface and back keeps the current window's unsent
prompt and attached images. Closing that view detaches from its terminal;
the native program runs on and can be reached again after reconnecting.

## Starting a conversation

A draft's first prompt is written as a session's prompts are, in Neovim
where the desktop app runs it, and may carry images; sending it starts the
session with that prompt. A start that is refused leaves the prompt in the
draft, saying why, to send again once what it starts from is changed.

The window shows the first prompt as sent from the moment it is sent until the
agent takes it in, while the agent starts and after its conversation opens. One
the agent refuses stays in the conversation, saying why, to send again.

When an agent needs its account signed in, whether as a session starts, as a
closed one is continued or during a turn, the window offers to sign in
rather than only saying it failed. The sign-in runs in a terminal, as
[a profile's](profiles.md) does. Once it ends with the account signed in, the
window goes on by itself: a closed session is continued, the offer to sign in
goes from every conversation it shows of that account, and the prompt that
waited for it can be sent again. The offer also goes once the agent works
again. The user can also say that the sign-in is done, and does so for an
agent whose sign-in cannot be read.

The machine a draft starts on is chosen in its "Machine" field, among the
[environments](environments.md) the tree lists. One that is not linked or
cannot be used is listed but cannot be chosen. Changing it keeps the prompt
and its images, and offers that environment's agents, settings and folders in place
of the ones before. An agent the user picked stays picked where the other
has one of the same name. The folder stays between environments of one machine;
on another machine the draft starts in scratch until a folder there is
chosen. When the other cannot be reached, the draft stays where it was and
says why.

Where a draft starts is chosen under its "Starts in" field: scratch, the
folders the machine's sessions started in lately, and, once a path is typed,
the folders inside it. Scratch is offered on its own and never among the
folders used lately; a session in a worktree of its own offers its project.
Any other folder is typed or chosen.

A draft offers the startup settings its agent reports for the chosen folder
and conversation, such as model, effort and mode, beside its first prompt,
where a running session's are changed. An agent that does not offer startup
options remains usable with its own defaults.
Reading the choices creates neither a conversation nor the working folder.
While they are read for a new conversation, the window shows the ones the
agent last offered there, or else in another folder of the machine, and they
can be picked from. What the agent then reports takes their place, keeping
what was picked. If it no longer offers a pick, the draft says so, and a
prompt already sent is refused and kept rather than started without it.
Changing the agent, folder or retained conversation replaces the choices;
answers for an earlier selection cannot change the current draft.

Selected values reach the agent at session setup, before the first prompt.
The agent's setup response supplies the configuration the conversation actually
starts with. Adroit transports these ACP values without defining its own model
or permission vocabulary. A conversation already running or sleeping in
Adroit must have its settings changed after opening that conversation.

For a new worktree, the provider of version control resolves its future folder
before Adroit reads the agent's choices. This creates no worktree or
destination directories. If its destination changes before starting, Adroit refuses the
changed selections, takes back the worktree it just made and keeps the draft. A
worktree something was changed in or works in by then stays, and the refusal
says where.

A draft for a new worktree lets the user keep the current work as its base,
keep the base offered by an extension, or enter a different revision in the
owning version-control provider's syntax. An invalid base refuses the start
and keeps the draft; it never falls back to the current work.
A start that supplies a base without asking for a new worktree is refused
before creating a session.

A prompt not yet answered when its link failed, or when its conversation was
closed or gave its place to another view, is neither lost nor sent twice.
Once the window shows the conversation again, a prompt the session took
stays in it, shown as sent or queued until the agent takes it in. One the
session never took, or whose agent was cancelled or started anew before
taking it in, goes back into that window's prompt, ahead of what was being
written there, or is shown and sent again as it was sent when it holds more
than text.
A prompt the session's log no longer reaches back to is not given back,
since whether it was taken cannot be told.
