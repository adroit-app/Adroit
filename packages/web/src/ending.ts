// Ending a terminal or an editor with one key: at once when nothing runs in
// it, and on a second press when something does.

import type { Area } from "./keys.ts";

/** What is asked before ending what would lose something. */
export interface Losing {
  title: string;
  lost: string;
  go: string;
}

/** A terminal or an editor the key ends. */
export interface Ending {
  key: string;
  /** Where the key was pressed. */
  area: Area;
  /** Ends it unless something in it would be lost; resolves with what to ask if so. */
  end(): Promise<Losing | undefined>;
  /** Ends it whatever runs in it. */
  force(): Promise<void>;
}

export class Endings {
  #under = new Map<string, { again: boolean }>();
  #ask: (losing: Losing, yes: () => void, area: Area) => void;
  #failed: (error: unknown) => void;

  /** Asks with `ask` before ending what would lose something; its `yes` is the second press. */
  constructor(
    ask: (losing: Losing, yes: () => void, area: Area) => void,
    failed: (error: unknown) => void,
  ) {
    this.#ask = ask;
    this.#failed = failed;
  }

  async press(ending: Ending): Promise<void> {
    const under = this.#under.get(ending.key);
    if (under) {
      under.again = true;
      return;
    }
    const pressed = { again: false };
    this.#under.set(ending.key, pressed);
    try {
      const losing = await ending.end();
      if (losing === undefined) return;
      if (pressed.again) await ending.force();
      else this.#ask(losing, () => void ending.force().catch(this.#failed), ending.area);
    } catch (error) {
      this.#failed(error);
    } finally {
      this.#under.delete(ending.key);
    }
  }
}
