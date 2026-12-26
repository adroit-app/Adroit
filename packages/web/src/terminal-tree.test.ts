import { describe, expect, it } from "vitest";
import type { Session } from "./sessions.ts";
import type { Terminal } from "./terminals.ts";
import { treeRows } from "./tree-rows.ts";

const NOW = 0;

const terminal: Terminal = {
  id: "term",
  title: "Neovim",
  cwd: "/elsewhere",
  workspace: "/repo",
  worktree: "/repo/topic",
  rows: 24,
  cols: 80,
  running: true,
};
function session(overrides: Partial<Session>): Session {
  return {
    id: "s",
    cwd: "/repo",
    workspace: "/repo",
    worktree: "/repo",
    agent: "claude",
    started: 0,
    running: true,
    waiting: false,
    ...overrides,
  };
}
/** What the user folded, by the keys of its rows. */
const folded = (...keys: string[]) => new Map(keys.map((key) => [key, false]));

describe("terminals in the work tree", () => {
  it("keeps an origin worktree visible even without sessions and despite a new cwd", () => {
    const rows = treeRows([], { machine: "Local", filter: "", now: NOW, terminals: [terminal] });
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
  it("lists a terminal under its session, with every other of the workspace, and in the session's worktree", () => {
    const rows = treeRows(
      [
        session({ id: "main", code: "k7f3", started: 2 }),
        session({ id: "fix", code: "m2pq", started: 1, worktree: "/repo/fix", cwd: "/repo/fix" }),
      ],
      {
        machine: "Local",
        now: NOW,
        filter: "",
        terminals: [
          { ...terminal, id: "of-main", session: "k7f3" },
          { ...terminal, id: "of-fix", session: "m2pq", worktree: "/repo", cwd: "/repo" },
          { ...terminal, id: "by-hand", worktree: "/repo/fix" },
        ],
        turned: new Map([["worktree:/repo/fix", true]]),
      },
    );
    expect(rows.map((row) => "  ".repeat(row.depth) + ("id" in row ? row.id : row.name))).toEqual([
      "Local",
      "  repo",
      "    Sessions",
      "      main",
      "        Terminals",
      "          of-main",
      "      fix",
      "        Terminals",
      "          of-fix",
      "    Terminals",
      "      of-main",
      "      of-fix",
      "      by-hand",
      "    Worktrees",
      "      fix",
      "        Sessions",
      "          fix",
      "            Terminals",
      "              of-fix",
      "        Terminals",
      "          of-fix",
      "          by-hand",
    ]);
    expect(rows.find((row) => row.kind === "group" && row.session === "m2pq")).toMatchObject({
      startTerminal: "/repo/fix",
    });
  });
  it("lists a conversation's terminals under its latest session and in its workspace, whatever is folded", () => {
    const under = (turned: ReadonlyMap<string, boolean>) => {
      const rows = treeRows(
        [
          session({ id: "old", code: "k7f3", started: 1 }),
          session({ id: "new", code: "k7f3", started: 2, worktree: "/repo/fix", cwd: "/repo/fix" }),
        ],
        {
          machine: "Local",
          now: NOW,
          filter: "",
          terminals: [{ ...terminal, session: "k7f3" }],
          turned,
        },
      );
      return rows.flatMap((row) =>
        row.kind === "session" || row.kind === "terminal"
          ? [row.id]
          : row.kind === "group" && row.session
            ? [row.startTerminal]
            : [],
      );
    };
    expect(under(folded())).toEqual(["new", "/repo/fix", "term", "old", "term"]);
    expect(under(folded("sessions:/repo"))).toEqual(["term"]);
    expect(under(folded("terminals:/repo"))).toEqual(["new", "/repo/fix", "term", "old"]);
  });
  it("keeps a workspace without sessions whose terminal is listed under another's session", () => {
    const rows = treeRows([session({ code: "k7f3" })], {
      machine: "Local",
      now: NOW,
      filter: "",
      folders: [{ path: "/left", workspace: "/left", agent: "claude", started: 1 }],
      terminals: [{ ...terminal, session: "k7f3", workspace: "/left", worktree: "/left" }],
    });
    expect(
      rows.flatMap((row) => (row.kind === "workspace" ? [[row.path, row.left ?? false]] : [])),
    ).toEqual([
      ["/repo", false],
      ["/left", true],
    ]);
  });
  it("finds a terminal by what it was opened for and by the program in front", () => {
    const found = (filter: string) =>
      treeRows([], {
        machine: "Local",
        now: NOW,
        filter,
        terminals: [{ ...terminal, worktree: "/repo", name: "Watch the tests", program: "cargo" }],
      }).flatMap((row) => (row.kind === "terminal" ? [row.name] : []));
    expect(found("watch")).toEqual(["Watch the tests"]);
    expect(found("cargo")).toEqual(["Watch the tests"]);
    expect(found("nothing like it")).toEqual([]);
  });
  it("lists a terminal by its folder once the session it was opened from is gone", () => {
    const rows = treeRows([], {
      machine: "Local",
      now: NOW,
      filter: "",
      terminals: [{ ...terminal, session: "gone" }],
    });
    expect(rows.find((row) => row.kind === "worktree")).toMatchObject({ path: "/repo/topic" });
    expect(rows.find((row) => row.kind === "terminal")).toMatchObject({ id: "term" });
  });
  it("keeps a terminal and its session together when the filter finds either", () => {
    const of = (filter: string) =>
      treeRows(
        [session({ id: "s", code: "k7f3", title: "Login" }), session({ id: "other", title: "x" })],
        {
          machine: "Local",
          now: NOW,
          filter,
          terminals: [{ ...terminal, session: "k7f3", worktree: "/repo", cwd: "/repo" }],
        },
      ).flatMap((row) => ("id" in row ? [row.id] : []));
    expect(of("neovim")).toEqual(["s", "term", "term"]);
    expect(of("login")).toEqual(["s", "term", "term"]);
  });
  it("folds the terminals independently of sessions and expands matching filters", () => {
    const options = {
      machine: "Local",
      now: NOW,
      terminals: [terminal],
      turned: folded("terminals:/repo"),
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
  it("lists editors apart from terminals, in a folder and under a session", () => {
    const editor = { ...terminal, id: "ed", title: "main.rs", editor: "Helix" };
    const rows = treeRows([session({ id: "s", code: "k7f3" })], {
      machine: "Local",
      now: NOW,
      filter: "",
      terminals: [terminal, editor, { ...editor, id: "ed2", session: "k7f3" }],
    });
    const listed = rows.flatMap((row) =>
      row.kind === "terminal" ? [row.id] : row.kind === "group" ? [`${row.name} ${row.count}`] : [],
    );
    expect(listed).toEqual([
      "Sessions 1",
      "Editors 1",
      "ed2",
      "Terminals 1",
      "term",
      "Editors 2",
      "ed",
      "ed2",
      "Worktrees 1",
    ]);
    expect(rows.find((row) => row.kind === "workspace")).toMatchObject({
      running: { terminals: 1, editors: 2 },
      closable: { terminals: ["term"], editors: ["ed", "ed2"] },
    });
  });
  it("names the worktree of what a workspace lists from one", () => {
    const rows = treeRows(
      [session({ id: "main" }), session({ id: "fix", worktree: "/repo/fix" })],
      {
        machine: "Local",
        now: NOW,
        filter: "",
        terminals: [terminal],
      },
    );
    expect(
      rows.flatMap((row) =>
        row.kind === "session" || row.kind === "terminal" ? [[row.id, row.within]] : [],
      ),
    ).toEqual([
      ["main", undefined],
      ["fix", "fix"],
      ["term", "topic"],
    ]);
  });
  it("gives every row a key of its own, wherever a session and its terminals are listed", () => {
    const rows = treeRows([session({ id: "fix", code: "k7f3", worktree: "/repo/fix" })], {
      machine: "Local",
      now: NOW,
      filter: "",
      terminals: [{ ...terminal, session: "k7f3" }],
      turned: new Map([["worktree:/repo/fix", true]]),
    });
    const keys = rows.map((row) => row.key);
    expect(rows.filter((row) => row.kind === "terminal")).toHaveLength(4);
    expect(new Set(keys).size).toBe(keys.length);
  });
  it("hides the editors without hiding the terminals", () => {
    const rows = treeRows([], {
      machine: "Local",
      now: NOW,
      filter: "",
      terminals: [terminal, { ...terminal, id: "ed", editor: "Helix" }],
      hidden: new Set(["editors"]),
    });
    expect(rows.flatMap((row) => (row.kind === "terminal" ? [row.id] : []))).toEqual(["term"]);
  });
  it("keeps terminals with an unknown origin at the machine instead of inventing a workspace", () => {
    const unknown = { ...terminal, workspace: undefined, worktree: undefined };
    const rows = treeRows([], { machine: "Local", filter: "", now: NOW, terminals: [unknown] });
    expect(rows.some((row) => row.kind === "workspace")).toBe(false);
    expect(rows.find((row) => row.kind === "terminal")).toMatchObject({ id: "term" });
  });
});
