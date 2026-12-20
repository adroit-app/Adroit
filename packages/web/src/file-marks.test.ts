import { describe, expect, it } from "vitest";
import { changeAt, changeMarks } from "./file-marks.ts";
import type { Repository } from "./work.ts";

const read = (changes: { status: string; path: string }[], root = "/w"): Repository => ({
  path: "/w",
  look: { at: "files" },
  root,
  vcs: "git",
  shown: { state: "files", changes },
});

describe("changeMarks", () => {
  it("marks each changed file with its letter and each folder holding one with a dot", () => {
    const marks = changeMarks(
      "/w",
      read([
        { status: " M", path: "docs/guide/日本語.md" },
        { status: "A ", path: "new.md" },
        { status: "??", path: "notes/" },
        { status: "MM", path: "both.md" },
        { status: "D ", path: "gone.md" },
      ]),
    );
    expect(Object.fromEntries(marks)).toEqual({
      "/w/docs/guide/日本語.md": "M",
      "/w/docs/guide": "•",
      "/w/docs": "•",
      "/w/new.md": "A",
      "/w/notes": "?",
      "/w/both.md": "M",
      "/w/gone.md": "D",
    });
  });

  it("takes jj's single letter as it is", () => {
    const marks = changeMarks("/w", { ...read([{ status: "A", path: "a.md" }]), vcs: "jj" });
    expect(marks.get("/w/a.md")).toBe("A");
  });

  it("marks only what lies in the tree, from a tree inside the worktree", () => {
    const marks = changeMarks(
      "/w/docs",
      read([
        { status: " M", path: "docs/a.md" },
        { status: " M", path: "src/b.ts" },
      ]),
    );
    expect(Object.fromEntries(marks)).toEqual({ "/w/docs/a.md": "M" });
  });

  it("marks nothing for a revision, a diff, or no repository", () => {
    expect(
      changeMarks("/w", { ...read([{ status: "M", path: "a" }]), look: { at: "files", rev: "x" } })
        .size,
    ).toBe(0);
    expect(changeMarks("/w", undefined).size).toBe(0);
    expect(
      changeMarks("/w", { path: "/w", look: { at: "files" }, shown: { state: "none" } }).size,
    ).toBe(0);
  });
});

describe("changeAt", () => {
  it("is the change of the file named, as its repository names it", () => {
    const change = { status: " M", path: "docs/日本語.md" };
    expect(changeAt("/w/docs/日本語.md", read([change]))).toEqual(change);
    expect(changeAt("/a", read([{ status: "M", path: "a" }], "/"))?.path).toBe("a");
  });

  it("is nothing for a file unchanged, a directory holding a change, or another repository", () => {
    const changes = [{ status: " M", path: "docs/a.md" }];
    expect(changeAt("/w/b.md", read(changes))).toBeUndefined();
    expect(changeAt("/w/docs", read(changes))).toBeUndefined();
    expect(changeAt("/w/docs/a.md", read(changes, "/other"))).toBeUndefined();
    expect(changeAt("/w/docs/a.md", undefined)).toBeUndefined();
  });
});
