// The rows of the sidebar's tree: each workspace, the named worktrees in it,
// and the sessions in each, as Adroit's tree lays them out.

import { agentLabel, type Session, sessionTree, worktreeName } from "./sessions.ts";
import type { Crumb } from "./shell.ts";

/** How a session stands, as Adroit marks it: waiting on the user, working, stopped, or moved on to be continued elsewhere. */
export type SessionState = "wait" | "run" | "idle" | "moved";

export type TreeRow =
  | { kind: "workspace"; depth: 0; name: string; path: string }
  | { kind: "worktree"; depth: 1; name: string; path: string }
  | {
      kind: "session";
      depth: 1 | 2;
      id: string;
      name: string;
      agent: string;
      state: SessionState;
      started: number;
    };

export function sessionState(session: Session): SessionState {
  if (!session.running) return session.released ? "moved" : "idle";
  return session.waiting ? "wait" : "run";
}

/** The last part of `path`, by which a place is named. */
export function baseName(path: string): string {
  return path.split("/").filter(Boolean).pop() ?? path;
}

/** What a session is called: its agent, and the folder below its worktree it works in. */
export function sessionName(session: Session): string {
  const within = session.cwd.startsWith(`${session.worktree}/`)
    ? session.cwd.slice(session.worktree.length + 1)
    : "";
  const agent = agentLabel(session.agent);
  return within === "" ? agent : `${agent} · ${within}`;
}

function finds(session: Session, words: string): boolean {
  if (words === "") return true;
  return [
    session.workspace,
    session.worktree,
    session.cwd,
    session.agent,
    agentLabel(session.agent),
  ].some((text) => text.toLowerCase().includes(words));
}

/** The tree's rows for `sessions`, keeping only those `filter` finds, with the places they are in. */
export function treeRows(sessions: readonly Session[], filter: string): TreeRow[] {
  const words = filter.trim().toLowerCase();
  const rows: TreeRow[] = [];
  for (const group of sessionTree(sessions.filter((session) => finds(session, words)))) {
    rows.push({
      kind: "workspace",
      depth: 0,
      name: baseName(group.workspace),
      path: group.workspace,
    });
    for (const tree of group.worktrees) {
      const named = worktreeName(group.workspace, tree.worktree);
      if (named !== "") rows.push({ kind: "worktree", depth: 1, name: named, path: tree.worktree });
      for (const session of tree.sessions)
        rows.push({
          kind: "session",
          depth: named === "" ? 1 : 2,
          id: session.id,
          name: sessionName(session),
          agent: session.agent,
          state: sessionState(session),
          started: session.started,
        });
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
