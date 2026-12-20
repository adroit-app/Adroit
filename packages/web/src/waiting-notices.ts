// The sessions the user is told of as they come to need them: one that waits
// on the user, and one whose turn finished unread.

import type { Session } from "./sessions.ts";
import { baseName, type Need, need } from "./tree-rows.ts";

export interface WaitingNotice {
  session: string;
  title: string;
  body: string;
}

const TOLD: Partial<Record<Need, string>> = {
  wait: "Waiting for you",
  done: "Finished",
};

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
      const body = needs && TOLD[needs];
      if (!body || before.get(one.id) === needs) return [];
      return [{ session: one.id, title: one.title || one.code || baseName(one.cwd), body }];
    });
  }
}
