// The sessions the user is told of as they come to need them: one that waits
// on the user, and one whose turn completed or failed unread.

import { STATES } from "./session-status.ts";
import type { Session } from "./sessions.ts";
import { baseName, type Need, need } from "./tree-rows.ts";

export interface WaitingNotice {
  session: string;
  title: string;
  /** What the session needs the user for. */
  need: Need;
  body: string;
}

export class WaitingNotices {
  #needs: Map<string, Need | undefined> | undefined;

  /** What to tell of `sessions`, as they stand now against how they stood. */
  seen(sessions: readonly Session[]): WaitingNotice[] {
    const before = this.#needs;
    const now = new Map(sessions.map((one) => [one.id, need(one)]));
    this.#needs = now;
    if (!before) return [];
    return sessions.flatMap((one) => {
      const needs = need(one);
      if (!needs || before.get(one.id) === needs) return [];
      const title = one.title || one.code || baseName(one.cwd);
      return [{ session: one.id, title, need: needs, body: STATES[needs] }];
    });
  }
}
