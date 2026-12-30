# Concept

This document describes what Adroit is for and the ideas every design decision
rests on. It is rewritten in place as the concept evolves; decisions built on it
are recorded as ADRs.

## What it is

Adroit is an Agent Workspace for people who live in Vim: one place to drive
any coding agent, by hand and the way you edit, from wherever you are.

Its unit is a **session**: a conversation with an agent such as Claude Code,
Codex, Pi or OpenCode. Sessions of different agents stand side by side. You
read each one as a conversation drawn from what its agent reports through the
Agent Client Protocol, you write to it in Neovim, and you move around the
whole window the way you move around Vim. When you want an agent's own
terminal interface, the session opens there and comes back when you leave it.

You start a session by talking. What the work turns out to be, and where it
belongs, shows as you go; nothing has to be chosen, named or declared before the
first word. A session begun in no particular place moves, with its conversation,
to the directory its work turns out to belong to, its **workspace**. When you
know the place beforehand, you start there.

A workspace holds every session Adroit runs in it. When the workspace is a git
or jj repository, its worktrees divide it: each session sits under the
worktree it runs in. When a line of work turns up that you will want to steer
yourself, a session can open it as a session beside it, usually in a worktree
of its own, with a first prompt that carries what it needs.

The session that opens others manages them for you: it is told how each comes
along, answers what they ask as you would have it, and tells you what you need
to know. You can carry work over several repositories by talking with that one
session, and step into any of the others when you want to.

When you work in contexts you keep apart, such as an employer's work and your
own, a machine holds an **environment** for each, with sessions, agents and
settings of its own. Until you make a second one, there is nothing to choose.

The work runs on a machine of your choosing: the one in front of you, a
desktop at home, a server in the next room. The same Adroit reaches it from
the desktop and from a browser, on a phone too, over the local network or over
Tailscale.

## Who it is for

People who live in Vim and work with several coding agent sessions at the same
time, often across repositories and often with more than one agent, and who
want that work to feel like editing rather than like operating a dashboard —
also when they have stepped away from the machine the work runs on.

## Where its value lies

What Adroit is chosen for is the hand on the work:

- **Any agent, the same way.** Every agent is driven through the same
  protocol, beside any other, with the program and the login the user already
  has for it, so you pick the agent for the work rather than the tool for the
  agent.
- **Writing in Neovim, if you choose.** On the desktop a prompt can be
  written in a real Neovim, with Vim's motions, operators and registers and
  with the mappings and plugins you configure it with, not in an input line
  that imitates a few of them.
- **Moving in Vim's grammar.** Panes, the tree of sessions and what is
  selected are reached with motions and acted on with commands, as text is in
  Vim.
- **The work wherever you are.** The sessions on any machine you have paired
  are in reach from the desktop, a browser or a phone, and answering one from
  a phone is the same answer as answering it at the desk.

What Adroit must do as well as any place for agent sessions, without being
what it is chosen for, is the ground under that hand: the sessions waiting on
you shown first, sessions that keep running when every window closes, and the
files, changes and history of each session at hand to read.

The work goes at the pace of your attention and your review. Adroit puts every
session in front of you and makes moving between them cheap; it does not
multiply what runs past you unread.

## Principles

- **The conversation is the agent's.** What a session shows is what its agent
  reports through the Agent Client Protocol; Adroit adds an envelope for order
  and delivery and never a vocabulary of its own for the conversation. The
  agent's own record is the source of truth, and what Adroit keeps of a
  conversation is a cache it can rebuild from that record.
- **No agent comes first.** Every agent Adroit supports is run the same way,
  side by side, with the program and the login the user already has for it.
- **Writing in Neovim is a choice.** On the desktop, a prompt can be written
  in an embedded Neovim configured by the user for it, specialised for input
  rather than replaced, as adroit-chat writes prompts in Neovim. Where no
  Neovim can be started, in a browser, on a phone or on a desktop without
  one, prompts are written in a text field.
- **What the core does not need comes as an extension.** Reading git and jj,
  GitHub, how much of an account's limits is left and the machine's resources
  are extensions the user turns on, built on the same
  interfaces anyone can build one on. Each runs as a process of its own and
  tells the window what to show; only Adroit draws.
- **Moving is Vim.** On the desktop and in a browser, the window is navigated
  with Vim's grammar: window motions between panes, a tree browsed like a file
  explorer, actions on what is selected. Nothing requires the mouse. A phone
  is touch first.
- **Every session talks to you.** A session is one conversation that plans its
  work, does it and answers to you. One that manages others for you is told how
  they come along and may decide for you what you left to it, but nothing stands
  between you and any of them.
- **The session comes first.** Starting asks nothing, not even where. A session
  finds its place as the work shows it, and structure is never asked for up
  front.
- **Sessions outlive the window.** Every session and terminal runs apart from
  any window, and apart from the server that serves them, so closing every
  window, losing the network or updating Adroit leaves them running, and
  opening a window again finds them as they were. Any number of windows, on
  any number of devices, can show the same session; an answer given in one
  closes the question in all.
- **Trust is a key.** A device reaches a machine's work only with a key that
  machine's user paired by hand. There are no accounts, passwords or
  certificates of Adroit's own, and nothing is reachable from outside the
  local network; reaching further is Tailscale's job.
- **Borrow before building.** Conversations and the agents inside them come
  from the agents themselves through acp-adapter; the conversation is drawn by
  adroit-chat; the secure channel is Adroit Link; terminals and their
  persistence come from felis. Adroit adds the place, the hands-on feel, the
  reach across devices, and the means for sessions to open sessions beside
  them and reach one another.

## What it does not do

- It does not orchestrate. A session that manages others does so in its own
  conversation, as you asked it to; Adroit carries what they say, shows the
  plans they keep and where the work stands, and gives you the controls. It
  decides no order of work, hands out no tasks and gives no verdict.
- It is not an editor or an IDE. Files, logs and diffs are there to be read;
  real editing happens in your usual editor, or in the Neovim Adroit embeds.
- It does not reach across the internet. Devices meet on the local network or
  on a Tailscale network; Adroit runs no relay and no account service.
