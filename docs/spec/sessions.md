# Sessions

Stopping a session ends its agent and keeps the session in the tree. Its
conversation can still be opened and read after the host has ended or the
machine has restarted. A stopped conversation accepts no prompts or answers
to old permission requests.

A stopped conversation can be continued from the agent's own record, in a
new running session with the same agent and working folder. The cached
conversation of the stopped session stays available.

Continuing an agent record that is already running opens that running session;
it never starts another agent on the same record.
