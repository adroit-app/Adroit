// What the old Adroit's window kept that this page keeps in the browser: its
// keys.toml, and its appearance and font, carried as far as they can be and
// the rest named.

import { parse, stringify } from "smol-toml";
import { keyFile } from "./keys.ts";
import type { TerminalFont, ThemeChoice } from "./theme.ts";
import { namedTheme, type ThemeKind } from "./themes.ts";

/** Actions the old Adroit named otherwise. */
const RENAMED: Readonly<Record<string, string>> = {
  "window.split": "pane.rows",
  "window.vsplit": "pane.columns",
  "window.quit": "pane.close",
  "window.equalize": "pane.equalize",
  "window.exchange": "pane.exchange",
  "window.rotate": "pane.rotate",
  "window.only": "pane.only",
  "window.move_left": "pane.edge-left",
  "window.move_down": "pane.edge-down",
  "window.move_up": "pane.edge-up",
  "window.move_right": "pane.edge-right",
  "console.read": "conversation.read",
  "session.pick": "picker.open",
};

/** Areas the old Adroit named otherwise; the conversation was its console. */
const AREAS: Readonly<Record<string, string>> = {
  global: "global",
  tree: "tree",
  details: "details",
  prompt: "prompt",
  console: "content",
};

type Tables = Record<string, Record<string, string>>;

function tables(text: string): Tables | string {
  let read: Record<string, unknown>;
  try {
    read = parse(text);
  } catch (error) {
    return error instanceof Error ? error.message.split("\n")[0] || "not TOML" : String(error);
  }
  const found: Tables = {};
  for (const [area, entries] of Object.entries(read)) {
    if (typeof entries !== "object" || entries === null || Array.isArray(entries)) continue;
    const bindings: Record<string, string> = {};
    for (const [keys, action] of Object.entries(entries)) {
      if (typeof action === "string") bindings[keys] = action;
      // A table within an area, such as one agent's console, is an area of
      // its own, so its bindings are told rather than passed over.
      else if (typeof action === "object" && action !== null && !Array.isArray(action))
        found[`${area}.${keys}`] = Object.fromEntries(
          Object.entries(action).filter(
            (binding): binding is [string, string] => typeof binding[1] === "string",
          ),
        );
    }
    found[area] = bindings;
  }
  return found;
}

function renamed(action: string): string {
  const tab = /^tab\.go (\d)$/.exec(action)?.[1];
  return tab === undefined ? (RENAMED[action] ?? action) : `tab.${tab}`;
}

/**
 * The old `keys.toml`'s bindings as a keys.toml of this page, over `kept`,
 * whose bindings stay as they are, and the bindings it could not carry.
 */
export function oldKeys(
  old: string,
  kept: string,
  mac = /Mac/.test(globalThis.navigator?.userAgent ?? ""),
): { keys: string; dropped: string[] } | string {
  const from = tables(old);
  if (typeof from === "string") return from;
  // A kept file with a mistake is not in force, and carrying into it would
  // put what it holds in force untold.
  const mistake = keyFile(kept);
  if (typeof mistake === "string") return `the keys.toml kept here has a mistake: ${mistake}`;
  const into = tables(kept);
  const keys: Tables = typeof into === "string" ? {} : into;
  // What the kept file binds, as the bindings read it: a global binding
  // holds in every area, and one sequence may be written more ways than one.
  const held = new Set<string>();
  for (const [place, bindings] of Object.entries(keys))
    for (const sequence of Object.keys(bindings)) {
      const read = normal(sequence);
      if (read !== undefined) held.add(`${place} ${read}`);
    }
  const carried = new Set<string>();
  const dropped: string[] = [];
  for (const [area, bindings] of Object.entries(from)) {
    for (const [sequence, action] of Object.entries(bindings)) {
      const named = renamed(action);
      const read = normal(
        sequence
          .split(" ")
          .map((chord) => oldChord(chord, mac))
          .join(" "),
      );
      const places = placesOf(area, named);
      const fits =
        read !== undefined &&
        places.length > 0 &&
        places.every(
          (place) => typeof keyFile(stringify({ [place]: { [read]: named } })) !== "string",
        );
      if (!fits || read === undefined) {
        dropped.push(`${JSON.stringify(sequence)} = ${JSON.stringify(action)} in [${area}]`);
        continue;
      }
      for (const place of places) {
        const at = `${place} ${read}`;
        if (held.has(at) || held.has(`global ${read}`) || carried.has(at)) continue;
        carried.add(at);
        keys[place] = { ...keys[place], [read]: named };
      }
    }
  }
  return { keys: stringify(keys), dropped };
}

/**
 * One key as the old Adroit wrote it, written as this page does: `Plus` is
 * `+`, Shift with a letter is its capital, and `Mod` is Command on macOS
 * and Ctrl with Shift elsewhere, as a key pressed here is read.
 */
function oldChord(chord: string, mac: boolean): string {
  const parts = chord.split("+");
  const last = parts.pop() ?? "";
  let key = last === "Plus" ? "+" : last;
  let held = parts;
  if (!mac && held.includes("Ctrl") && held.includes("Shift") && key !== "Tab") {
    held = ["Mod", ...held.filter((one) => one !== "Ctrl" && one !== "Shift")];
    if ([...key].length === 1) key = key.toLowerCase();
  }
  if (held.includes("Shift") && /^\p{L}$/u.test(key)) {
    key = key.toUpperCase();
    held = held.filter((one) => one !== "Shift");
  }
  if (mac) held = held.map((one) => (one === "Cmd" ? "Mod" : one));
  return [...held, key].join("+");
}

/** `sequence` as a binding reads it; none when it is not one. */
function normal(sequence: string): string | undefined {
  const file = keyFile(stringify({ global: { [sequence]: "none" } }));
  return typeof file === "string" ? undefined : Object.keys(file.global)[0];
}

/**
 * Where a binding of the old area `area` goes here. The old tree held its
 * files too, which have an area of their own here: their actions go there,
 * and a key the old tree took away is taken from both.
 */
function placesOf(area: string, action: string): string[] {
  if (area === "tree") {
    if (action.startsWith("file.") || action === "directory.new") return ["files"];
    if (action === "none") return ["tree", "files"];
  }
  // The old details moved their own cursor; here the cursor is the tree's.
  if (area === "details" && action.startsWith("cursor.")) return [];
  const place = AREAS[area];
  return place === undefined ? [] : [place];
}

export interface OldLooks {
  theme?: ThemeChoice;
  themes: Partial<Record<ThemeKind, string>>;
  font?: TerminalFont;
  dropped: string[];
}

/** The appearance and font the old window settings kept, and the rest by name. */
export function oldLooks(old: string): OldLooks | string {
  let read: Record<string, unknown>;
  try {
    read = parse(old);
  } catch (error) {
    return error instanceof Error ? error.message.split("\n")[0] || "not TOML" : String(error);
  }
  const looks: OldLooks = { themes: {}, dropped: [] };
  let family: string | undefined;
  let size: number | undefined;
  for (const [key, value] of Object.entries(read)) {
    if (key === "appearance" && (value === "system" || value === "light" || value === "dark"))
      looks.theme = value;
    else if ((key === "light_theme" || key === "dark_theme") && typeof value === "string") {
      const kind = key === "light_theme" ? "light" : "dark";
      if (namedTheme(value)?.kind === kind) looks.themes[kind] = value;
      else looks.dropped.push(key);
    } else if (key === "font_family" && typeof value === "string") {
      if (value.trim() !== "") family = value.trim();
    } else if (key === "font_size" && typeof value === "number") size = value;
    else looks.dropped.push(key);
  }
  if (family !== undefined || size !== undefined)
    looks.font = { ...(family === undefined ? {} : { family }), size: Math.round(size ?? 14) };
  return looks;
}
