// Carrying over, at the user's asking, what the old Adroit's window kept on
// this machine, and telling what could not be.

import { element } from "./dom.ts";
import { keepKeys, keptKeys } from "./kept-keys.ts";
import { oldKeys, oldLooks } from "./old-adroit.ts";
import { keepFont, keepNamedTheme, keepTheme } from "./theme.ts";

/** The old window's files, as the app's shell reads them. */
export type ReadOldAdroit = () => Promise<unknown>;

function text(files: unknown, name: string): string | undefined {
  if (typeof files !== "object" || files === null || !(name in files)) return undefined;
  const value: unknown = Reflect.get(files, name);
  return typeof value === "string" ? value : undefined;
}

/** Carries what `files` holds into this browser, and says what it did. */
export function carryOldAdroit(files: unknown): string[] {
  const told: string[] = [];
  const window = text(files, "window");
  const keys = text(files, "keys");
  if (window === undefined && keys === undefined) return ["The old Adroit kept nothing here."];
  if (window !== undefined) {
    const looks = oldLooks(window);
    if (typeof looks === "string") told.push(`Its window settings are not read: ${looks}`);
    else {
      if (looks.theme !== undefined) keepTheme(looks.theme);
      for (const [kind, name] of Object.entries(looks.themes))
        if (kind === "light" || kind === "dark") keepNamedTheme(kind, name);
      if (looks.font !== undefined) keepFont(looks.font);
      told.push("Its appearance and font are carried.");
      for (const key of looks.dropped) told.push(`Not carried: ${key}`);
    }
  }
  if (keys !== undefined) {
    const carried = oldKeys(keys, keptKeys());
    if (typeof carried === "string") told.push(`Its keys.toml is not read: ${carried}`);
    else {
      const mistake = keepKeys(carried.keys);
      told.push(mistake === undefined ? "Its keys are carried." : `Its keys are not: ${mistake}`);
      for (const binding of carried.dropped) told.push(`Not carried: ${binding}`);
    }
  }
  return told;
}

/** The section that offers it, `told` saying what the last carrying did. */
export function oldAdroitSection(
  read: ReadOldAdroit,
  carried: (told: string[]) => void,
  told: readonly string[] = [],
): HTMLElement {
  const start = element("button", { type: "button", className: "button" }, "Carry over");
  start.addEventListener("click", () => {
    start.disabled = true;
    read().then(
      (files) => carried(carryOldAdroit(files)),
      (error: unknown) => carried([`The old Adroit's settings are not read: ${String(error)}`]),
    );
  });
  return element(
    "fieldset",
    { className: "settings-fields" },
    element("legend", { className: "settings-legend" }, "From the old Adroit"),
    element(
      "p",
      { className: "settings-note" },
      "Carries the old Adroit's appearance, font and keys on this machine into this window. Keys bound here stay as they are.",
    ),
    element("div", { className: "settings-keys-keep" }, start),
    ...(told.length === 0
      ? []
      : [
          element(
            "ul",
            { className: "settings-told" },
            ...told.map((line) => element("li", {}, line)),
          ),
        ]),
  );
}
