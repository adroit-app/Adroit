// Carrying what an editor here saved in a copy of another machine's file back
// to that file, never over a change made there meanwhile without asking.

import type { Copy } from "./editors.ts";
import type { Over, TextReply } from "./machine-text.ts";

/** What the user answers where the file changed on its machine too. */
export type Settled = "overwrite" | "discard" | "later";

export interface Carrying {
  /** The copy's text as it was last saved, its version, and the one last carried. */
  read(terminal: string): Promise<{ text: string; version: string; carried: string }>;
  /** Writes `text` to the file the copy is of, on its machine. */
  write(copy: Copy, text: string, over: Over): Promise<TextReply>;
  carried(terminal: string, version: string): Promise<void>;
  discard(terminal: string): Promise<void>;
  /** Asks what to do with a copy whose file changed on its machine. */
  settle(copy: Copy): Promise<Settled>;
  failed(copy: Copy, reason: unknown): void;
}

export interface CarryBack {
  /** Carries back what is saved in `copies`, as they are told. */
  seen(copies: readonly Copy[]): void;
  /** Tries again what could not be carried, as a machine was linked. */
  again(): void;
}

export function carryBack(does: Carrying): CarryBack {
  let told: readonly Copy[] = [];
  const carrying = new Set<string>();
  // The save of each copy left as it is, until another save or another try.
  const left = new Map<string, string>();
  // What was written of each copy that its machine was not heard to take in.
  const untold = new Map<string, { over: string; version: string }>();
  const carry = async (copy: Copy) => {
    const { terminal } = copy;
    // Not what `copy` was told to be carried to, which may be late.
    const { text, version, carried } = await does.read(terminal);
    const written = untold.get(terminal);
    const over = written?.over === carried ? written.version : carried;
    if (version !== over) {
      let reply = await does.write(copy, text, { is: "version", version: over });
      if (reply.op === "changed") {
        const settled = await does.settle(copy);
        if (settled === "later") return false;
        if (settled === "discard") {
          await does.discard(terminal);
          return true;
        }
        reply = await does.write(copy, text, { is: "any" });
      }
      if (reply.op !== "written")
        throw new Error(reply.op === "refused" ? reply.reason : `the machine answered ${reply.op}`);
    }
    if (version !== carried) {
      untold.set(terminal, { over: carried, version });
      await does.carried(terminal, version);
    }
    untold.delete(terminal);
    return true;
  };
  const look = () => {
    for (const copy of told) {
      const { terminal, saved } = copy;
      const settled = saved === copy.carried && !untold.has(terminal);
      if (settled || carrying.has(terminal) || left.get(terminal) === saved) continue;
      carrying.add(terminal);
      void carry(copy)
        .catch((reason: unknown) => {
          does.failed(copy, reason);
          return false;
        })
        .then((done) => {
          carrying.delete(terminal);
          if (done) left.delete(terminal);
          else left.set(terminal, saved);
          // Saved again meanwhile, it was passed over while this was carried.
          if (told.some((one) => one.terminal === terminal && one.saved !== saved)) look();
        });
    }
  };
  return {
    seen(copies) {
      told = copies;
      look();
    },
    again() {
      left.clear();
      look();
    },
  };
}
