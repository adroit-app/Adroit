// The settings a window keeps for every window: the keys, the theme and the
// terminals' font. Another window, the settings' among them, keeps a change
// in the browser's storage; each window takes it up from there at once.

import { useKeys } from "./kept-keys.ts";
import { applyFont, applyTheme, keptTheme } from "./theme.ts";

type Kept = "keys" | "theme" | "font";

const KEPT: Readonly<Record<string, Kept>> = {
  "adroit.keys": "keys",
  "adroit.keys.used": "keys",
  "adroit.theme": "theme",
  "adroit.themes": "theme",
  "adroit.font": "font",
};

/** What a change to the stored `key` changes; `null` is the storage cleared. */
export function changed(key: string | null): Kept[] {
  if (key === null) return ["keys", "theme", "font"];
  const kept = Object.hasOwn(KEPT, key) ? KEPT[key] : undefined;
  return kept === undefined ? [] : [kept];
}

/** Takes up in this window each setting another window keeps, and calls `keys` when the keys change. */
export function followKept(keys?: () => void): void {
  addEventListener("storage", (event) => {
    for (const kept of changed(event.key)) {
      if (kept === "keys") {
        useKeys();
        keys?.();
      } else if (kept === "theme") applyTheme(keptTheme());
      else applyFont();
    }
  });
}
