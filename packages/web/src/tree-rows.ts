// The rows of the sidebar's tree: the machine, each workspace on it, the
// sessions in the workspace's own folder under a heading, then its worktrees
// with the sessions in each. A session holds the terminals opened from it.

import {
  agentLabel,
  type Session,
  sessionTree,
  withoutContinued,
  type WorkedFolder,
  worktreeName,
} from "./sessions.ts";
import type { Crumb } from "./shell.ts";
import { type Terminal, terminalName } from "./terminals.ts";

/** How a session stands, as Adroit marks it: waiting on the user, working, idle with work left in the background, stopped, or moved on to be continued elsewhere. */
export type SessionState =
  | "wait"
  | "run"
  | "background"
  | "idle"
  | "sleep"
  | "moved"
  | "start"
  | "done"
  | "suspended"
  | "fail"
  | "stopped";

export type TreeRow =
  | { kind: "environment"; depth: 0; key: string; name: string; open: boolean; waiting: number }
  | {
      kind: "workspace";
      depth: number;
      key: string;
      name: string;
      path: string;
      open: boolean;
      scratch?: boolean;
      /** Where its buttons start a terminal. */
      startTerminal?: string;
      /** Nothing is in it any more: it is kept as sessions worked there, until the user takes it out. */
      left?: boolean;
    }
  | {
      kind: "group";
      depth: number;
      key: string;
      name: string;
      count: number;
      open: boolean;
      startTerminal?: string | null;
      /** The code of the conversation terminals started there are opened from. */
      session?: string;
    }
  | {
      kind: "terminal";
      depth: number;
      id: string;
      name: string;
      cwd: string | null;
      running: boolean;
      /** The code of the conversation it was opened from. */
      session?: string;
    }
  | {
      kind: "worktree";
      depth: number;
      key: string;
      name: string;
      path: string;
      open: boolean;
      vacant: boolean;
      scratch?: boolean;
    }
  | {
      kind: "session";
      depth: number;
      id: string;
      code?: string;
      name: string;
      agent: string;
      state: SessionState;
      /** Whether its agent has ended for good, neither running nor sleeping to be woken. */
      ended: boolean;
      started: number;
      /** Where a new session beside this one starts; a scratch one's starts in scratch. */
      startIn?: string;
    };

/** What the tree is drawn for. */
export interface TreeOptions {
  /** The machine's name, its heading's. */
  machine: string;
  /** Words that keep only the sessions they find. */
  filter: string;
  /** The keys of the rows the user turned from how they start, open or folded. */
  turned?: ReadonlySet<string>;
  terminals?: readonly Terminal[];
  /** The folders sessions worked in, whose workspaces stay once nothing is in them. */
  folders?: readonly WorkedFolder[];
}

export function sessionState(session: Session): SessionState {
  if (session.running && session.waiting) return "wait";
  switch (session.state) {
    case "starting":
      return "start";
    case "working":
      return "run";
    case "waiting":
      return "wait";
    case "idle":
      if (session.unread) return "done";
      return session.background ? "background" : "idle";
    case "sleeping":
      return session.unread ? "done" : "sleep";
    case "stopped":
      return session.unread ? "done" : "stopped";
    case "suspended":
      return "suspended";
    case "failed":
      return "fail";
    case "released":
      return "moved";
  }
  if (!session.running) return session.released ? "moved" : "idle";
  return session.waiting ? "wait" : "run";
}

/** The last part of `path`, by which a place is named. */
export function baseName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

/** What a session is called: its agent, and the folder below its worktree it works in. */
export function sessionName(session: Session): string {
  if (session.title) return session.title;
  const within = withinWorktree(session);
  const agent = agentLabel(session.agent);
  return within === "" ? agent : `${agent} · ${within}`;
}

/** A session's window's name: the name it was given, else the conversation's title as the Chat reads it. */
export function windowName(session: Session, chatTitle?: string): string {
  if (session.title) return session.title;
  const title = chatTitle?.trim();
  // The Chat says "New session" while it has nothing to name the session by.
  return title && title !== "New session" ? title : sessionName(session);
}

function withinWorktree(session: Session): string {
  return session.cwd.startsWith(`${session.worktree}/`)
    ? session.cwd.slice(session.worktree.length + 1)
    : "";
}

function finds(session: Session, words: string): boolean {
  if (words === "") return true;
  return [
    session.scratch ? "Scratch" : "",
    session.title ?? "",
    session.code ?? "",
    session.workspace,
    session.worktree,
    session.cwd,
    session.agent,
    agentLabel(session.agent),
  ].some((text) => text.toLowerCase().includes(words));
}

function findsTerminal(terminal: Terminal, words: string): boolean {
  return (
    words === "" ||
    [
      terminal.scratch ? "Scratch" : "",
      terminal.name,
      terminal.title,
      terminal.program,
      terminal.cwd,
      terminal.workspace,
      terminal.worktree,
    ].some((text) => text?.toLowerCase().includes(words))
  );
}

/** The tree's rows for `sessions`: what is folded hides what it holds. */
export function treeRows(sessions: readonly Session[], options: TreeOptions): TreeRow[] {
  const words = options.filter.trim().toLowerCase();
  const turned = options.turned ?? new Set<string>();
  // While filtering, everything found is shown.
  const open = (key: string, first: boolean) => words !== "" || first !== turned.has(key);
  const placed = withoutContinued(sessions)
    .filter((session) => !(session.scratch?.temporary && !session.running))
    .map((session) =>
      session.scratch
        ? { ...session, workspace: session.scratch.root, worktree: session.scratch.directory }
        : session,
    );
  const codes = new Set(placed.map((session) => session.code));
  const found = new Set(placed.filter((session) => finds(session, words)));
  const foundCodes = new Set([...found].map((session) => session.code));
  const held = new Map<string, Terminal[]>();
  const loose: Terminal[] = [];
  for (const terminal of options.terminals ?? []) {
    if (terminal.scratch?.temporary && !terminal.running) continue;
    const owner =
      terminal.session !== undefined && codes.has(terminal.session) ? terminal.session : undefined;
    if (!findsTerminal(terminal, words) && !(owner !== undefined && foundCodes.has(owner)))
      continue;
    if (owner === undefined)
      loose.push(
        terminal.scratch
          ? { ...terminal, workspace: terminal.scratch.root, worktree: terminal.scratch.directory }
          : terminal,
      );
    else held.set(owner, [...(held.get(owner) ?? []), terminal]);
  }
  const kept = placed.filter(
    (session) => found.has(session) || (session.code !== undefined && held.has(session.code)),
  );
  const rows: TreeRow[] = [];
  const environment = open("environment", true);
  rows.push({
    kind: "environment",
    depth: 0,
    key: "environment",
    name: options.machine,
    open: environment,
    waiting: kept.filter((session) => sessionState(session) === "wait").length,
  });
  if (!environment) return rows;
  const terminalGroup = (
    depth: number,
    key: string,
    listed: readonly Terminal[],
    cwd: string | null,
    session?: string,
  ) => {
    if (listed.length === 0) return;
    const opened = open(key, true);
    const from = session === undefined ? {} : { session };
    rows.push({
      kind: "group",
      depth,
      key,
      name: "Terminals",
      count: listed.length,
      open: opened,
      startTerminal: cwd,
      ...from,
    });
    if (opened)
      rows.push(
        ...listed.map(
          (terminal): TreeRow => ({
            kind: "terminal",
            depth: depth + 1,
            id: terminal.id,
            name: terminalName(terminal),
            cwd: terminal.cwd,
            running: terminal.running,
            ...from,
          }),
        ),
      );
  };
  // A conversation continued in a new session keeps its code, and its terminals go on under the latest.
  const latest = new Map<string, Session>();
  for (const session of kept) {
    if (session.code === undefined) continue;
    const known = latest.get(session.code);
    if (!known || session.started > known.started) latest.set(session.code, session);
  }
  const sessionRows = (depth: number, listed: readonly Session[]) => {
    for (const session of listed) {
      rows.push({
        kind: "session",
        depth,
        id: session.id,
        code: session.code,
        name: session.title || withinWorktree(session) || "Session",
        agent: agentLabel(session.agent),
        state: sessionState(session),
        ended: !session.running && session.state !== "sleeping",
        started: session.started,
        ...(session.scratch ? {} : { startIn: session.worktree }),
      });
      if (session.code === undefined || latest.get(session.code)?.id !== session.id) continue;
      terminalGroup(
        depth + 1,
        `session-terminals:${session.code}`,
        held.get(session.code) ?? [],
        session.cwd,
        session.code,
      );
    }
  };
  const grouped: (ReturnType<typeof sessionTree>[number] & { scratch?: boolean })[] = [
    ...sessionTree(kept.filter((one) => !one.scratch)),
    ...sessionTree(kept.filter((one) => one.scratch)).map((one) => ({ ...one, scratch: true })),
  ];
  const unknown = loose.filter((terminal) => !terminal.workspace || !terminal.worktree);
  terminalGroup(1, "terminals:environment", unknown, null);
  for (const terminal of loose) {
    if (!terminal.workspace || !terminal.worktree) continue;
    let workspace = grouped.find(
      (group) =>
        group.workspace === terminal.workspace &&
        Boolean(group.scratch) === Boolean(terminal.scratch),
    );
    if (!workspace) {
      workspace = {
        workspace: terminal.workspace,
        worktrees: [],
        scratch: Boolean(terminal.scratch),
      };
      grouped.push(workspace);
    }
    if (!workspace.worktrees.some((group) => group.worktree === terminal.worktree))
      workspace.worktrees.push({ worktree: terminal.worktree, sessions: [] });
  }
  const occupied = new Set([
    ...sessions.filter((one) => !one.scratch).map((one) => one.workspace),
    // One opened from a conversation is listed under it, wherever it works.
    ...(options.terminals ?? [])
      .filter((one) => !one.scratch && !(one.session !== undefined && codes.has(one.session)))
      .map((one) => one.workspace),
  ]);
  const left = new Set(
    (options.folders ?? [])
      .filter(
        (one) =>
          !one.hidden &&
          !occupied.has(one.workspace) &&
          one.workspace.toLowerCase().includes(words),
      )
      .map((one) => one.workspace),
  );
  for (const workspace of left) grouped.push({ workspace, worktrees: [] });
  grouped.sort((a, b) => Number(Boolean(a.scratch)) - Number(Boolean(b.scratch)));
  for (const { workspace, worktrees, scratch: marked } of grouped) {
    const scratch = Boolean(marked);
    const scope = scratch ? "scratch:" : "";
    const here = (worktree: string) =>
      loose.filter(
        (one) =>
          one.workspace === workspace &&
          one.worktree === worktree &&
          Boolean(one.scratch) === scratch,
      );
    const key = `workspace:${scope}${workspace}`;
    const opened = open(key, true);
    rows.push({
      kind: "workspace",
      depth: 1,
      key,
      name: scratch ? "Scratch" : baseName(workspace),
      ...(scratch ? { scratch: true } : {}),
      ...(!scratch && left.has(workspace) ? { left: true } : {}),
      path: workspace,
      open: opened,
      startTerminal: scratch ? "" : workspace,
    });
    if (!opened) continue;
    const own = worktrees.find(({ worktree }) => worktree === workspace)?.sessions ?? [];
    if (own.length > 0) {
      const sessionsKey = `sessions:${scope}${workspace}`;
      const sessionsOpen = open(sessionsKey, true);
      rows.push({
        kind: "group",
        depth: 2,
        key: sessionsKey,
        name: "Sessions",
        count: own.length,
        open: sessionsOpen,
      });
      if (sessionsOpen) sessionRows(3, own);
    }
    terminalGroup(2, `terminals:${scope}${workspace}`, here(workspace), scratch ? "" : workspace);
    const others = worktrees.filter(({ worktree }) => worktree !== workspace);
    if (others.length === 0) continue;
    const othersKey = `worktrees:${scope}${workspace}`;
    const othersOpen = open(othersKey, true);
    rows.push({
      kind: "group",
      depth: 2,
      key: othersKey,
      name: scratch ? "Folders" : "Worktrees",
      count: others.length,
      open: othersOpen,
    });
    if (!othersOpen) continue;
    for (const { worktree, sessions } of others) {
      const treeKey = `worktree:${scope}${worktree}`;
      const treeOpen = open(treeKey, true);
      const terminals = here(worktree);
      rows.push({
        kind: "worktree",
        depth: 3,
        key: treeKey,
        name: scratch ? baseName(worktree) : worktreeName(workspace, worktree),
        ...(scratch ? { scratch: true } : {}),
        path: worktree,
        open: treeOpen,
        vacant:
          !sessions.some((session) => session.running) &&
          !terminals.some((terminal) => terminal.running),
      });
      if (!treeOpen) continue;
      sessionRows(4, sessions);
      terminalGroup(4, `worktree-terminals:${scope}${worktree}`, terminals, worktree);
    }
  }
  return rows;
}

/** How many sessions wait on the user, and how many are working. */
export function standing(sessions: readonly Session[]): { waiting: number; working: number } {
  let waiting = 0;
  let working = 0;
  for (const session of sessions) {
    const state = sessionState(session);
    if (state === "wait") waiting++;
    else if (state === "run") working++;
  }
  return { waiting, working };
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** When something at `at` happened, as a row says it: the time today, else the day. */
export function when(at: number, now: number): string {
  const then = new Date(at);
  const today = new Date(now);
  if (then.toDateString() === today.toDateString()) {
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${pad(then.getHours())}:${pad(then.getMinutes())}`;
  }
  return `${MONTHS[then.getMonth()]} ${then.getDate()}`;
}

/** Where `session` is, as the header says it: the machine, its workspace, its worktree, the session. */
export function sessionCrumbs(machine: string, session: Session): Crumb[] {
  const scratch = session.scratch;
  if (scratch)
    return [
      { icon: "device-desktop", text: machine },
      { icon: "folder", text: "Scratch", title: scratch.root },
      ...(scratch.directory === scratch.root
        ? []
        : [
            {
              icon: "folder" as const,
              text: baseName(scratch.directory),
              title: scratch.directory,
            },
          ]),
      { icon: "file-text", text: sessionName(session) },
    ];
  const named = worktreeName(session.workspace, session.worktree);
  return [
    { icon: "device-desktop", text: machine },
    { icon: "folder", text: baseName(session.workspace), title: session.workspace },
    ...(named === ""
      ? []
      : [{ icon: "git-branch" as const, text: named, title: session.worktree, mono: true }]),
    { icon: "file-text", text: sessionName(session) },
  ];
}

/** What the tree calls the machine at `host`: this computer, or the host's first name. */
export function machineName(host: string): string {
  if (["", "localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) return "This computer";
  return host.split(".")[0] ?? host;
}
