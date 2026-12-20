import { describe, expect, it } from "vitest";
import { onlySection, sectionsOf, unplaced } from "./added-sections.ts";
import type { Added, Contribution } from "./work.ts";

const details = (id: string): Contribution => ({
  kind: "details",
  id,
  title: id,
  view: { as: "text", text: id },
});
const refresh: Contribution = { kind: "command", id: "refresh" };
const meter: Contribution = { kind: "status", id: "open", text: "3" };
const added = (extension: string, ...contributions: Contribution[]): Added => ({
  extension,
  subject: { kind: "worktree", path: "/w" },
  contributions,
});
const github = added("adroit.github", meter, refresh, details("pulls"), details("issues"));
const disk = added("me.disk", meter);

describe("sectionsOf", () => {
  it("names each section by its extension", () => {
    expect(sectionsOf([github, disk])).toEqual([
      "extension:adroit.github/pulls",
      "extension:adroit.github/issues",
    ]);
  });
});

describe("onlySection", () => {
  it("is the section alone, with the commands of its extension", () => {
    expect(onlySection([github, disk], "extension:adroit.github/issues")).toEqual([
      added("adroit.github", refresh, details("issues")),
    ]);
  });

  it("is nothing while the extension adds no such section, whatever it offers", () => {
    expect(onlySection([github, disk], "extension:adroit.github/branch")).toEqual([]);
    expect(onlySection([], "extension:adroit.github/pulls")).toEqual([]);
  });
});

describe("unplaced", () => {
  it("is what an extension with no section placed adds", () => {
    expect(unplaced([github, disk], ["status", "extension:adroit.github/pulls"])).toEqual([disk]);
    expect(unplaced([github, disk, added("me.empty")], ["status"])).toEqual([github, disk]);
  });
});
