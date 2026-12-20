import { describe, expect, it } from "vitest";

import {
  answers,
  back,
  changeName,
  commitMarks,
  inHistory,
  landedAt,
  markClass,
} from "./changes.ts";
import type { Commit, Look, Repository } from "./work.ts";

const change = { status: " M", path: "a.rs" };

describe("going back in the repository view", () => {
  it("goes from a diff to the files it was opened from", () => {
    expect(back({ at: "diff", change })).toEqual({ at: "files" });
    expect(back({ at: "diff", rev: "x", change })).toEqual({ at: "files", rev: "x" });
  });

  it("goes from a revision's files to the history", () => {
    expect(back({ at: "files", rev: "x" })).toEqual({ at: "log" });
  });

  it("goes nowhere from what is being worked on or the history", () => {
    expect(back({ at: "files" })).toBeUndefined();
    expect(back({ at: "log" })).toBeUndefined();
  });
});

describe("where a look is", () => {
  it("is in the history at the log and at a revision, not at what is being worked on", () => {
    expect(inHistory({ at: "log" })).toBe(true);
    expect(inHistory({ at: "files", rev: "x" })).toBe(true);
    expect(inHistory({ at: "diff", rev: "x", change })).toBe(true);
    expect(inHistory({ at: "files" })).toBe(false);
    expect(inHistory({ at: "diff", change })).toBe(false);
  });
});

describe("whether a repository read answers what is looked at", () => {
  const read = (path: string, look: Look): Repository => ({
    path,
    look,
    shown: { state: "none" },
  });

  it("answers the same look at the same path", () => {
    const look: Look = { at: "diff", rev: "x", change };
    expect(answers(read("/a", look), "/a", { at: "diff", rev: "x", change })).toBe(true);
  });

  it("does not answer another file, revision or path", () => {
    const look: Look = { at: "diff", change };
    expect(
      answers(read("/a", look), "/a", { at: "diff", change: { ...change, path: "b.rs" } }),
    ).toBe(false);
    expect(answers(read("/a", { at: "files" }), "/a", { at: "files", rev: "x" })).toBe(false);
    expect(answers(read("/a", look), "/b", look)).toBe(false);
    expect(answers(undefined, "/a", look)).toBe(false);
  });
});

describe("naming a change", () => {
  it("names a rename by where it came from", () => {
    expect(changeName({ status: "R", path: "new.rs", from: "old.rs" })).toBe("old.rs → new.rs");
    expect(changeName(change)).toBe("a.rs");
  });
});

describe("the marks of a commit", () => {
  const commit: Commit = {
    id: "x",
    short: "x",
    subject: "",
    when: "now",
    node: "n",
    parents: [],
    current: false,
    empty: false,
    conflict: false,
  };

  it("marks what is being worked on, conflicts, emptiness and bookmarks", () => {
    expect(commitMarks(commit)).toEqual([]);
    expect(
      commitMarks({ ...commit, current: true, conflict: true, empty: true, bookmarks: ["main"] }),
    ).toEqual(["@", "conflict", "empty", "main"]);
  });
});

describe("markClass", () => {
  it("colours the current revision, a conflict and a bookmark each their own way", () => {
    expect(["@", "conflict", "empty", "main"].map(markClass)).toEqual([
      "current",
      "conflict",
      "",
      "bookmark",
    ]);
  });
});

describe("where a history reaches what the trunk already held", () => {
  const commit = (id: string, landed?: boolean): Commit => ({
    id,
    short: id,
    subject: "",
    when: "now",
    node: id,
    parents: [],
    current: false,
    empty: false,
    conflict: false,
    ...(landed === undefined ? {} : { landed }),
  });

  it("is at the first commit the trunk held, after the worktree's own", () => {
    expect(landedAt([commit("a"), commit("b"), commit("c", true), commit("d", true)])).toBe(2);
  });

  it("is nowhere when every commit is of one kind", () => {
    expect(landedAt([commit("a"), commit("b")])).toBeUndefined();
    expect(landedAt([commit("a", true), commit("b", true)])).toBeUndefined();
    expect(landedAt([])).toBeUndefined();
  });
});
