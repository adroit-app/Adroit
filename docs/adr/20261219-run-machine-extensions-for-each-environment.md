# Run machine extensions for each environment

Status: Accepted

## Context

Extensions are turned on and set up in the settings, are told the agents
sessions start with, and name an account by its profile's id. Environments
have settings and profiles of their own, so two of them can use one id for
different accounts.

## Decision

Each environment runs the machine extensions it turns on as processes of its
own, told only of that environment.

## Alternatives considered

- Run each extension once for the machine and name the environment in its
  messages. Every extension's author would have to keep environments apart,
  and one set of settings would serve all of them.

## Consequences

- The extension protocol does not know of environments.
- An extension turned on in several environments runs once in each.
