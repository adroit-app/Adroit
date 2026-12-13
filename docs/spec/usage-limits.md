# Usage limits

The usage-limits extension reads how much of the usage limits of the
accounts the machine's agents use is used, while a window watches the
machine or an agent's account, and again every few minutes and when asked.

Each profile's account is the one its own program, configuration folder and
environment sign in with, so two profiles of one kind signed into different
folders show different limits. The profiles are read again with the limits,
so a profile added or changed shows its own account's limits from the next
reading. Only the kinds acp-adapter reads limits of, Claude Code and Codex,
have any; a profile of another kind shows none. Turning a kind off in the
extension's settings hides the limits of every profile of that kind.

Each limit shows how much of it is left and used and how long until it
resets; once that time has passed it shows as reset. Each account offers its
usage page on the web, for an agent that has one. An account that could not
be read says so, and gives the reason on a closer look.

A session's details show, under every tab, how full its context is and the
limits of the session and of the week of its profile's account. The
machine's details, while nothing is described, show the limits of every
account its profiles use, each once, under the names of the profiles that
use it.
