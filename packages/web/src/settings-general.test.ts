import { describe, expect, it } from "vitest";
import { folderLines, offersServing, scratchByDefault } from "./settings-general.ts";

describe("folderLines", () => {
  it("reads one folder a line, blank lines and the space around each left out", () => {
    expect(folderLines("  ~/src \n\n/work\n   \n")).toEqual(["~/src", "/work"]);
  });

  it("is no folder for an empty field", () => {
    expect(folderLines("")).toEqual([]);
  });
});

it("offers an environment its own scratch folder, and the default one the machine's", () => {
  expect(scratchByDefault()).toBe("~/.local/share/adroit-next/scratch");
  expect(scratchByDefault("default")).toBe("~/.local/share/adroit-next/scratch");
  expect(scratchByDefault("work")).toBe("~/.local/share/adroit-next/environments/work/scratch");
});

it("offers serving the page and announcing the machine only where the machine reads them, in its default environment", () => {
  expect([offersServing(), offersServing("default"), offersServing("work")]).toEqual([
    true,
    true,
    false,
  ]);
});
