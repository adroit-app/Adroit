// What the window last said, as Adroit's status line: a failure the user
// should see, or what a command did, kept until something else is said.

import { sendKey } from "./keys.ts";

export type StatusLine = {
  say(text: string): void;
  failed(what: string, error: unknown): void;
  clear(): void;
  follow(shown: (text: string | undefined) => void): void;
};

export function statusLine(): StatusLine {
  let line: string | undefined;
  const followers: ((text: string | undefined) => void)[] = [];
  const set = (text: string | undefined) => {
    line = text;
    for (const shown of followers) shown(line);
  };
  return {
    say: set,
    failed(what, error) {
      set(`${what}: ${error instanceof Error ? error.message : String(error)}`);
    },
    clear() {
      set(undefined);
    },
    follow(shown) {
      followers.push(shown);
      shown(line);
    },
  };
}

/** The page's one status line, said to from wherever something happens. */
export const status = statusLine();

const TIPS: Record<string, string> = {
  NORMAL: "Normal mode: Ctrl+q and a direction moves between areas, F1 lists every key",
  TREE: "The sessions tree has the keys",
  DETAILS: "The Details panel has the keys",
  FILES: "The file tree has the keys",
  CHAT: "The conversation transcript has the keys",
  VISUAL: "Neovim visual selection",
  REPLACE: "Neovim replace mode",
  COMMAND: "Neovim command line",
  OPERATOR: "Neovim is waiting for an operator's motion",
  TERMINAL: "Every key goes to the terminal, but Ctrl+q sequences",
  REPEAT:
    "The last key steps again alone, as do the keys beside it; any other key does what it does",
};

/** What the mode chip's word means; any other word is a sequence begun. */
export function modeTip(mode: string, mac = true): string {
  if (mode === "INSERT") return `Writing a prompt: ${sendKey(mac)} sends it`;
  return TIPS[mode] ?? `${mode} began a sequence: the next key finishes it`;
}
