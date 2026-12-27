// The sessions the user is told of as they come to need them: one that waits
// on the user, and one whose turn completed or failed unread.

import { STATES } from "./session-status.ts";
import { isTended, type Session } from "./sessions.ts";
import { baseName, type Need, need } from "./tree-rows.ts";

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
  const finished = session.state === "sleeping" && session.ending === "finished" && session.unread;
  return finished ? "done" : need(session);
}

export class WaitingNotices {
  #needs: Map<string, Need | undefined> | undefined;

  /** What to tell of `sessions`, as they stand now against how they stood. */
  seen(sessions: readonly Session[]): WaitingNotice[] {
    const before = this.#needs;
    const now = new Map(sessions.map((one) => [one.id, needOf(one)]));
    this.#needs = now;
    if (!before) return [];
    return sessions.flatMap((one) => {
      const needs = needOf(one);
      if (!needs || before.get(one.id) === needs) return [];
      const title = one.title || one.code || baseName(one.cwd);
      return [{ session: one.id, title, need: needs, body: STATES[needs] }];
    });
  }
}
