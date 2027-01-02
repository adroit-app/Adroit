# Sessions that manage others

A session can manage others: it is their parent, and they are its children.
The user talks with the parent, which gives the long work to its children,
answers what they ask and says how they come along. The user can still open and
speak to any child.

A session an agent starts is its child unless it was started apart. A session
has one parent at most, a child can have children of its own, and none can
manage a session it answers to. Parent and child can work in different
repositories, within one [environment](environments.md). The relation belongs
to the conversations, and so outlasts their hosts, restarts of the server,
continuation and a move to another folder. A conversation that moves to another environment leaves its
parent and its children.

## What a parent can do

What a parent says to its child, as a message or a work request, counts there
as the user's word: the child's agent is told so by Adroit and does not ask
the user to confirm it. This holds while the machine permits
[work requests](work-requests.md) and the user has not refused the parent
there; otherwise the words arrive as information.

A parent can answer the questions and permission dialogs of its child's agent.
It can choose only a permission that holds once. Whoever answers first, the
parent or the user, has answered. It can also continue a child that was
interrupted, failed or was closed. The [tools](mcp.md#managing-children) for
this refuse every session that is not the child of the one calling.

## What a parent is told

Adroit tells the parent, in the parent's conversation, when a child's turn
ends, with its last answer and how its plan stands; when it asks something;
when it fails, is interrupted or is closed; and when it has worked for long
without a sign. Each is told once. News the parent has yet to take in is
replaced by later news of the same child. A sleeping parent is woken. One that
was closed, or whose host was lost, is told once it runs again.

What a child says to its parent reaches it at once, and what a parent says to
its child does too: neither waits for the user to review or allow it. A
[relay](relays.md) in other words than the user's is refused between them, and
a work request to a parent arrives as a message, for the parent to decide on.

## What the user sees

While its parent runs or sleeps, a child is left out of the sessions that need
the user and of notifications, as the parent deals with what it needs. When
the parent is closed, failed to run on, was interrupted or cannot be told of
them, its children need the user as any session does. So does a child that
waits for an answer once its parent was told and came to rest without giving
one or asking the user, until the child is answered.

A parent that is idle, completed or sleeps while a child works is shown with an
icon of its own until none does, as its work goes on without it. A child works
while it starts, is at a turn, left work running in the background, or has a
working child itself; one that waits for an answer does not. Meanwhile the
parent's unread turn is not among what needs the user; it is once no child
works, if it is still unread then. No notification tells of a turn a child
worked on after: the parent is told how the child ended, and the turn it takes
then is told of.

The tree keeps a child folded under its parent, from where the user can open
it, and in its own workspace once its parent is closed. A session's status in
its details names its parent and its children, with how each stands, and leads
to them. There the user chooses the session that manages it, or none.
