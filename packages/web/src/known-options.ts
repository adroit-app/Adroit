// The startup settings each agent last offered, kept in this browser: reading
// them starts the agent, which takes seconds.
import type { SessionConfigOption } from "@adroit-app/chat-core";
import { startupOptions } from "@next-adroit/chat";
import type { DraftStorage } from "./prompt-drafts.ts";

interface Known {
  folder: string;
  /** The agent's ACP snapshot, as it gave it. */
  options: unknown;
}

const FOLDERS = 16;

export class KnownOptions {
  /** What the browser could not store, which outranks the older options it still holds. */
  readonly #unstored = new Map<string, Known[]>();
  readonly #storage: Pick<DraftStorage, "getItem" | "setItem">;

  constructor(storage: Pick<DraftStorage, "getItem" | "setItem">) {
    this.#storage = storage;
  }

  /** What `agent` last offered in `folder`, or else in the folder it was last asked in. */
  get(machine: string, agent: string, folder: string): SessionConfigOption[] {
    const known = this.#read(keyOf(machine, agent));
    const found = known.find((one) => one.folder === folder) ?? known[0];
    return startupOptions(found?.options);
  }

  put(machine: string, agent: string, folder: string, options: unknown): void {
    const key = keyOf(machine, agent);
    const others = this.#read(key).filter((one) => one.folder !== folder);
    const known = [{ folder, options }, ...others].slice(0, FOLDERS);
    try {
      this.#storage.setItem(key, JSON.stringify(known));
      this.#unstored.delete(key);
    } catch (error) {
      this.#unstored.set(key, known);
      console.debug("The agent's options are kept for this window only", error);
    }
  }

  #read(key: string): Known[] {
    const unstored = this.#unstored.get(key);
    if (unstored) return unstored;
    try {
      const stored: unknown = JSON.parse(this.#storage.getItem(key) ?? "null");
      if (Array.isArray(stored)) return stored.filter(isKnown);
    } catch (error) {
      console.debug("The options kept for the agent could not be read", error);
    }
    return [];
  }
}

function keyOf(machine: string, agent: string): string {
  return `adroit.options.${JSON.stringify([machine, agent])}`;
}

function isKnown(one: unknown): one is Known {
  return (
    typeof one === "object" &&
    one !== null &&
    "folder" in one &&
    typeof one.folder === "string" &&
    "options" in one
  );
}
