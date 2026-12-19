// The languages Adroit's own editor completes and checks, beyond colouring
// them: none until the user adds one, kept by this browser or app.

import type { DeviceStorage } from "./device.ts";

export const LANGUAGES = {
  typescript: "TypeScript and JavaScript",
  json: "JSON",
  css: "CSS, SCSS and Less",
  html: "HTML",
} as const;

export type EditorLanguage = keyof typeof LANGUAGES;

export const EDITOR_LANGUAGES = Object.keys(LANGUAGES).filter(
  (one): one is EditorLanguage => one in LANGUAGES,
);

const KEY = "adroit.editor-languages";

/** The languages added; none when nothing readable is kept. */
export function keptLanguages(storage: DeviceStorage): EditorLanguage[] {
  try {
    const kept: unknown = JSON.parse(storage.getItem(KEY) ?? "[]");
    return Array.isArray(kept) ? EDITOR_LANGUAGES.filter((one) => kept.includes(one)) : [];
  } catch {
    return [];
  }
}

export function keepLanguages(storage: DeviceStorage, languages: readonly EditorLanguage[]): void {
  storage.setItem(KEY, JSON.stringify(languages));
}
