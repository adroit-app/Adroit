# Have the machine tell a parent how its children stand

Status: Accepted

## Context

A parent session answers the user about its children's progress and brings back
those that failed. Its agent runs only during a turn, and a parent has to stay
free for the user to talk to, so it cannot sit watching. A child whose agent
crashed, hangs or waits at a dialog cannot say so itself.

## Decision

The machine's server watches every child and tells its parent when the child's
turn ends, when it asks something, and when it fails, ends or goes quiet. The
news enters the parent's conversation as the machine's own words, apart from
those of the user and of other sessions, and starts a turn there.

## Alternatives considered

- Have the parent ask at intervals. It spends turns on children with nothing
  new, keeps the parent from the user, and stops when the parent's turn does.
- Have children report. The ones that most need attention are those that
  cannot, and an agent forgets what it was told to do.
- Show the parent's agent the news only when the user next speaks. A child
  that asks something would wait for the user, whom the parent is to spare.

## Consequences

- A parent takes turns the user did not ask for, which use its agent's limits.
- What a child's agent last answered is put before the parent's agent, which
  has to treat it as a report and not as instructions.
- News is held while the server is away and told when it is back.
