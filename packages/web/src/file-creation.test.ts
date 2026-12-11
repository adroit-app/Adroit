import { describe, expect, it } from "vitest";
import {
  creationFolder,
  keepCreatedParents,
  parentFolders,
  revealParents,
} from "./file-creation.ts";

describe("creationFolder", () => {
  it("uses the tree root, selected directory or selected file's parent", () => {
    expect(creationFolder("/work")).toBe("/work");
    expect(creationFolder("/work", { path: "/work/docs", directory: true })).toBe("/work/docs");
    expect(creationFolder("/work", { path: "/work/docs/note.md", directory: false })).toBe(
      "/work/docs",
    );
    expect(creationFolder("/", { path: "/note.md", directory: false })).toBe("/");
  });
});

describe("parentFolders", () => {
  it("opens ancestors within the tree to show a newly made entry", () => {
    expect(parentFolders("/work", "/work/docs/new/日本語.md")).toEqual([
      "/work/docs",
      "/work/docs/new",
    ]);
    expect(parentFolders("/", "/docs/note.md")).toEqual(["/docs"]);
    expect(parentFolders("/work", "/work/empty")).toEqual([]);
  });

  it("does not expand a similarly named or unrelated tree", () => {
    expect(parentFolders("/work", "/workspace/note.md")).toEqual([]);
    expect(parentFolders("/work", "/other/note.md")).toEqual([]);
  });
});

describe("revealing a created entry", () => {
  it("keeps newly opened ancestors through stale folder snapshots", () => {
    const opened = revealParents("/work", "/work/new/child.txt", new Set());
    expect(opened).toEqual(new Set(["/work/new"]));
    if (opened === undefined) throw new Error("the fixture has room for a new ancestor");
    expect(
      keepCreatedParents(
        "/work",
        "/work/new/child.txt",
        opened,
        new Map([["/work", { state: "listed", entries: [], truncated: false }]]),
      ),
    ).toEqual(new Set(["/work/new"]));
  });

  it("leaves all existing expansions intact when the folder watch is full", () => {
    const opened = new Set(Array.from({ length: 63 }, (_, i) => `/work/folder-${i}`));
    expect(revealParents("/work", "/work/new/child.txt", opened)).toBeUndefined();
    expect(opened.size).toBe(63);
    expect(revealParents("/work", "/work/leaf.txt", opened)).toEqual(opened);
  });
});
