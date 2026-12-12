# Start agents through the adroit-chat crate

Status: Accepted

## Context

adroit-chat describes the agents its hosts run and starts each through
acp-adapter, with Claude Code's permission tool and each agent's terminal
sign-in served by the program that embeds it. Adroit started the same
agents through acp-adapter with code of its own, so every agent adroit-chat
learned to start, and every change to how one starts, had to be made twice.

## Decision

A session host starts its agent as the adroit-chat crate describes and
connects it, and the program serves what adroit-chat asks of a program that
embeds it.

## Alternatives considered

- Keep starting agents through acp-adapter directly. The two ways of starting
  an agent drift apart, and Adroit lags behind each agent adroit-chat adds.
- Run adroit-chat's own Chat in the session host. The Chat is one client with
  one session; a session host serves many clients one log, which the Chat
  does not keep.

## Consequences

- The agents Adroit runs, and how each is started, change in adroit-chat.
- What Adroit needs of an agent that adroit-chat lacks is added there rather
  than beside it here.
- The session host still runs an ACP program itself, in the session's folder,
  since adroit-chat's connection to one names no folder.
