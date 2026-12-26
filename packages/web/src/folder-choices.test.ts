import { describe, expect, it } from "vitest";
import { aboveTyped, type FolderPlace, folderChoices, goingInto } from "./folder-choices.ts";

const worked = (cwd: string, started: number) => ({
  cwd,
  workspace: cwd,
  worktree: cwd,
  started,
});
const HERE: FolderPlace = {
  sessions: [worked("/Users/me/src/api", 1), worked("/Users/me/src/web", 2)],
  roots: ["/Users/me/src"],
  folders: ["/Users/me/src/notes"],
  repositories: ["/Users/me/ghq/github.com/o/api", "/Users/me/src/web"],
  home: "/Users/me",
};
const LISTED = {
  folder: "/Users/me/src",
  entries: [
    { name: "api", directory: true },
    { name: ".apart", directory: true },
    { name: "a.md", directory: false },
    { name: "web", directory: true },
  ],
};
const shown = (typed: string, listed?: typeof LISTED) =>
  folderChoices(HERE, typed, listed).map(({ folder, kind }) => [folder, kind]);

describe("the folders to choose from", () => {
  it("are those worked in, the latest first, then every other known one, each once", () => {
    expect(shown("")).toEqual([
      ["/Users/me/src/web", "Recent"],
      ["/Users/me/src/api", "Recent"],
      ["/Users/me/src", "Folder"],
      ["/Users/me/src/notes", "Folder"],
      ["/Users/me/ghq/github.com/o/api", "Repository"],
    ]);
  });

  it("are narrowed by words, in the name or where it is", () => {
    expect(shown("api github")).toEqual([["/Users/me/ghq/github.com/o/api", "Repository"]]);
    expect(shown("API").map(([folder]) => folder)).toEqual([
      "/Users/me/src/api",
      "/Users/me/ghq/github.com/o/api",
    ]);
  });

  it("are a path's own folder first and the folders in it, never its files", () => {
    expect(shown("~/src/", LISTED)).toEqual([
      ["/Users/me/src", "This folder"],
      ["/Users/me/src/api", "Recent"],
      ["/Users/me/src/web", "Recent"],
      ["/Users/me/src/notes", "Folder"],
    ]);
  });

  it("tell the folder a path leads to through others as the one it is", () => {
    expect(shown("~/src/api/../", LISTED)[0]).toEqual(["/Users/me/src", "This folder"]);
  });

  it("are what a path begins to name, hidden ones only after a dot", () => {
    expect(shown("~/src/a", LISTED)).toEqual([["/Users/me/src/api", "Recent"]]);
    expect(shown("~/src/.", LISTED)).toEqual([["/Users/me/src/.apart", "Folder"]]);
  });
});

describe("walking the folders", () => {
  it("goes into a folder by its path from home", () => {
    expect(goingInto("/Users/me/src/api", "/Users/me")).toBe("~/src/api/");
    expect(goingInto("/work", "/Users/me")).toBe("/work/");
    expect(goingInto("/", "/Users/me")).toBe("/");
    expect(goingInto("/Users/me", "/Users/me")).toBe("~/");
  });

  it("goes up to the folder above the one typed, and out of home", () => {
    expect(aboveTyped("~/src/api/", "/Users/me")).toBe("/Users/me/src");
    expect(aboveTyped("~/src/ap", "/Users/me")).toBe("/Users/me/src");
    expect(aboveTyped("~/", "/Users/me")).toBe("/Users");
    expect(aboveTyped("/work", null)).toBe("/");
  });

  it("goes up from where the machine says the path leads, not from how it is written", () => {
    const listed = { folder: "/Users/me" };
    expect(aboveTyped("~/src/../", "/Users/me", listed)).toBe("/Users");
    expect(aboveTyped("~/src/../a", "/Users/me", listed)).toBe("/Users/me");
  });

  it("goes nowhere above the root, from words, or from a home not known yet", () => {
    expect(aboveTyped("/", "/Users/me")).toBeNull();
    expect(aboveTyped("api", "/Users/me")).toBeNull();
    expect(aboveTyped("~/src/", null)).toBeNull();
  });
});
