// The sessions the user is told of as they come to need them: one that waits
// on the user, and one whose turn completed or failed unread.

import { STATES } from "./session-status.ts";
import { isTended, type Session } from "./sessions.ts";
import { baseName, type Need, need, sessionState } from "./tree-rows.ts";

export interface WaitingNotice {
  session: string;
  title: string;
  /** What the session needs the user for. */
  need: Need;
  body: string;
}

/** One that finished and went straight to sleep needs a look as well, though it is not kept in sight. */
function needOf(session: Session): Need | undefined {
  // Its parent is told of it, and tells the user what they should know.
  if (isTended(session)) return undefined;
  const finished =
    sessionState(session) === "sleep" && session.ending === "finished" && session.unread;
  return finished ? "done" : need(session);
}

export class WaitingNotices {
  #needs: Map<string, Need | undefined> | undefined;
  /** The last turn of each session whose children were seen working after it ended. */
  #delegated = new Map<string, number | undefined>();

  /** What to tell of `sessions`, as they stand now against how they stood. */
  seen(sessions: readonly Session[]): WaitingNotice[] {
    const before = this.#needs;
    this.#delegated = new Map(
      sessions
        .filter((one) => sessionState(one) === "delegating" || this.#handedOn(one))
        .map((one) => [one.id, one.completed]),
    );
    const now = new Map(sessions.map((one) => [one.id, this.#needOf(one)]));
    this.#needs = now;
    if (!before) return [];
    return sessions.flatMap((one) => {
      const needs = now.get(one.id);
      if (!needs || before.get(one.id) === needs) return [];
      const title = one.title || one.code || baseName(one.cwd);
      return [{ session: one.id, title, need: needs, body: STATES[needs] }];
    });
  }

  #handedOn({ id, completed }: Session): boolean {
    return this.#delegated.has(id) && this.#delegated.get(id) === completed;
  }

  /**
   * That the last child ended is no news of the turn before: a window often
   * sees it before the parent is told and goes on.
   */
  #needOf(session: Session): Need | undefined {
    const needs = needOf(session);
    return needs === "done" && this.#handedOn(session) ? undefined : needs;
  }
}
