// The sessions the user is told of as they come to need them: one that waits
// on the user, and one whose turn finished unread.

import type { Session } from "./sessions.ts";
import { baseName, type SessionState, sessionState } from "./tree-rows.ts";

export interface WaitingNotice {
  session: string;
  title: string;
  body: string;
}

const TOLD: Partial<Record<SessionState, string>> = {
  wait: "Waiting for you",
  done: "Finished",
};

export class WaitingNotices {
  #states: Map<string, SessionState> | undefined;

  /** What to tell of `sessions`, as they stand now against how they stood. */
  seen(sessions: readonly Session[]): WaitingNotice[] {
    const before = this.#states;
    const now = new Map(sessions.map((one) => [one.id, sessionState(one)]));
    this.#states = now;
    if (!before) return [];
    return sessions.flatMap((one) => {
      const state = sessionState(one);
      const body = TOLD[state];
      if (!body || before.get(one.id) === state) return [];
      return [{ session: one.id, title: one.title || one.code || baseName(one.cwd), body }];
    });
  }
}
