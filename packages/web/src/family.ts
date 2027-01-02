// The sessions one manages and the one that manages it, among those a machine lists.

import { isClosed, type Session, withoutContinued } from "./sessions.ts";
import { type SessionState, sessionState } from "./tree-rows.ts";

export interface Family {
  parent: { code: string; session: Session | undefined } | null;
  /** Those it manages that are not closed. */
  children: Session[];
}

export function familyOf(session: Session, sessions: readonly Session[]): Family {
  const each = withoutContinued(sessions);
  const { parent, code } = session;
  return {
    parent:
      parent === undefined
        ? null
        : { code: parent.code, session: each.find((one) => one.code === parent.code) },
    children:
      code === undefined ? [] : each.filter((one) => one.parent?.code === code && !isClosed(one)),
  };
}

const WORKING: ReadonlySet<SessionState> = new Set(["run", "start", "background"]);

/** `sessions`, those marked that are at rest while a session under them works. */
export function markDelegating(sessions: readonly Session[]): Session[] {
  const each = withoutContinued(sessions);
  const byCode = new Map(each.flatMap((one) => (one.code === undefined ? [] : [[one.code, one]])));
  const marked = new Set<string>();
  for (const working of each.filter((one) => WORKING.has(sessionState(one)))) {
    let parent = working.parent && byCode.get(working.parent.code);
    while (parent?.code !== undefined && !marked.has(parent.code)) {
      // One that waits or failed holds its work up, which its own parent is not to take for going on.
      if (sessionState({ ...parent, delegating: true }) !== "delegating") break;
      marked.add(parent.code);
      parent = parent.parent && byCode.get(parent.parent.code);
    }
  }
  return sessions.map((one) =>
    one.code !== undefined && marked.has(one.code) ? { ...one, delegating: true } : one,
  );
}

/** Those of `sessions` that may manage `session`, which none it manages itself can, those of its workspace first. */
export function possibleParents(session: Session, sessions: readonly Session[]): Session[] {
  const parents = new Map(
    sessions.flatMap((one) => (one.code && one.parent ? [[one.code, one.parent.code]] : [])),
  );
  const answersToIt = (code: string): boolean => {
    const passed = new Set<string>();
    for (let at: string | undefined = code; at !== undefined && !passed.has(at); ) {
      if (at === session.code) return true;
      passed.add(at);
      at = parents.get(at);
    }
    return false;
  };
  const near = (one: Session) => (one.workspace === session.workspace ? 0 : 1);
  return withoutContinued(sessions)
    .filter((one) => one.code !== undefined && !isClosed(one) && !answersToIt(one.code))
    .sort((a, b) => near(a) - near(b) || b.started - a.started);
}
