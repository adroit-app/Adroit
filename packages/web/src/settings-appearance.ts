// The Appearance page: whether the page is light or dark, or as the system
// is, and the named theme each draws in.

import { choice, settingGroup, settingRow } from "./settings-form.ts";
import { keepNamedTheme, keepTheme, keptTheme, keptThemes, type ThemeChoice } from "./theme.ts";
import { THEMES, type ThemeKind } from "./themes.ts";

const APPEARANCES: readonly (readonly [ThemeChoice, string])[] = [
  ["system", "System"],
  ["light", "Light"],
  ["dark", "Dark"],
];

/** The themes of `kind` to choose among, each by its name. */
export function themeOptions(kind: ThemeKind): (readonly [string, string])[] {
  return THEMES.filter((theme) => theme.kind === kind).map((theme) => [theme.name, theme.name]);
}

export function appearancePage(): HTMLElement[] {
  const named = keptThemes();
  const systemNow = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  return [
    settingGroup(
      undefined,
      settingRow(
        {
          label: "Appearance",
          hint: `For every machine. System follows the computer's appearance, now ${systemNow}; Light and Dark keep to one theme.`,
        },
        choice(APPEARANCES, keptTheme(), (value) => {
          const chosen = APPEARANCES.find(([one]) => one === value)?.[0] ?? "system";
          keepTheme(chosen);
        }),
      ),
      settingRow(
        { label: "Light theme", hint: "The colours while the appearance is light." },
        choice(themeOptions("light"), named.light, (name) => keepNamedTheme("light", name)),
      ),
      settingRow(
        { label: "Dark theme", hint: "The colours while the appearance is dark." },
        choice(themeOptions("dark"), named.dark, (name) => keepNamedTheme("dark", name)),
      ),
    ),
  ];
}
