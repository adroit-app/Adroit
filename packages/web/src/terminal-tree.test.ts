import { describe, expect, it } from "vitest";
import type { Terminal } from "./terminals.ts";
import { treeRows } from "./tree-rows.ts";

const terminal: Terminal = {
  id: "term",
  title: "Neovim",
  cwd: "file:///elsewhere",
  workspace: "/repo",
  worktree: "/repo/topic",
  rows: 24,
  cols: 80,
  running: true,
};
describe("terminals in the work tree", () => {
  it("keeps an origin worktree visible even without sessions and despite a new cwd", () => {
    const rows = treeRows([], { machine: "Local", filter: "", terminals: [terminal] });
    expect(rows.find((row) => row.kind === "workspace")).toMatchObject({ path: "/repo" });
    expect(rows.find((row) => row.kind === "worktree")).toMatchObject({
      path: "/repo/topic",
      vacant: false,
    });
    expect(rows.find((row) => row.kind === "terminal")).toMatchObject({
      id: "term",
      name: "Neovim",
    });
    expect(rows.some((row) => row.kind === "workspace" && row.path === "/elsewhere")).toBe(false);
  });
  it("folds the terminals independently of sessions and expands matching filters", () => {
    const options = {
      machine: "Local",
      terminals: [terminal],
      turned: new Set(["terminals:/repo"]),
    };
    expect(treeRows([], { ...options, filter: "" }).some((row) => row.kind === "terminal")).toBe(
      false,
    );
    expect(
      treeRows([], { ...options, filter: "neovim" }).some((row) => row.kind === "terminal"),
    ).toBe(true);
    expect(
      treeRows([], { ...options, filter: "missing" }).some((row) => row.kind === "terminal"),
    ).toBe(false);
  });
  it("keeps terminals with an unknown origin at the machine instead of inventing a workspace", () => {
    const unknown = { ...terminal, workspace: undefined, worktree: undefined };
    const rows = treeRows([], { machine: "Local", filter: "", terminals: [unknown] });
    expect(rows.some((row) => row.kind === "workspace")).toBe(false);
    expect(rows.find((row) => row.kind === "terminal")).toMatchObject({ id: "term" });
  });
});
