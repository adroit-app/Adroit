// The sessions one manages and the one that manages it, among those a machine lists.

import { isClosed, type Session, withoutContinued } from "./sessions.ts";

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
