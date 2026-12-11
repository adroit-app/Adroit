import { describe, expect, it } from "vitest";
import { folderLines } from "./settings-general.ts";

describe("folderLines", () => {
  it("reads one folder a line, blank lines and the space around each left out", () => {
    expect(folderLines("  ~/src \n\n/work\n   \n")).toEqual(["~/src", "/work"]);
  });

  it("is no folder for an empty field", () => {
    expect(folderLines("")).toEqual([]);
  });
});
