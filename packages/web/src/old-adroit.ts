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
    for (const [keys, action] of Object.entries(entries))
      if (typeof action === "string") bindings[keys] = action;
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
): { keys: string; dropped: string[] } | string {
  const from = tables(old);
  if (typeof from === "string") return from;
  const into = tables(kept);
  const keys: Tables = typeof into === "string" ? {} : into;
  const dropped: string[] = [];
  for (const [area, bindings] of Object.entries(from)) {
    for (const [sequence, action] of Object.entries(bindings)) {
      const named = renamed(action);
      const place =
        area === "tree" && named.startsWith("file.") ? "files" : (AREAS[area] ?? undefined);
      const one = place === undefined ? undefined : { [place]: { [sequence]: named } };
      if (place === undefined || one === undefined || typeof keyFile(stringify(one)) === "string") {
        dropped.push(`${JSON.stringify(sequence)} = ${JSON.stringify(action)} in [${area}]`);
        continue;
      }
      const table = (keys[place] ??= {});
      table[sequence] ??= named;
    }
  }
  return { keys: stringify(keys), dropped };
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
