// Which theme this browser draws the page in: the system's, or light or dark
// as the user chose, kept in the browser.

export type ThemeChoice = "system" | "light" | "dark";

const KEY = "adroit.theme";

/** The choice `stored` names; anything else follows the system. */
export function themeChoice(stored: string | null): ThemeChoice {
  return stored === "light" || stored === "dark" ? stored : "system";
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
  for (const chat of document.querySelectorAll("adroit-chat")) chat.theme = chatTheme(choice);
}

/** What a conversation is told to draw in: nothing when the system decides. */
export function chatTheme(choice: ThemeChoice = keptTheme()): "light" | "dark" | undefined {
  return choice === "system" ? undefined : choice;
}
