import type { ConversationReplay } from "@adroit/chat";

interface Limits {
  sessions: number;
  totalBytes: number;
  sessionBytes: number;
  database: string;
  deletions: number;
  updates: number;
}
const DEFAULT: Limits = {
  sessions: 20,
  updates: 512,
  deletions: 4096,
  totalBytes: 64 << 20,
  sessionBytes: 512 << 10,
  database: "adroit.conversations",
};
interface Meta {
  key: string;
  machine: string;
  bytes: number;
  saved: number;
}
const machineKey = (machine: string) => JSON.stringify([machine]);
const keyOf = (machine: string, session: string) => JSON.stringify([machine, session]);

/** A bounded, best-effort copy; the machine's log remains authoritative. */
export class ConversationCache {
  readonly #born = Date.now();
  readonly #factory: IDBFactory | null;
  readonly #limits: Limits;
  #db: Promise<IDBDatabase | null> | undefined;
  readonly #pending = new Map<
    string,
    { timer: ReturnType<typeof setTimeout>; read: (maxUpdates?: number) => ConversationReplay }
  >();
  readonly #started = new Set<string>();
  readonly #removed = new Set<string>();
  readonly #removedMachines = new Set<string>();

  constructor(
    factory: IDBFactory | null = globalThis.indexedDB ?? null,
    limits: Partial<Limits> = {},
  ) {
    this.#factory = factory;
    this.#limits = { ...DEFAULT, ...limits };
  }

  async get(machine: string, session: string): Promise<ConversationReplay | undefined> {
    const key = keyOf(machine, session);
    if (this.#removed.has(key) || this.#removedMachines.has(machine)) return;
    const db = await this.#database();
    if (!db) return;
    return new Promise((resolve) => {
      try {
        const request = db.transaction("history").objectStore("history").get(key);
        request.onsuccess = () =>
          resolve(
            validReplay(request.result)
              ? recentConversation(request.result, this.#limits.sessionBytes, this.#limits.updates)
              : undefined,
          );
        request.onerror = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  }

  remember(
    machine: string,
    session: string,
    read: (maxUpdates?: number) => ConversationReplay,
  ): void {
    const key = keyOf(machine, session);
    if (this.#removed.has(key) || this.#removedMachines.has(machine)) return;
    const pending = this.#pending.get(key);
    if (pending) {
      pending.read = read;
      return;
    }
    const delay = this.#started.has(key) ? 1000 : 0;
    this.#started.add(key);
    if (this.#started.size > this.#limits.sessions) {
      const oldest = this.#started.values().next().value;
      if (oldest !== undefined) this.#started.delete(oldest);
    }
    const next = {
      read,
      timer: setTimeout(() => {
        this.#pending.delete(key);
        if (this.#removed.has(key) || this.#removedMachines.has(machine)) return;
        try {
          void this.put(machine, session, next.read(this.#limits.updates));
        } catch {
          /* Caching cannot stop a turn. */
        }
      }, delay),
    };
    this.#pending.set(key, next);
  }

  async put(machine: string, session: string, replay: ConversationReplay): Promise<boolean> {
    const key = keyOf(machine, session);
    if (this.#removed.has(key) || this.#removedMachines.has(machine)) return false;
    const recent = recentConversation(
      replay,
      Math.min(this.#limits.sessionBytes, this.#limits.totalBytes),
      this.#limits.updates,
    );
    if (!recent) return false;
    replay = recent;
    let bytes: number;
    try {
      bytes = new TextEncoder().encode(JSON.stringify(replay)).byteLength;
    } catch {
      return false;
    }
    if (
      bytes > this.#limits.sessionBytes ||
      bytes > this.#limits.totalBytes ||
      !validReplay(replay)
    )
      return false;
    const db = await this.#database();
    if (!db || this.#removed.has(key) || this.#removedMachines.has(machine)) return false;
    return new Promise((resolve) => {
      let transaction: IDBTransaction | undefined;
      try {
        transaction = db.transaction(["history", "meta", "gone"], "readwrite");
        let blocked = false;
        transaction.oncomplete = () => resolve(!blocked);
        transaction.onabort = () => resolve(false);
        transaction.onerror = () => resolve(false);
        const history = transaction.objectStore("history");
        const meta = transaction.objectStore("meta");
        const gone = transaction.objectStore("gone");
        const retired = gone.get("retired");
        const sessionGone = gone.get(key);
        const machineGone = gone.get(machineKey(machine));
        machineGone.onsuccess = () => {
          if (this.#born <= (retired.result ?? 0) || sessionGone.result || machineGone.result) {
            blocked = true;
            return;
          }
          history.put(replay, key);
          meta.put({ key, machine, bytes, saved: Date.now() } satisfies Meta, key);
          const all = meta.getAll();
          all.onsuccess = () => {
            const records = (all.result as Meta[]).sort(
              (a, b) => a.saved - b.saved || Number(a.key === key) - Number(b.key === key),
            );
            let total = records.reduce((sum, record) => sum + record.bytes, 0);
            while (records.length > this.#limits.sessions || total > this.#limits.totalBytes) {
              const oldest = records.shift();
              if (!oldest) break;
              history.delete(oldest.key);
              meta.delete(oldest.key);
              total -= oldest.bytes;
            }
          };
        };
      } catch {
        transaction?.abort();
        resolve(false);
      }
    });
  }

  /** A conversation that moved keeps its copy, unless one is kept where it went. */
  async move(from: string, to: string, session: string): Promise<void> {
    await this.#allow(keyOf(to, session));
    const replay = await this.get(from, session);
    if (replay && (await this.get(to, session)) === undefined) await this.put(to, session, replay);
    await this.remove(from, session);
  }

  /** Lets `key` be kept again, as a conversation moved back to where it was is. */
  async #allow(key: string): Promise<void> {
    this.#removed.delete(key);
    const db = await this.#database();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction("gone", "readwrite");
        tx.oncomplete = tx.onabort = tx.onerror = () => resolve();
        tx.objectStore("gone").delete(key);
      } catch {
        resolve();
      }
    });
  }

  async remove(machine: string, session: string): Promise<void> {
    const key = keyOf(machine, session);
    this.#removed.add(key);
    const pending = this.#pending.get(key);
    if (pending) clearTimeout(pending.timer);
    this.#pending.delete(key);
    const db = await this.#database();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(["history", "meta", "gone"], "readwrite");
        tx.oncomplete = tx.onabort = tx.onerror = () => resolve();
        tx.objectStore("gone").put(true, key);
        this.#boundFences(tx);
        tx.objectStore("history").delete(key);
        tx.objectStore("meta").delete(key);
      } catch {
        resolve();
      }
    });
  }

  async removeMachine(machine: string): Promise<void> {
    this.#removedMachines.add(machine);
    for (const [key, pending] of this.#pending) {
      const [server] = JSON.parse(key) as [string, string];
      if (server !== machine) continue;
      clearTimeout(pending.timer);
      this.#pending.delete(key);
    }
    const db = await this.#database();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction(["history", "meta", "gone"], "readwrite");
        tx.oncomplete = tx.onabort = tx.onerror = () => resolve();
        tx.objectStore("gone").put(true, machineKey(machine));
        this.#boundFences(tx);
        const meta = tx.objectStore("meta");
        const all = meta.getAll();
        all.onsuccess = () => {
          for (const record of all.result as Meta[]) {
            if (record.machine !== machine) continue;
            meta.delete(record.key);
            tx.objectStore("history").delete(record.key);
          }
        };
      } catch {
        resolve();
      }
    });
  }

  async allowMachine(machine: string): Promise<void> {
    this.#removedMachines.delete(machine);
    const db = await this.#database();
    if (!db) return;
    await new Promise<void>((resolve) => {
      try {
        const tx = db.transaction("gone", "readwrite");
        tx.oncomplete = tx.onabort = tx.onerror = () => resolve();
        tx.objectStore("gone").delete(machineKey(machine));
      } catch {
        resolve();
      }
    });
  }

  #boundFences(tx: IDBTransaction): void {
    const gone = tx.objectStore("gone");
    const count = gone.count();
    count.onsuccess = () => {
      if (count.result <= this.#limits.deletions) return;
      // Retire existing writers before discarding their individual deletion fences.
      // A new page can cache again; already-open pages remain read-only caches.
      gone.clear();
      gone.put(Date.now() + 1, "retired");
    };
  }

  #database(): Promise<IDBDatabase | null> {
    this.#db ??= new Promise((resolve) => {
      if (!this.#factory) {
        resolve(null);
        return;
      }
      let rejected = false;
      try {
        const request = this.#factory.open(this.#limits.database, 2);
        request.onupgradeneeded = () => {
          for (const name of ["history", "meta", "gone"]) {
            if (!request.result.objectStoreNames.contains(name))
              request.result.createObjectStore(name);
          }
        };
        request.onerror = request.onblocked = () => {
          rejected = true;
          resolve(null);
        };
        request.onsuccess = () => {
          const db = request.result;
          if (rejected) {
            db.close();
            return;
          }
          db.onversionchange = () => {
            db.close();
            this.#db = undefined;
          };
          resolve(db);
        };
      } catch {
        resolve(null);
      }
    });
    return this.#db;
  }
}

function validReplay(value: unknown): value is ConversationReplay {
  if (!value || typeof value !== "object") return false;
  const replay = value as Partial<ConversationReplay>;
  return (
    typeof replay.sessionId === "string" &&
    replay.sessionId.length > 0 &&
    Number.isSafeInteger(replay.through) &&
    (replay.through ?? -1) >= 0 &&
    typeof replay.stopped === "boolean" &&
    Array.isArray(replay.updates) &&
    (replay.seqs === undefined ||
      (Array.isArray(replay.seqs) &&
        replay.seqs.length === replay.updates.length &&
        replay.seqs.every((seq) => Number.isSafeInteger(seq) && seq > 0))) &&
    replay.updates.every(
      (update) =>
        update &&
        typeof update.sessionId === "string" &&
        update.update &&
        typeof update.update === "object",
    )
  );
}

/**
 * A bounded tail of the conversation, unbroken: a conversation goes on from
 * it, so an update too large to keep ends it rather than leaving a gap.
 */
export function recentConversation(
  replay: ConversationReplay,
  maxBytes: number,
  maxUpdates: number,
): ConversationReplay | undefined {
  if (!validReplay(replay)) return;
  const { seqs, ...rest } = replay;
  const recent: ConversationReplay = { ...rest, updates: [], ...(seqs ? { seqs: [] } : {}) };
  const updates: ConversationReplay["updates"][number][] = [];
  const kept: number[] = [];
  const size = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).byteLength;
  try {
    let bytes = size(recent);
    if (bytes > maxBytes) return;
    const first = Math.max(0, replay.updates.length - maxUpdates);
    for (let at = replay.updates.length - 1; at >= first; at--) {
      const update = replay.updates[at];
      if (!update) continue;
      const seq = seqs?.[at];
      const added =
        size(update) + (seq === undefined ? 0 : size(seq)) + (updates.length > 0 ? 2 : 0);
      if (bytes + added > maxBytes) break;
      updates.push(update);
      if (seq !== undefined) kept.push(seq);
      bytes += added;
    }
    if (replay.updates.length > 0 && updates.length === 0) return;
    return {
      ...recent,
      updates: updates.reverse(),
      ...(seqs ? { seqs: kept.reverse() } : {}),
    };
  } catch {
    return;
  }
}
