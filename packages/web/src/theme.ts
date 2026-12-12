// Which theme this browser draws the page in: the system's, or light or dark
// as the user chose, kept in the browser.

import type { Palette } from "@next-adroit/term";
import {
  DEFAULT_THEMES,
  namedTheme,
  ownThemes,
  pageColours,
  THEMES,
  type Theme,
  type ThemeFile,
  type ThemeKind,
} from "./themes.ts";

export type ThemeChoice = "system" | "light" | "dark";

const KEY = "adroit.theme";
const NAMES = "adroit.themes";
const OWN = "adroit.own-themes";

/** The choice `stored` names; anything else follows the system. */
export function themeChoice(stored: string | null): ThemeChoice {
  return stored === "light" || stored === "dark" ? stored : "system";
}

/** The named theme of each kind `stored` keeps; the default for any it does not. */
export function namedThemes(
  stored: string | null,
  own: readonly Theme[] = [],
): Record<ThemeKind, string> {
  let kept: unknown;
  try {
    kept = JSON.parse(stored ?? "null");
  } catch {
    kept = null;
  }
  const named = { ...DEFAULT_THEMES };
  if (typeof kept !== "object" || kept === null) return named;
  for (const kind of ["light", "dark"] as const) {
    const name = kind in kept ? (kept as Record<string, unknown>)[kind] : undefined;
    if (typeof name === "string" && namedTheme(name, own)?.kind === kind) named[kind] = name;
  }
  return named;
}

/** The named theme of each kind this browser keeps. */
export function keptThemes(): Record<ThemeKind, string> {
  return namedThemes(localStorage.getItem(NAMES), keptOwn());
}

/** The files of the themes folder this browser last read, as kept. */
export function keptOwnFiles(): ThemeFile[] {
  let kept: unknown;
  try {
    kept = JSON.parse(localStorage.getItem(OWN) ?? "[]");
  } catch {
    kept = [];
  }
  if (!Array.isArray(kept)) return [];
  return kept.filter(
    (file): file is ThemeFile =>
      typeof file === "object" &&
      file !== null &&
      typeof file.name === "string" &&
      typeof file.text === "string",
  );
}

/** The themes of one's own this browser keeps, to draw in without the machine they came from. */
export function keptOwn(): Theme[] {
  return ownThemes(keptOwnFiles()).themes;
}

/** Keeps `files` as the themes of one's own, and draws the page again in case the theme in force changed. */
export function keepOwnFiles(files: readonly ThemeFile[]): void {
  localStorage.setItem(OWN, JSON.stringify(files));
  applyTheme(keptTheme());
}

/** Keeps `name` as the theme of its kind and draws the page in it. */
export function keepNamedTheme(kind: ThemeKind, name: string): void {
  localStorage.setItem(NAMES, JSON.stringify({ ...keptThemes(), [kind]: name }));
  applyTheme(keptTheme());
}

/** The theme this browser keeps. */
export function keptTheme(): ThemeChoice {
  return themeChoice(localStorage.getItem(KEY));
}

/** Keeps `choice` and draws the page and every conversation shown in it. */
export function keepTheme(choice: ThemeChoice): void {
  if (choice === "system") localStorage.removeItem(KEY);
  else localStorage.setItem(KEY, choice);
  applyTheme(choice);
}

/** Draws the page, and every conversation in it, in `choice`. */
export function applyTheme(choice: ThemeChoice): void {
  const root = document.documentElement;
  if (choice === "system") delete root.dataset.theme;
  else root.dataset.theme = choice;
  drawNamed(choice);
  for (const chat of document.querySelectorAll("adroit-chat")) chat.theme = chatTheme(choice);
}

const dark = () => matchMedia("(prefers-color-scheme: dark)");
let following = false;

/** A terminal, drawn in the theme in force until it is done. */
export interface Themed {
  palette: Palette;
  readonly done: Promise<unknown>;
}
const themed = new Set<Themed>();
let inForce: Palette | undefined;

/** Draws `view` in the theme in force, and in each one after it. */
export function followTheme(view: Themed): void {
  themed.add(view);
  if (inForce !== undefined) view.palette = inForce;
  void view.done.finally(() => themed.delete(view));
}

// The page's stylesheet holds the default themes' colours; another theme's
// are set on the root, over them.
function drawNamed(choice: ThemeChoice): void {
  if (!following) {
    following = true;
    dark().addEventListener("change", () => drawNamed(keptTheme()));
  }
  const kind: ThemeKind = choice === "system" ? (dark().matches ? "dark" : "light") : choice;
  const name = keptThemes()[kind];
  const own = keptOwn();
  const drawn = namedTheme(name, own) ?? namedTheme(DEFAULT_THEMES[kind]);
  if (drawn !== undefined) {
    const { palette, foreground, background } = drawn;
    inForce = { palette, foreground, background };
    for (const view of themed) view.palette = inForce;
  }
  const style = document.documentElement.style;
  const theme = namedTheme(name, own);
  const colours = theme === undefined || name === DEFAULT_THEMES[kind] ? {} : pageColours(theme);
  for (const property of Object.keys(pageColours(drawn ?? anyTheme())))
    style.removeProperty(property);
  for (const [property, value] of Object.entries(colours)) style.setProperty(property, value);
}

function anyTheme(): Theme {
  const [any] = THEMES;
  if (any === undefined) throw new Error("Adroit comes with no theme");
  return any;
}

/** The font terminals are drawn in: a family by name, or Adroit's own, and a size. */
export interface TerminalFont {
  family?: string;
  size: number;
}

const FONT = "adroit.font";

/** The font `stored` keeps, as far as it can be drawn; Adroit's own at 14 px otherwise. */
export function terminalFont(stored: string | null): TerminalFont {
  let kept: unknown;
  try {
    kept = JSON.parse(stored ?? "null");
  } catch {
    kept = null;
  }
  const font: TerminalFont = { size: 14 };
  if (typeof kept !== "object" || kept === null) return font;
  const family = "family" in kept ? kept.family : undefined;
  // Quoted into CSS as it is: a name holding a quote or backslash is not one.
  if (typeof family === "string" && family.trim() !== "" && !/["\\]/.test(family))
    font.family = family.trim();
  const size = "size" in kept ? kept.size : undefined;
  if (typeof size === "number" && Number.isFinite(size))
    font.size = Math.min(24, Math.max(10, Math.round(size)));
  return font;
}

/** The CSS family `font` names, ahead of Adroit's own; none for Adroit's own. */
export function fontFamily(font: TerminalFont): string | undefined {
  return font.family === undefined ? undefined : `"${font.family}", "Adroit Terminal"`;
}

/** The font this browser keeps for terminals. */
export function keptFont(): TerminalFont {
  let stored: string | null = null;
  try {
    stored = localStorage.getItem(FONT);
  } catch {
    // Storage refused or absent: Adroit's own font.
  }
  return terminalFont(stored);
}

/** Keeps `font` for the terminals opened from now on. */
export function keepFont(font: TerminalFont): void {
  localStorage.setItem(FONT, JSON.stringify(font));
  applyFont(font);
}

/** Draws the terminals opened from now on in `font`. */
export function applyFont(font: TerminalFont = keptFont()): void {
  const family = fontFamily(font);
  const style = document.documentElement.style;
  if (family === undefined) style.removeProperty("--terminal-font");
  else style.setProperty("--terminal-font", family);
}

/** What a conversation is told to draw in: nothing when the system decides. */
export function chatTheme(choice: ThemeChoice = keptTheme()): "light" | "dark" | undefined {
  return choice === "system" ? undefined : choice;
}

/** Whether the page is drawn light or dark now. */
export function themeKind(): ThemeKind {
  const choice = keptTheme();
  return choice === "system" ? (dark().matches ? "dark" : "light") : choice;
}
