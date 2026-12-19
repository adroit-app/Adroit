// The editors a file opens in: Adroit's own, and those the app's computer has
// (crates/protocol/src/editing.rs), one of which the user takes by default.

import type { DeviceStorage } from "./device.ts";
import type { Terminal } from "./terminals.ts";

/** An editor the machine has, by the extension that provides it. */
export interface Editor {
  id: string;
  name: string;
}

/** A copy of another machine's file being written in an editor here. */
export interface Copy {
  terminal: string;
  machine: string;
  path: string;
  /** The version the file is known to hold there. */
  carried: string;
  /** The version last saved here. */
  saved: string;
  /** Whether its editor still runs. */
  running: boolean;
}

export type EditingRequest =
  | { op: "editors" }
  | {
      op: "open";
      editor: string;
      file:
        | { on: "here"; path: string }
        | { on: "elsewhere"; machine: string; path: string; text: string };
      cols: number;
      rows: number;
    }
  | { op: "watch" }
  | { op: "read"; terminal: string }
  | { op: "carried"; terminal: string; version: string }
  | { op: "discard"; terminal: string };

export type EditingReply =
  | { op: "editors"; editors: Editor[] }
  | { op: "opened"; terminal: Terminal }
  | { op: "copies"; copies: Copy[] }
  | { op: "text"; text: string; version: string; carried: string }
  | { op: "done" }
  | { op: "refused"; reason: string };

/** Adroit's own editor, which every window has. */
export const OWN: Editor = { id: "adroit", name: "Adroit" };

const KEY = "adroit.editor";

/** The id of the editor files open in; one no longer had is kept, for when it is again. */
export function keptEditor(storage: DeviceStorage): string {
  return storage.getItem(KEY) ?? OWN.id;
}

export function keepEditor(storage: DeviceStorage, id: string): void {
  storage.setItem(KEY, id);
}

/** Which of `editors` a file opens in: the one asked for or kept, or Adroit's own. */
export function chosenEditor(editors: readonly Editor[], id: string): Editor {
  return editors.find((one) => one.id === id) ?? OWN;
}
