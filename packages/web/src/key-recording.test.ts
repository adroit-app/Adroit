import { describe, expect, it } from "vitest";
import { recordPress } from "./key-recording.ts";
import type { Pressed } from "./keys.ts";

const press = (key: string, held: Partial<Pressed> = {}): Pressed => ({
  key,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...held,
});

describe("recordPress", () => {
  it("adds each key pressed as a binding writes it", () => {
    const one = recordPress([], press("q", { ctrlKey: true }), true);
    expect(one).toEqual(["Ctrl+q"]);
    expect(recordPress(one ?? [], press("h"), true)).toEqual(["Ctrl+q", "h"]);
    expect(recordPress([], press("b", { metaKey: true }), true)).toEqual(["Mod+b"]);
  });

  it("reads a later key held with Ctrl after a prefix held with Ctrl as the key alone", () => {
    expect(recordPress(["Ctrl+q"], press("h", { ctrlKey: true }), true)).toEqual(["Ctrl+q", "h"]);
  });

  it("takes the last key back on Backspace", () => {
    expect(recordPress(["g", "g"], press("Backspace"), true)).toEqual(["g"]);
    expect(recordPress([], press("Backspace"), true)).toEqual([]);
  });

  it("records Backspace held with Ctrl or Command as a key", () => {
    expect(recordPress([], press("Backspace", { metaKey: true }), true)).toEqual(["Mod+Backspace"]);
  });

  it("records nothing for a modifier on its own", () => {
    expect(recordPress(["g"], press("Shift", { shiftKey: true }), true)).toBeUndefined();
  });
});
