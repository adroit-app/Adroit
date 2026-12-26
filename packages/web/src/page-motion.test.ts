import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const css = readFileSync(new URL("./page.css", import.meta.url), "utf8");

/** The properties the keyframes of `name` move. */
function moved(name: string): string[] {
  const at = css.indexOf(`@keyframes ${name} {`);
  const body = css.slice(css.indexOf("{", at) + 1).match(/^(?:[^{}]*\{[^{}]*\})*/)?.[0] ?? "";
  return [...body.matchAll(/([\w-]+)\s*:/g)].map((match) => match[1] as string);
}

describe("what the page moves for as long as it is shown", () => {
  const endless = [
    ...new Set(
      [...css.matchAll(/animation:\s*([\w-]+)[^;]*\binfinite\b/g)].map((m) => m[1] as string),
    ),
  ];

  it.each(endless)("moves %s on the compositor alone", (name) => {
    expect(moved(name).length).toBeGreaterThan(0);
    // Anything else is styled and painted again on the main thread at every frame, while the user types.
    expect(moved(name).filter((one) => one !== "transform" && one !== "opacity")).toEqual([]);
  });
});
