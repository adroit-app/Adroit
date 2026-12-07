# The tools a session's agent is given

Each session the machine runs gives its agent an MCP server named `adroit`.
Through it the agent works with the machine's other sessions as the user
would in Adroit, and every session it starts or prompts is shown to the user
there like any other.

The agent can:

- list the machine's sessions, each with its folder, its agent and whether it
  runs, waits on the user, or was stopped or released, the calling session
  marked;
- start a session with a first prompt, in a folder and with an agent it
  names, or else in its own folder with its own agent, and in a new worktree
  when it names one;
- prompt another session, as the user would, without waiting for the answer;
- read the last messages of a running session's conversation: what was
  prompted and what its agent answered, in words;
- stop a session's agent, keeping the session to be continued; with no
  session named, its own, once it has been told so.

A session cannot prompt itself. What a tool cannot do is told to the agent as
the tool's error, and changes nothing.

The server acts through the machine's server, as a client of its user; it
works while the machine's server runs. A session host run on its own, outside
a server, gives its agent no such server.
