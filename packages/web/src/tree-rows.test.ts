import { describe, expect, it } from "vitest";
import type { Session } from "./sessions.ts";
import { sessionCrumbs, standing, treeRows, when } from "./tree-rows.ts";

function session(overrides: Partial<Session>): Session {
  return {
    id: "s",
    cwd: "/src/app",
    workspace: "/src/app",
    worktree: "/src/app",
    agent: "claude",
    started: 0,
    running: false,
    waiting: false,
    ...overrides,
  };
}

describe("treeRows", () => {
  it("puts each workspace's sessions under it, a named worktree's under the worktree", () => {
    const rows = treeRows(
      [
        session({ id: "a", started: 2 }),
        session({
          id: "b",
          started: 1,
          worktree: "/src/app/.claude/worktrees/fix",
          cwd: "/src/app/.claude/worktrees/fix",
        }),
      ],
      "",
    );
    expect(
      rows.map((row) => [row.kind, row.depth, row.kind === "session" ? row.id : row.name]),
    ).toEqual([
      ["workspace", 0, "app"],
      ["session", 1, "a"],
      ["worktree", 1, ".claude/worktrees/fix"],
      ["session", 2, "b"],
    ]);
  });

  it("tells a session waiting on the user from one working, one stopped and one released", () => {
    const rows = treeRows(
      [
        session({ id: "w", started: 3, running: true, waiting: true }),
        session({ id: "r", started: 2, running: true }),
        session({ id: "i", started: 1 }),
        session({ id: "m", started: 0, released: true }),
      ],
      "",
    );
    expect(rows.flatMap((row) => (row.kind === "session" ? [[row.id, row.state]] : []))).toEqual([
      ["w", "wait"],
      ["r", "run"],
      ["i", "idle"],
      ["m", "moved"],
    ]);
  });

  it("names a session by its agent, and the folder it works in when below the worktree", () => {
    const rows = treeRows(
      [
        session({ id: "a", started: 2, agent: "codex" }),
        session({ id: "b", started: 1, cwd: "/src/app/crates/web" }),
      ],
      "",
    );
    expect(rows.flatMap((row) => (row.kind === "session" ? [row.name] : []))).toEqual([
      "Codex",
      "Claude Code · crates/web",
    ]);
  });

  it("keeps only the sessions the filter finds, with the places they are in", () => {
    const rows = treeRows(
      [
        session({
          id: "a",
          started: 2,
          agent: "codex",
          workspace: "/src/api",
          worktree: "/src/api",
          cwd: "/src/api",
        }),
        session({ id: "b", started: 1 }),
      ],
      "CODEX",
    );
    expect(rows.map((row) => (row.kind === "session" ? row.id : row.name))).toEqual(["api", "a"]);
  });

  it("finds a session by the place it is in", () => {
    const rows = treeRows(
      [session({ id: "a" }), session({ id: "b", workspace: "/src/api", worktree: "/src/api" })],
      "api",
    );
    expect(rows.flatMap((row) => (row.kind === "session" ? [row.id] : []))).toEqual(["b"]);
  });
});

describe("standing", () => {
  it("counts the sessions waiting on the user and those working", () => {
    expect(
      standing([
        session({ running: true, waiting: true }),
        session({ running: true }),
        session({ running: true }),
        session({}),
      ]),
    ).toEqual({ waiting: 1, working: 2 });
  });
});

describe("when", () => {
  const now = new Date(2026, 11, 7, 15, 0).getTime();

  it("says the time of a session started today", () => {
    expect(when(new Date(2026, 11, 7, 9, 5).getTime(), now)).toBe("09:05");
  });

  it("says the day of a session started before", () => {
    expect(when(new Date(2026, 11, 5, 23, 59).getTime(), now)).toBe("Dec 5");
  });
});

describe("sessionCrumbs", () => {
  it("say the machine, the workspace, a named worktree and the session", () => {
    const crumbs = sessionCrumbs(
      "mac",
      session({
        worktree: "/src/app/.claude/worktrees/fix",
        cwd: "/src/app/.claude/worktrees/fix",
      }),
    );
    expect(crumbs.map((crumb) => [crumb.icon, crumb.text])).toEqual([
      ["device-desktop", "mac"],
      ["folder", "app"],
      ["git-branch", ".claude/worktrees/fix"],
      ["file-text", "Claude Code"],
    ]);
  });

  it("leave the main worktree unsaid", () => {
    expect(sessionCrumbs("mac", session({})).map((crumb) => crumb.text)).toEqual([
      "mac",
      "app",
      "Claude Code",
    ]);
  });
});
