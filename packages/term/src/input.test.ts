import { describe, expect, it } from "vitest";
import { clipboardShortcut, keyInput, textInput, submits } from "./input.ts";

const key = (key: string, extra = {}) => ({
  key,
  code: "",
  ctrlKey: false,
  shiftKey: false,
  altKey: false,
  metaKey: false,
  repeat: false,
  isComposing: false,
  location: 0,
  ...extra,
});

describe("browser facts sent to the felis input encoder", () => {
  it("reserves copy and paste without consuming control keys or AltGr", () => {
    expect(clipboardShortcut(key("c", { ctrlKey: true }), false)).toBe(false);
    expect(clipboardShortcut(key("c", { ctrlKey: true }), true)).toBe(true);
    expect(clipboardShortcut(key("C", { ctrlKey: true, shiftKey: true }), false)).toBe(true);
    expect(clipboardShortcut(key("V", { ctrlKey: true, shiftKey: true }), false)).toBe(true);
    expect(clipboardShortcut(key("Backspace", { ctrlKey: true, shiftKey: true }), false)).toBe(
      false,
    );
    expect(clipboardShortcut(key("v", { ctrlKey: true, altKey: true }), true)).toBe(false);
  });
  it("preserves AltGr text without treating its synthetic Ctrl+Alt bits as shortcuts", () => {
    expect(
      keyInput(
        key("€", {
          code: "KeyE",
          ctrlKey: true,
          altKey: true,
          getModifierState: (name: string) => name === "AltGraph",
        }),
      ),
    ).toMatchObject({
      event: { key: { key: "character", text: "€" }, text: "€", mods: 0, base_layout: "e" },
    });
  });
  it("keeps physical control keys and releases for the daemon's active modes", () => {
    expect(keyInput(key("ArrowUp", { ctrlKey: true, altKey: true }), "release")).toEqual({
      type: "key",
      event: {
        key: { key: "named", named: { name: "arrow_up" } },
        text: null,
        mods: 5,
        kind: "release",
        location: "standard",
      },
    });
    expect(
      keyInput(key("C", { code: "KeyC", ctrlKey: true, shiftKey: true, repeat: true })),
    ).toMatchObject({
      event: {
        key: { key: "character", text: "C" },
        text: null,
        mods: 3,
        kind: "repeat",
        unshifted: "c",
        base_layout: "c",
      },
    });
  });
  it("leaves composition and operating-system shortcuts to their owners", () => {
    for (const event of [
      key("a", { isComposing: true }),
      key("Dead"),
      key("Process"),
      key("Unidentified"),
      key("c", { metaKey: true }),
    ])
      expect(keyInput(event)).toBeUndefined();
  });
  it("keeps repeat, keypad location and non-ASCII key text", () => {
    expect(keyInput(key("é", { repeat: true, location: 3 }))).toMatchObject({
      event: {
        key: { key: "character", text: "é" },
        text: "é",
        kind: "repeat",
        location: "numpad",
      },
    });
    expect(keyInput(key("F35"))).toMatchObject({
      event: { key: { named: { name: "f", index: 35 } } },
    });
    expect(keyInput(key("F36"))).toBeUndefined();
  });
  it("distinguishes UTF-8 committed text from paste without encoding VT modes", () => {
    expect(textInput("key_bytes", "日本語")).toEqual({ type: "key_bytes", bytes: "5pel5pys6Kqe" });
    expect(textInput("paste", "日本語")).toEqual({ type: "paste", bytes: "5pel5pys6Kqe" });
    expect(textInput("paste", "x".repeat(100_000)).bytes.length).toBe(133_336);
  });
});

it("recognizes submitted Enter presses without mistaking releases composition or pasted newlines for submission", () => {
  expect(submits(keyInput(key("Enter")))).toBe(true);
  expect(submits(keyInput(key("Enter", { repeat: true })))).toBe(true);
  expect(submits(keyInput(key("Enter"), "release"))).toBe(false);
  expect(submits(keyInput(key("Enter", { isComposing: true })))).toBe(false);
  expect(submits(textInput("paste", "first\nsecond"))).toBe(false);
  expect(submits(textInput("key_bytes", "\r"))).toBe(false);
  expect(submits({ type: "viewport", lines_from_bottom: 13 })).toBe(false);
});
