import { describe, expect, it } from "vitest";
import { keyNotation, typedKeys } from "./editor-keys.ts";

const press = (
  key: string,
  mods: Partial<Record<"ctrl" | "alt" | "meta" | "shift", boolean>> = {},
) => ({
  key,
  ctrlKey: mods.ctrl ?? false,
  altKey: mods.alt ?? false,
  metaKey: mods.meta ?? false,
  shiftKey: mods.shift ?? false,
});

describe("the keys an editor is typed", () => {
  it.each([
    [press("Enter"), "<CR>"],
    [press("Escape"), "<Esc>"],
    [press("Backspace"), "<BS>"],
    [press("Tab"), "<Tab>"],
    [press("Tab", { shift: true }), "<S-Tab>"],
    [press("ArrowUp"), "<Up>"],
    [press("Enter", { ctrl: true }), "<C-CR>"],
    [press("Enter", { meta: true }), "<D-CR>"],
    [press("w", { ctrl: true }), "<C-w>"],
    [press("W", { ctrl: true, shift: true }), "<C-S-w>"],
    [press(" ", { ctrl: true }), "<C-Space>"],
    [press("<", { ctrl: true }), "<C-lt>"],
    [press("F5"), "<F5>"],
  ])("a press of %o is %s", (event, notation) => {
    expect(keyNotation(event)).toBe(notation);
  });

  it("leaves a plain character to what is typed as text", () => {
    expect(keyNotation(press("a"))).toBeUndefined();
    expect(keyNotation(press("A", { shift: true }))).toBeUndefined();
  });

  it("leaves a modifier pressed alone to the key it goes with", () => {
    expect(keyNotation(press("Control", { ctrl: true }))).toBeUndefined();
    expect(keyNotation(press("Shift", { shift: true }))).toBeUndefined();
  });

  it("leaves Command and V to the paste it is, which arrives as text", () => {
    expect(keyNotation(press("v", { meta: true }))).toBeUndefined();
    expect(keyNotation(press("V", { meta: true, shift: true }))).toBeUndefined();
    expect(keyNotation(press("v", { ctrl: true }))).toBe("<C-v>");
  });

  it("types text as itself, a < included", () => {
    expect(typedKeys("a<b>日本")).toBe("a<lt>b>日本");
  });
});
