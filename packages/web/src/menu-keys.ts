// The keys the desktop app's menu shows beside its items: each action's
// Command chord as the page binds it, where the menu taking the chord first
// does what the page would have done with it in every area.

import { type Action, AREA_NAMES, boundAt, boundKeys } from "./keys.ts";

/** Keys the menu names as the page does. */
const NAMED = new Set(["Backspace", "Enter", "Space", "Tab", "Escape"]);

/** `keys`, one chord held with Command, as the menu reads it; nothing for any other. */
export function accelerator(keys: string): string | undefined {
  const chord = /^Mod((?:\+(?:Ctrl|Alt|Shift))*)\+(.+)$/.exec(keys);
  if (!chord) return undefined;
  const [, held = "", key = ""] = chord;
  if (key.includes(" ")) return undefined;
  const capital = /^[A-Z]$/.test(key);
  const named =
    /^[a-zA-Z]$/.test(key) || /^[0-9]$/.test(key)
      ? key.toUpperCase()
      : /^[,./;'`[\]\\=-]$/.test(key) || NAMED.has(key) || /^F([1-9]|1[0-2])$/.test(key)
        ? key
        : undefined;
  if (named === undefined) return undefined;
  return `Cmd${held}${capital && !held.includes("Shift") ? "+Shift" : ""}+${named}`;
}

/** Each action's chord for the menu: the first a `keys.toml` binds, then Adroit's own. */
export function menuKeys(): Partial<Record<Action, string>> {
  const global = boundKeys().filter((bound) => bound.area === "global");
  const ordered = [
    ...global.filter((bound) => bound.changed),
    ...global.filter((bound) => !bound.changed),
  ];
  const keys: Partial<Record<Action, string>> = {};
  for (const { keys: chord, action } of ordered) {
    // Whether stopping or the text being written has its keys depends on the
    // field, and a dialog takes them as its answer; the menu knows neither.
    if (action === "session.stop") continue;
    if (keys[action] !== undefined) continue;
    const shown = accelerator(chord);
    if (shown === undefined) continue;
    if (AREA_NAMES.some((area) => boundAt(area)[chord] !== action)) continue;
    keys[action] = shown;
  }
  return keys;
}
