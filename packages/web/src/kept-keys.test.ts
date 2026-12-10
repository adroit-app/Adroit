import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keepKeys, keptKeys, useKeys } from "./kept-keys.ts";
import { Keys, useKeyFile } from "./keys.ts";

describe("the kept keys.toml", () => {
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

  it("keeps a file with a mistake as written, the bindings staying as they were", () => {
    expect(keepKeys('[tree]\n"Ctrl+n" = "cursor.down"\n')).toBeUndefined();
    expect(keepKeys('[tree]\n"Ctrl+n" = "cursor.nowhere"\n')).toMatch(/cursor\.nowhere/);
    expect(keptKeys()).toContain("cursor.nowhere");
    expect(new Keys().press("Ctrl+n", "tree")).toEqual({ run: "cursor.down" });
  });

  it("starts with the last file without a mistake, while one with a mistake is kept", () => {
    keepKeys('[tree]\n"Ctrl+n" = "cursor.down"\n');
    keepKeys('[tree]\n"Ctrl+n" = "cursor.nowhere"\n');
    useKeyFile(undefined);
    expect(useKeys()).toMatch(/cursor\.nowhere/);
    expect(new Keys().press("Ctrl+n", "tree")).toEqual({ run: "cursor.down" });
  });

  it("puts Adroit's own back for an emptied file, keeping nothing", () => {
    keepKeys('[tree]\nj = "none"\n');
    expect(keepKeys("  \n")).toBeUndefined();
    expect(keptKeys()).toBe("");
    expect(new Keys().press("j", "tree")).toEqual({ run: "cursor.down" });
  });
});
