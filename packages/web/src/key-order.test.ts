import { describe, expect, it } from "vitest";
import { pageFirst } from "./key-order.ts";
import { AREA_NAMES } from "./keys.ts";

describe("pageFirst", () => {
  it("reads every key in a terminal before its encoder does", () => {
    expect(pageFirst("terminal", "a", false)).toBe(true);
  });

  it("reads a held key in the prompt before its editor does", () => {
    expect(pageFirst("prompt", "Ctrl+q", false)).toBe(true);
    expect(pageFirst("prompt", "Mod+,", false)).toBe(true);
    expect(pageFirst("prompt", "F1", false)).toBe(true);
  });

  it("reads the next key of a sequence begun in the prompt before its editor does", () => {
    expect(pageFirst("prompt", "h", true)).toBe(true);
  });

  it("leaves plain keys in the prompt to its editor, Escape included", () => {
    expect(pageFirst("prompt", "h", false)).toBe(false);
    expect(pageFirst("prompt", "Escape", false)).toBe(false);
  });

  it("leaves other areas' focused parts their first refusal", () => {
    expect(pageFirst("tree", "Ctrl+q", false)).toBe(false);
    expect(pageFirst("content", "j", false)).toBe(false);
  });

  it("finishes a host sequence before a focused part can take its remaining keys", () => {
    for (const area of AREA_NAMES) expect(pageFirst(area, "j", true)).toBe(true);
  });
});
