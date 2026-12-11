import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keptKeys } from "./kept-keys.ts";
import { Keys, useKeyFile } from "./keys.ts";
import { carryOldAdroit } from "./old-adroit-dom.ts";

describe("carrying the old Adroit over", () => {
  const stored = new Map<string, string>();
  beforeEach(() => {
    stored.clear();
    globalThis.localStorage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
      removeItem: (key: string) => void stored.delete(key),
    } as Storage;
  });
  afterEach(() => useKeyFile(undefined));

  it("keeps its keys and puts them in force, telling what was left", () => {
    const told = carryOldAdroit({
      keys: '[global]\n"Ctrl+q p" = "tab.prev"\n"Ctrl+q e" = "window.edit"\n',
      window: null,
    });
    expect(told).toEqual([
      "Its keys are carried.",
      'Not carried: "Ctrl+q e" = "window.edit" in [global]',
    ]);
    expect(keptKeys()).toContain("tab.prev");
    const keys = new Keys();
    keys.press("Ctrl+q", "tree");
    expect(keys.press("p", "tree")).toEqual({ run: "tab.prev" });
  });

  it("says so when the old Adroit kept nothing", () => {
    expect(carryOldAdroit({ keys: null, window: null })).toEqual([
      "The old Adroit kept nothing here.",
    ]);
    expect(carryOldAdroit(null)).toEqual(["The old Adroit kept nothing here."]);
  });
});
