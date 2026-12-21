// Unfinished text belongs to one conversation on one machine in this browser.
export interface DraftStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export class PromptDrafts {
  readonly #memory = new Map<string, string>();
  readonly #open = new Map<string, Set<DraftComposer>>();
  constructor(readonly storage?: DraftStorage) {}

  /** Every composer open on the conversation shows the text `from` holds. */
  share(machine: string, session: string, from: DraftComposer): void {
    for (const composer of this.#open.get(this.#key(machine, session)) ?? []) {
      if (composer !== from) composer.draft = from.draft;
    }
  }

  open(machine: string, session: string, composer: DraftComposer): void {
    const key = this.#key(machine, session);
    const open = this.#open.get(key) ?? new Set();
    open.add(composer);
    this.#open.set(key, open);
  }

  shut(machine: string, session: string, composer: DraftComposer): void {
    const key = this.#key(machine, session);
    const open = this.#open.get(key);
    open?.delete(composer);
    if (open?.size === 0) this.#open.delete(key);
  }

  #key(machine: string, session: string): string {
    return `adroit.prompt.${JSON.stringify([machine, session])}`;
  }

  get(machine: string, session: string): string | undefined {
    const key = this.#key(machine, session);
    if (this.#memory.has(key)) return this.#memory.get(key);
    try {
      const saved = this.storage?.getItem(key);
      if (saved == null) return undefined;
      const value: unknown = JSON.parse(saved);
      if (
        typeof value !== "object" ||
        value === null ||
        !("version" in value) ||
        value.version !== 1 ||
        !("text" in value) ||
        typeof value.text !== "string"
      )
        return undefined;
      this.#memory.set(key, value.text);
      return value.text;
    } catch {
      return undefined;
    }
  }

  /** Text left unsent in a conversation that moved goes with it, unless it was written there too. */
  move(from: string, to: string, session: string): void {
    const text = this.get(from, session);
    if (text && !this.get(to, session)) this.put(to, session, text);
    this.put(from, session, "");
  }

  /** False means only this window retained it; browser persistence failed. */
  put(machine: string, session: string, text: string): boolean {
    const key = this.#key(machine, session);
    this.#memory.set(key, text);
    try {
      if (!this.storage) return false;
      if (text === "") this.storage.removeItem(key);
      else this.storage.setItem(key, JSON.stringify({ version: 1, text }));
      return true;
    } catch {
      return false;
    }
  }
}

/** The composer's public text API; the host owns where that text is retained. */
export interface DraftComposer extends EventTarget {
  draft: string;
}

export function bindPromptDraft(
  composer: DraftComposer,
  drafts: PromptDrafts,
  machine: string,
  session: string,
  persistence?: (saved: boolean) => void,
): { retarget(session: string, carry?: boolean): void; close(): void } {
  let current = session;
  let closed = false;
  let saved: boolean | undefined;
  const changed = () => {
    const next = drafts.put(machine, current, composer.draft);
    if (next !== saved) {
      saved = next;
      persistence?.(next);
    }
    drafts.share(machine, current, composer);
  };
  composer.draft = drafts.get(machine, current) ?? "";
  composer.addEventListener("draft-change", changed);
  drafts.open(machine, current, composer);
  return {
    retarget(session, carry = false) {
      if (closed || session === current) return;
      const previous = composer.draft;
      composer.removeEventListener("draft-change", changed);
      drafts.shut(machine, current, composer);
      current = session;
      saved = undefined;
      const existing = drafts.get(machine, current);
      composer.draft = existing ?? (carry ? previous : "");
      composer.addEventListener("draft-change", changed);
      drafts.open(machine, current, composer);
      if (carry && existing === undefined && previous !== "") changed();
    },
    close() {
      if (closed) return;
      closed = true;
      composer.removeEventListener("draft-change", changed);
      drafts.shut(machine, current, composer);
    },
  };
}
