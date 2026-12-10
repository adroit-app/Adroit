// An opening offers attention; each window owns its selection.

import type { Session } from "./sessions.ts";

export class PeerStarts {
  #initialized = false;
  readonly #seen = new Set<string>();

  /** Lists arrive newest first. Ineligible openings are consumed, never deferred. */
  observe(
    listed: readonly Pick<Session, "id" | "reveal_from">[],
    parent: string | undefined,
    permitted: boolean,
  ): string[] {
    const reveal: string[] = [];
    for (const session of listed) {
      if (!session.reveal_from || this.#seen.has(session.id)) continue;
      this.#seen.add(session.id);
      if (this.#initialized && permitted && parent === session.reveal_from) reveal.push(session.id);
    }
    this.#initialized = true;
    return reveal.reverse();
  }
}
