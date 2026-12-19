// Which keys the page reads before the focused part does. A terminal's
// encoder and the prompt's editor take every key they are given, so the
// page's bindings are resolved before them, as they are in Adroit's window;
// elsewhere the focused part keeps its first refusal until the page starts
// a sequence, whose remaining keys stay with the page.

import type { Area } from "./keys.ts";

/** Whether the page reads the key `name`, pressed in `area`, before the focused part. */
export function pageFirst(area: Area, name: string, pending: boolean): boolean {
  if (pending || area === "terminal") return true;
  if (area !== "prompt" && area !== "editor") return false;
  return /^((Mod|Cmd|Ctrl)\+|F1$)/.test(name);
}
