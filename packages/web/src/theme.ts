// Which theme this browser draws the page in: the system's, or light or dark
// as the user chose, kept in the browser.

import type { Palette } from "@next-adroit/term";
import { DEFAULT_THEMES, namedTheme, pageColours, type ThemeKind } from "./themes.ts";

export type ThemeChoice = "system" | "light" | "dark";

const KEY = "adroit.theme";
const NAMES = "adroit.themes";

/** The choice `stored` names; anything else follows the system. */
export function themeChoice(stored: string | null): ThemeChoice {
  return stored === "light" || stored === "dark" ? stored : "system";
}

/** The named theme of each kind `stored` keeps; the default for any it does not. */
export function namedThemes(stored: string | null): Record<ThemeKind, string> {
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
    if (typeof name === "string" && namedTheme(name)?.kind === kind) named[kind] = name;
  }
  return named;
}

/** The named theme of each kind this browser keeps. */
export function keptThemes(): Record<ThemeKind, string> {
  return namedThemes(localStorage.getItem(NAMES));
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
  const drawn = namedTheme(name) ?? namedTheme(DEFAULT_THEMES[kind]);
  if (drawn !== undefined) {
    const { palette, foreground, background } = drawn;
    inForce = { palette, foreground, background };
    for (const view of themed) view.palette = inForce;
  }
  const style = document.documentElement.style;
  for (const property of [...style])
    if (property.startsWith("--") || property === "color-scheme") style.removeProperty(property);
  const theme = namedTheme(name);
  if (theme === undefined || name === DEFAULT_THEMES[kind]) return;
  for (const [property, value] of Object.entries(pageColours(theme)))
    style.setProperty(property, value);
}

/** What a conversation is told to draw in: nothing when the system decides. */
export function chatTheme(choice: ThemeChoice = keptTheme()): "light" | "dark" | undefined {
  return choice === "system" ? undefined : choice;
}
