import { describe, expect, it } from "vitest";
import { rowEntries } from "./row-menu.ts";

describe("what a tree row's menu offers", () => {
  it("opens, renames, copies and stops a session", () => {
    expect(rowEntries({ kind: "session", name: "Fix the bug", buttons: [] })).toEqual([
      { label: "Open", open: true },
      { label: "Rename", action: "session.rename" },
      { label: "Copy name", copy: "Fix the bug" },
      { label: "Stop", action: "session.stop" },
    ]);
  });

  it("opens and copies a terminal", () => {
    expect(rowEntries({ kind: "terminal", name: "zsh", buttons: [] })).toEqual([
      { label: "Open", open: true },
      { label: "Copy name", copy: "zsh" },
    ]);
  });

  it("folds a folder, offers its own buttons and copies its path", () => {
    expect(
      rowEntries({
        kind: "worktree",
        name: "main",
        path: "/w/app",
        open: true,
        buttons: ["Start a session here"],
      }),
    ).toEqual([
      { label: "Fold", fold: true },
      { label: "Start a session here", button: "Start a session here" },
      { label: "Copy path", copy: "/w/app" },
    ]);
  });

  it("unfolds what is folded, and copies no path it does not have", () => {
    expect(
      rowEntries({
        kind: "environment",
        name: "linux",
        open: false,
        buttons: ["Rename this machine"],
      }),
    ).toEqual([
      { label: "Unfold", fold: true },
      { label: "Rename this machine", button: "Rename this machine" },
    ]);
  });
});

describe("a folder of the machine the app runs on", () => {
  it("is revealed in the system's file manager, named as the system names it", () => {
    expect(
      rowEntries({
        kind: "worktree",
        name: "main",
        path: "/w/app",
        open: false,
        buttons: [],
        reveal: "Reveal in Finder",
      }),
    ).toEqual([
      { label: "Unfold", fold: true },
      { label: "Copy path", copy: "/w/app" },
      { label: "Reveal in Finder", reveal: "/w/app" },
    ]);
  });
});
