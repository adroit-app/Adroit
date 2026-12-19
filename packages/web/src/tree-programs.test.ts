import { describe, expect, test } from "vitest";
import type { Terminal } from "./terminals.ts";
import { listedPrograms } from "./tree-programs.ts";

const SHELL: Terminal = {
  id: "t1",
  cwd: "/w/app",
  title: "zsh",
  running: true,
  rows: 24,
  cols: 80,
};

describe("the programs the tree lists", () => {
  const worktrees = [
    { workspace: "/w/app", worktree: "/w/app" },
    { workspace: "/w/app", worktree: "/w/app/trees/fix" },
  ];

  test("an editor of another machine's file is listed there and shown where it runs", () => {
    const editor = {
      ...SHELL,
      id: "t2",
      cwd: "/state/edits/x/file",
      editing: { editor: "Helix", machine: "far", path: "/w/app/trees/fix/src/cart.ts" },
    };
    const listed = listedPrograms(
      [
        { key: "home", terminals: [SHELL, editor], worktrees: [] },
        { key: "far", terminals: [], worktrees },
      ],
      [],
    );
    expect(listed.get("home")?.map((one) => one.id)).toEqual(["t1"]);
    expect(listed.get("far")).toMatchObject([
      {
        id: "t2",
        title: "cart.ts",
        editor: "Helix",
        cwd: "/w/app/trees/fix/src",
        workspace: "/w/app",
        worktree: "/w/app/trees/fix",
        resource: { kind: "terminal", machine: "home", id: "t2" },
      },
    ]);
  });

  test("one of a machine the window no longer lists stays where it runs", () => {
    const editing = { editor: "Helix", machine: "gone", path: "/w/a.ts" };
    const listed = listedPrograms(
      [{ key: "home", terminals: [{ ...SHELL, editing }], worktrees: [] }],
      [],
    );
    expect(listed.get("home")).toHaveLength(1);
  });

  test("a file open in Adroit's own editor is listed in its worktree, or its folder", () => {
    const listed = listedPrograms(
      [{ key: "home", terminals: [], worktrees }],
      [
        { machine: "home", path: "/w/app/README.md" },
        { machine: "home", path: "/etc/hosts" },
      ],
    );
    expect(listed.get("home")).toMatchObject([
      { title: "README.md", editor: "Monaco", worktree: "/w/app" },
      { title: "hosts", editor: "Monaco", workspace: "/etc" },
    ]);
  });
});
