// Read positions survive a reload; each page uses its own server-side viewer.

import type { Session } from "./sessions.ts";

type Keep = Pick<Storage, "getItem" | "setItem">;
const KEY = "adroit-next.read-completions";

export class WindowReadings {
  readonly viewer = [...crypto.getRandomValues(new Uint8Array(16))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  readonly #read = new Map<string, number>();
  readonly #keep: Keep;

  constructor(keep: Keep) {
    this.#keep = keep;
    try {
      const saved = JSON.parse(keep.getItem(KEY) ?? "{}");
      for (const [id, through] of Object.entries(saved))
        if (typeof through === "number" && Number.isSafeInteger(through) && through >= 0)
          this.#read.set(id, through);
    } catch {
      // A malformed cache cannot say which results this window read.
    }
  }

  through(id: string): number {
    return this.#read.get(id) ?? 0;
  }

  mark(id: string, through: number): void {
    if (through <= this.through(id)) return;
    this.#read.set(id, through);
    this.#keep.setItem(KEY, JSON.stringify(Object.fromEntries(this.#read)));
  }

  retain(ids: readonly string[]): void {
    const present = new Set(ids);
    let changed = false;
    for (const id of this.#read.keys())
      if (!present.has(id)) {
        this.#read.delete(id);
        changed = true;
      }
    if (changed) this.#keep.setItem(KEY, JSON.stringify(Object.fromEntries(this.#read)));
  }

  apply(session: Session): Session {
    return session.unread && session.completed && session.completed <= this.through(session.id)
      ? { ...session, unread: false }
      : session;
  }
}
