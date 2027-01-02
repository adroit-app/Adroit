import { describe, expect, it } from "vitest";
import { rememberAgentLabels, type Session } from "./sessions.ts";
import type { Terminal } from "./terminals.ts";
import {
  headingNote,
  listRows,
  machineName,
  managerOf,
  needing,
  sessionCrumbs,
  sessionName,
  sessionState,
  standing,
  type TreeRow,
  treeRows,
  when,
  windowName,
} from "./tree-rows.ts";

// The machine names its agents; the page calls each by the name it gives.
rememberAgentLabels({
  op: "agents",
  agents: ["claude", "codex"],
  labels: { claude: "Claude Code", codex: "Codex" },
});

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

/** Each row as `depth kind name`, for a tree read at a glance. */
function outline(rows: readonly TreeRow[]): string[] {
  return rows.map((row) => {
    const name = row.kind === "session" ? row.id : row.name;
    const open = "open" in row ? (row.open ? " -" : " +") : "";
    const count = row.kind === "group" ? ` (${row.count})` : "";
    return `${"  ".repeat(row.depth)}${row.kind} ${name}${count}${open}`;
  });
}

// A Thursday, at noon.
const NOW = new Date(2026, 10, 19, 12).getTime();

const FIX = "/src/app/.claude/worktrees/fix";

/** What the user folded, by the keys of its rows. */
const folded = (...keys: string[]) => new Map(keys.map((key) => [key, false]));

describe("treeRows", () => {
  it("shows a conversation stopped and continued once", () => {
    const rows = treeRows(
      [
        session({ id: "continued", code: "k5m6", started: 2, running: true }),
        session({ id: "stopped", code: "k5m6", started: 1 }),
      ],
      { machine: "here", filter: "", now: NOW },
    );
    expect(rows.flatMap((row) => (row.kind === "session" ? [row.id] : []))).toEqual(["continued"]);
  });

  it("tells what can be done to each session: put to sleep, closed or deleted", () => {
    const rows = treeRows(
      [
        session({ id: "on", running: true, state: "idle" }),
        session({ id: "asleep", state: "sleeping" }),
        session({ id: "interrupted", state: "suspended" }),
        session({ id: "failed", state: "failed" }),
        session({ id: "closed", state: "stopped", closed: NOW }),
      ],
      { machine: "mac", filter: "", now: NOW, turned: new Map([["archive", true]]) },
    );
    expect(
      Object.fromEntries(
        rows.flatMap((row) => (row.kind === "session" ? [[row.id, row.stage]] : [])),
      ),
    ).toEqual({
      on: "running",
      asleep: "resting",
      interrupted: "resting",
      failed: "resting",
      closed: "closed",
    });
  });

  describe("the archive", () => {
    const DAY = 86_400_000;
    const closed = (id: string, daysAgo: number, more: Partial<Session> = {}) =>
      session({ id, state: "stopped", closed: NOW - daysAgo * DAY, ...more });
    const archive = (
      sessions: Session[],
      more: Partial<Parameters<typeof treeRows>[1]> = {},
    ): TreeRow[] => {
      const rows = treeRows(sessions, {
        machine: "mac",
        filter: "",
        now: NOW,
        turned: new Map([["archive", true]]),
        ...more,
      });
      const at = rows.findIndex((row) => row.kind === "archive");
      return at === -1 ? [] : rows.slice(at);
    };

    it("lists the closed sessions of every workspace below all of them, by when each was closed", () => {
      const sessions = [
        closed("today", 0, { workspace: "/src/b", worktree: "/src/b" }),
        closed("yesterday", 1, { worktree: FIX }),
        closed("last week", 7),
        closed("long ago", 400),
        session({ id: "on", running: true }),
      ];
      const rows = treeRows(sessions, {
        machine: "mac",
        filter: "",
        now: NOW,
        scratch: "/data/scratch",
        turned: new Map([["archive", true]]),
      });
      expect(outline(rows)).toEqual([
        "environment mac -",
        "  workspace app -",
        "    group Sessions (1) -",
        "      session on",
        "  workspace Scratch +",
        "  archive Archived -",
        "    archive Today -",
        "      session today",
        "    archive Yesterday -",
        "      session yesterday",
        "    archive Last week +",
        "    archive 2025 +",
      ]);
    });

    it("says where each worked", () => {
      const root = "/data/scratch";
      const rows = archive([
        closed("a", 0),
        closed("s", 0, {
          cwd: `${root}/x`,
          scratch: { root, directory: `${root}/x`, temporary: false },
        }),
      ]);
      expect(rows.flatMap((row) => (row.kind === "session" ? [row.from] : []))).toEqual([
        { name: "app", path: "/src/app" },
        { name: "Scratch", path: `${root}/x` },
      ]);
    });

    it("starts folded, and stays so when everything is opened", () => {
      const [head, ...rest] = archive([closed("a", 0)], { turned: new Map(), unfolded: true });
      expect(head).toMatchObject({ name: "Archived", open: false, ids: ["a"] });
      expect(rest).toEqual([]);
    });

    it("opens on what the filter finds, and names no other", () => {
      const rows = archive([closed("found", 400, { title: "Fix the cart" }), closed("other", 0)], {
        filter: "cart",
        turned: new Map(),
      });
      expect(outline(rows)).toEqual([
        "  archive Archived -",
        "    archive 2025 -",
        "      session found",
      ]);
      expect(rows[0]).toMatchObject({ ids: ["found"] });
    });

    it("names the sessions of each period, the last closed first whenever they started", () => {
      const rows = archive([
        closed("early", 0, { started: NOW - 1000, closed: NOW - 100 }),
        closed("late", 0, { started: NOW - 2000, closed: NOW - 50 }),
        closed("before", 1),
      ]);
      const ids = (name: string) =>
        rows.flatMap((row) => (row.kind === "archive" && row.name === name ? row.ids : []));
      expect(ids("Archived")).toEqual(["late", "early", "before"]);
      expect(ids("Today")).toEqual(["late", "early"]);
      expect(ids("Yesterday")).toEqual(["before"]);
    });

    it("holds a conversation once, by its latest, and not at all while it goes on", () => {
      const rows = archive([
        closed("earlier", 3, { code: "k5m6", started: 1 }),
        closed("latest", 0, { code: "k5m6", started: 2 }),
        closed("before", 3, { code: "m2pq", started: 1 }),
        session({ id: "goes on", code: "m2pq", state: "idle", running: true, started: 2 }),
      ]);
      expect(rows[0]).toMatchObject({ ids: ["latest"] });
    });

    it("holds a temporary scratch session, and one that went on elsewhere", () => {
      const root = "/data/scratch";
      const rows = archive([
        closed("task", 0, { scratch: { root, directory: "/tmp/task", temporary: true } }),
        session({ id: "moved", state: "released", closed: NOW - DAY }),
      ]);
      expect(rows[0]).toMatchObject({ ids: ["task", "moved"] });
    });

    it("takes one from a server that does not say when it was closed by when it started", () => {
      const rows = archive([session({ id: "old", state: "stopped", started: NOW - DAY })]);
      expect(rows[1]).toMatchObject({ name: "Yesterday", ids: ["old"] });
    });

    it("goes with the sessions when those are hidden, and is not there with none closed", () => {
      expect(archive([closed("a", 0)], { hidden: new Set(["sessions"]) })).toEqual([]);
      expect(archive([session({ id: "on", running: true })])).toEqual([]);
    });

    it("leaves a workspace with only closed sessions free to be taken out of the tree", () => {
      const rows = treeRows([closed("a", 0)], {
        machine: "mac",
        filter: "",
        now: NOW,
        folders: [{ path: "/src/app", workspace: "/src/app", agent: "claude", started: 1 }],
      });
      expect(rows.find((row) => row.kind === "workspace")).toMatchObject({
        path: "/src/app",
        left: true,
      });
    });

    it("leaves a terminal opened from a closed session listed by its folder", () => {
      const rows = treeRows([closed("a", 0, { code: "k7f3" })], {
        machine: "mac",
        filter: "",
        now: NOW,
        terminals: [
          {
            id: "t",
            cwd: "/src/app",
            workspace: "/src/app",
            worktree: "/src/app",
            title: null,
            running: true,
            cols: 80,
            rows: 24,
            session: "k7f3",
          },
        ],
      });
      expect(rows.find((row) => row.kind === "terminal")).toMatchObject({ id: "t", depth: 3 });
    });
  });

  it("closes with a workspace what failed or was interrupted too, but counts it as open no more", () => {
    const rows = treeRows(
      [
        session({ id: "on", running: true, state: "idle" }),
        session({ id: "asleep", state: "sleeping" }),
        session({ id: "failed", state: "failed" }),
        session({ id: "interrupted", state: "suspended" }),
        session({ id: "closed", state: "stopped" }),
      ],
      { machine: "mac", filter: "", now: NOW },
    );
    const workspace = rows.find((row) => row.kind === "workspace");
    expect(workspace?.closable.sessions.sort()).toEqual(["asleep", "failed", "interrupted", "on"]);
    expect(workspace?.running.sessions).toBe(2);
  });

  it("counts what runs under a heading as its workspace does", () => {
    const terminal = {
      cwd: "/src/app",
      workspace: "/src/app",
      worktree: "/src/app",
      title: null,
      cols: 80,
      rows: 24,
    };
    const rows = treeRows(
      [
        session({ id: "on", code: "k7f3", running: true }),
        session({ id: "asleep", state: "sleeping" }),
        session({ id: "ended", state: "failed" }),
        session({ id: "fixing", worktree: "/src/app/fix", running: true }),
      ],
      {
        machine: "mac",
        filter: "",
        now: NOW,
        terminals: [
          { ...terminal, id: "t", running: true },
          { ...terminal, id: "e", running: true, editor: "Helix", session: "k7f3" },
          { ...terminal, id: "over", running: false },
        ],
      },
    );
    expect(rows.find((row) => row.kind === "workspace")).toMatchObject({
      running: { sessions: 3, terminals: 1, editors: 1 },
    });
    expect(rows.filter((row) => row.kind === "group")).toMatchObject([
      { name: "Sessions", count: 4, running: { sessions: 3, terminals: 0, editors: 1 } },
      { name: "Editors", depth: 4, running: { sessions: 0, terminals: 0, editors: 1 } },
      { name: "Terminals", count: 2, running: { sessions: 0, terminals: 1, editors: 0 } },
      { name: "Editors", depth: 2, running: { sessions: 0, terminals: 0, editors: 1 } },
      { name: "Worktrees", count: 1, running: { sessions: 1, terminals: 0, editors: 0 } },
    ]);
  });

  it("keeps a scratch repository's outside linked worktree in its own project group", () => {
    const root = "/data/scratch";
    const inside = session({
      id: "inside",
      cwd: root,
      workspace: root,
      worktree: root,
      running: true,
      scratch: { root, directory: root, temporary: false },
    });
    const outside = session({
      id: "outside",
      cwd: "/work/fix",
      workspace: root,
      worktree: "/work/fix",
      running: true,
    });
    const rows = treeRows([inside, outside], {
      machine: "mac",
      filter: "",
      now: NOW,
      terminals: [
        {
          id: "inner-term",
          cwd: root,
          workspace: root,
          worktree: root,
          title: null,
          running: true,
          cols: 80,
          rows: 24,
          scratch: { root, directory: root, temporary: false },
        },
        {
          id: "outer-term",
          cwd: "/work/fix",
          workspace: root,
          worktree: "/work/fix",
          title: null,
          running: true,
          cols: 80,
          rows: 24,
        },
      ],
    });
    expect(rows.filter((row) => row.kind === "workspace").map((row) => row.key)).toEqual([
      `workspace:${root}`,
      `workspace:scratch:${root}`,
    ]);
    const scratchAt = rows.findIndex((row) => row.kind === "workspace" && row.scratch);
    expect(
      rows
        .slice(0, scratchAt)
        .filter((row) => row.kind === "session")
        .map((row) => row.id),
    ).toEqual(["outside"]);
    expect(
      rows
        .slice(scratchAt)
        .filter((row) => row.kind === "session")
        .map((row) => row.id),
    ).toEqual(["inside"]);
    expect(
      rows
        .slice(0, scratchAt)
        .filter((row) => row.kind === "terminal")
        .map((row) => row.id),
    ).toEqual(["outer-term"]);
    expect(
      rows
        .slice(scratchAt)
        .filter((row) => row.kind === "terminal")
        .map((row) => row.id),
    ).toEqual(["inner-term"]);
  });
  describe("a workspace whose sessions are all closed or deleted", () => {
    const worked = (path: string, more: { workspace?: string; hidden?: boolean } = {}) => ({
      path,
      workspace: path,
      agent: "claude",
      started: 1,
      ...more,
    });
    const workspaces = (
      folders: ReturnType<typeof worked>[],
      more: Partial<Parameters<typeof treeRows>[1]> = {},
      sessions: Session[] = [],
    ) =>
      treeRows(sessions, {
        machine: "mac",
        filter: "",
        now: NOW,
        folders,
        terminals: [],
        ...more,
      }).flatMap((row) =>
        row.kind === "workspace" ? [{ path: row.path, left: row.left ?? false }] : [],
      );

    it("stays in the tree after those with work, once however many folders it had", () => {
      expect(
        workspaces([worked("/src/old"), worked("/src/old/api", { workspace: "/src/old" })], {}, [
          session({}),
        ]),
      ).toEqual([
        { path: "/src/app", left: false },
        { path: "/src/old", left: true },
      ]);
    });

    it("is not one that can be taken out while a session is there, though a filter hides it", () => {
      expect(workspaces([worked("/src/app")], {}, [session({})])).toEqual([
        { path: "/src/app", left: false },
      ]);
      const linked = session({ cwd: FIX, worktree: FIX, workspace: "/src/app" });
      expect(workspaces([worked("/src/app")], { filter: "nothing" }, [linked])).toEqual([]);
    });

    it("is gone once the user takes it out, and found by its path", () => {
      expect(workspaces([worked("/src/old", { hidden: true })])).toEqual([]);
      expect(
        workspaces([worked("/src/old"), worked("/src/new")], { filter: "NEW" }).map(
          (row) => row.path,
        ),
      ).toEqual(["/src/new"]);
    });
  });
  it("gathers scratch work after projects without changing repository identities", () => {
    const root = "/data/shared";
    const nested = session({
      id: "nested",
      cwd: `${root}/repo`,
      workspace: `${root}/repo`,
      worktree: `${root}/repo`,
      running: true,
      started: 50,
      scratch: { root, directory: `${root}/repo`, temporary: false },
    });
    const temporary = session({
      id: "temporary",
      cwd: "/tmp/task",
      workspace: "/tmp/task",
      worktree: "/tmp/task",
      running: true,
      scratch: { root, directory: "/tmp/task", temporary: true },
    });
    const ended = session({ ...temporary, id: "ended", running: false });
    const rows = treeRows([nested, temporary, ended, session({ id: "project", running: true })], {
      machine: "mac",
      filter: "",
      now: NOW,
    });
    expect(rows.filter((row) => row.kind === "workspace").map((row) => row.name)).toEqual([
      "app",
      "Scratch",
    ]);
    expect(rows.filter((row) => row.kind === "session").map((row) => row.id)).toEqual([
      "project",
      "nested",
      "temporary",
    ]);
    expect(rows.filter((row) => row.kind === "worktree").map((row) => row.name)).toEqual([
      "repo",
      "task",
    ]);
    expect(nested.workspace).toBe(`${root}/repo`);
    expect(nested.worktree).toBe(`${root}/repo`);
    expect(sessionCrumbs("mac", nested).map((one) => one.text)).toContain("Scratch");
    expect(
      treeRows([nested], { machine: "mac", filter: "scratch", now: NOW }).some(
        (row) => row.kind === "session",
      ),
    ).toBe(true);
  });
  it("offers lazy scratch actions when only a throwaway terminal runs", () => {
    const root = "/data/not-created";
    const rows = treeRows([], {
      machine: "mac",
      filter: "",
      now: NOW,
      terminals: [
        {
          id: "t",
          cwd: "/tmp/task",
          workspace: "/tmp/task",
          worktree: "/tmp/task",
          title: null,
          running: true,
          cols: 80,
          rows: 24,
          scratch: { root, directory: "/tmp/task", temporary: true },
        },
      ],
    });
    expect(rows.find((row) => row.kind === "workspace")).toMatchObject({
      name: "Scratch",
      path: root,
      scratch: true,
    });
    expect(rows.find((row) => row.kind === "workspace")).toMatchObject({ startTerminal: "" });
    const ended = treeRows([], {
      machine: "mac",
      filter: "",
      now: NOW,
      terminals: [
        {
          id: "t",
          cwd: "/tmp/task",
          title: null,
          running: false,
          cols: 80,
          rows: 24,
          scratch: { root, directory: "/tmp/task", temporary: true },
        },
      ],
    });
    expect(ended.filter((row) => row.kind === "workspace" || row.kind === "terminal")).toEqual([]);
  });
  it("keeps a conversation code visible and searchable beside its changing name", () => {
    const rows = treeRows([session({ id: "long-id", title: "A useful name", code: "k7f3" })], {
      machine: "mac",
      filter: "k7f3",
      now: NOW,
    });
    expect(rows.find((row) => row.kind === "session")).toMatchObject({
      id: "long-id",
      name: "A useful name",
      code: "k7f3",
    });
  });
  it("lists the machine, then each workspace with its sessions under a heading", () => {
    const rows = treeRows([session({ id: "a" })], { machine: "mac", filter: "", now: NOW });

    expect(outline(rows)).toEqual([
      "environment mac -",
      "  workspace app -",
      "    group Sessions (1) -",
      "      session a",
    ]);
  });

  it("lists the sessions of a workspace's own folder with those of its worktrees, which rest folded", () => {
    const rows = treeRows(
      [session({ id: "a", started: 2 }), session({ id: "b", started: 1, worktree: FIX, cwd: FIX })],
      { machine: "mac", filter: "", now: NOW },
    );

    expect(outline(rows)).toEqual([
      "environment mac -",
      "  workspace app -",
      "    group Sessions (2) -",
      "      session a",
      "      session b",
      "    group Worktrees (1) -",
      "      worktree .claude/worktrees/fix +",
    ]);
  });

  it("folds a workspace's sessions and its worktrees apart", () => {
    const rows = treeRows(
      [session({ id: "a", started: 2 }), session({ id: "b", started: 1, worktree: FIX, cwd: FIX })],
      {
        machine: "mac",
        filter: "",
        now: NOW,
        turned: folded("worktrees:/src/app", "sessions:/src/app"),
      },
    );

    expect(outline(rows)).toEqual([
      "environment mac -",
      "  workspace app -",
      "    group Sessions (2) +",
      "    group Worktrees (1) +",
    ]);
  });

  it("opens and folds what the user turned over", () => {
    const rows = treeRows(
      [session({ id: "a", started: 2 }), session({ id: "b", started: 1, worktree: FIX, cwd: FIX })],
      {
        machine: "mac",
        filter: "",
        now: NOW,
        turned: new Map([[`worktree:${FIX}`, true]]),
      },
    );

    expect(outline(rows)).toEqual([
      "environment mac -",
      "  workspace app -",
      "    group Sessions (2) -",
      "      session a",
      "      session b",
      "    group Worktrees (1) -",
      "      worktree .claude/worktrees/fix -",
      "        group Sessions (1) -",
      "          session b",
    ]);
  });

  it("hides a folded machine's and a folded workspace's rows", () => {
    expect(
      outline(
        treeRows([session({})], {
          machine: "mac",
          filter: "",
          now: NOW,
          turned: folded("environment"),
        }),
      ),
    ).toEqual(["environment mac +"]);
    expect(
      outline(
        treeRows([session({})], {
          machine: "mac",
          filter: "",
          now: NOW,
          turned: folded("workspace:/src/app"),
        }),
      ),
    ).toEqual(["environment mac -", "  workspace app +"]);
  });

  it("tells a session waiting on the user from one working, one stopped and one released", () => {
    const rows = treeRows(
      [
        session({ id: "w", started: 3, running: true, waiting: true }),
        session({ id: "r", started: 2, running: true }),
        session({ id: "i", started: 1 }),
        session({ id: "m", started: 0, released: true }),
      ],
      { machine: "mac", filter: "", now: NOW },
    );
    expect(rows.flatMap((row) => (row.kind === "session" ? [[row.id, row.state]] : []))).toEqual([
      ["w", "wait"],
      ["r", "run"],
      ["i", "idle"],
      ["m", "moved"],
    ]);
  });

  it("names a session by the folder below its worktree it works in, its agent apart", () => {
    const rows = treeRows(
      [
        session({ id: "a", started: 2, agent: "codex" }),
        session({ id: "b", started: 1, cwd: "/src/app/crates/web" }),
      ],
      { machine: "mac", filter: "", now: NOW },
    );
    expect(rows.flatMap((row) => (row.kind === "session" ? [[row.name, row.agent]] : []))).toEqual([
      ["Session", "Codex"],
      ["crates/web", "Claude Code"],
    ]);
  });

  it("folds what the user folded of what the filter finds", () => {
    const rows = (filter: string) =>
      outline(
        treeRows([session({ id: "a" })], {
          machine: "mac",
          filter,
          now: NOW,
          narrowed: folded("workspace:/src/app"),
        }),
      );
    expect(rows("app")).toEqual(["environment mac -", "  workspace app +"]);
    expect(rows("")).toContain("    group Sessions (1) -");
  });
  it("opens everything not folded by the user but the folders in the files", () => {
    const rows = treeRows([session({ id: "a" })], {
      machine: "mac",
      filter: "",
      now: NOW,
      unfolded: true,
      turned: folded("sessions:/src/app"),
      worktrees: new Map([["/src/app", [{ path: FIX, name: "fix" }]]]),
      files: new Map([
        [
          "/src/app",
          { state: "listed", truncated: false, entries: [{ name: "docs", directory: true }] },
        ],
        [FIX, { state: "listed", truncated: false, entries: [] }],
      ]),
    });
    expect(outline(rows).slice(0, 7)).toEqual([
      "environment mac -",
      "  workspace app -",
      "    group Files (0) -",
      "      file docs +",
      "    group Sessions (1) +",
      "    group Worktrees (1) -",
      "      worktree fix -",
    ]);
  });
  it("keeps only what the filter finds, everything open, with the places it is in", () => {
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
        session({ id: "b", started: 1, worktree: FIX, cwd: FIX }),
      ],
      { machine: "mac", filter: "CODEX", now: NOW, turned: folded("environment") },
    );
    expect(outline(rows)).toEqual([
      "environment mac -",
      "  workspace api -",
      "    group Sessions (1) -",
      "      session a",
    ]);
  });
});

describe("the sessions one manages", () => {
  const managedBy = (code: string) => ({ parent: { code, present: true } });
  const family = [
    session({ id: "p", code: "pppp", started: 1 }),
    session({ id: "a", code: "aaaa", started: 3, ...managedBy("pppp") }),
    session({
      id: "b",
      code: "bbbb",
      started: 2,
      workspace: "/src/api",
      worktree: "/src/api",
      cwd: "/src/api",
      ...managedBy("aaaa"),
    }),
  ];
  const drawn = (sessions: Session[], turned: ReadonlyMap<string, boolean> = new Map()) =>
    treeRows(sessions, { machine: "mac", filter: "", now: NOW, turned });

  it("stand folded under it, in whatever workspace they work, and not beside it", () => {
    expect(outline(drawn(family))).toEqual([
      "environment mac -",
      "  workspace app -",
      "    group Sessions (1) -",
      "      session p",
      "        group Children (1) +",
      "  workspace api -",
    ]);
  });

  it("open under it, each with those it manages itself", () => {
    const turned = new Map([
      ["session-children:pppp", true],
      ["session-children:aaaa", true],
    ]);
    const rows = drawn(family, turned);
    expect(outline(rows).slice(3)).toEqual([
      "      session p",
      "        group Children (1) -",
      "          session a",
      "            group Children (1) -",
      "              session b",
      "  workspace api -",
    ]);
    expect(rows.find((one) => one.kind === "session" && one.id === "b")).toMatchObject({
      within: "api",
      nested: true,
    });
  });

  it("stand in their own workspace once the one that manages them is closed or not found", () => {
    const [parent, child] = family;
    if (!parent || !child) throw new Error("no family");
    const closed: Session = { ...parent, running: false, state: "stopped" };
    expect(outline(drawn([closed, child]))).toContain("      session a");
    const found = treeRows([parent, { ...child, title: "Look into it" }], {
      machine: "mac",
      filter: "look into",
      now: NOW,
      turned: new Map(),
    });
    expect(outline(found)).toContain("      session a");
  });

  it("are never lost to a family that leads back to itself", () => {
    const rows = drawn([
      session({ id: "a", code: "aaaa", started: 2, ...managedBy("bbbb") }),
      session({ id: "b", code: "bbbb", started: 1, ...managedBy("aaaa") }),
    ]);
    expect(outline(rows).filter((line) => line.includes("session "))).toHaveLength(2);
  });

  it("name the one managing each as the rows stand, and none once it is closed", () => {
    const [parent, child, grandchild] = family;
    if (!parent || !child || !grandchild) throw new Error("no family");
    expect(managerOf(family, "b")?.id).toBe("a");
    expect(managerOf(family, "a")?.id).toBe("p");
    expect(managerOf(family, "p")).toBeUndefined();
    expect(managerOf(family, "x")).toBeUndefined();
    const closed: Session = { ...parent, running: false, state: "stopped" };
    expect(managerOf([closed, child, grandchild], "a")).toBeUndefined();
  });
});

it("tells on a child's row what its parent is called, or its code where that is not known", () => {
  const rows = treeRows(
    [
      session({ id: "p", code: "k5m6", title: "Plan the release" }),
      session({ id: "a", code: "a1a1", parent: { code: "k5m6", present: true } }),
      session({ id: "b", code: "b1b1", parent: { code: "gone", present: false } }),
    ],
    {
      machine: "mac",
      filter: "",
      now: NOW,
      turned: new Map([["session-children:k5m6", true]]),
    },
  );
  const parents = new Map(
    rows.flatMap((one) => (one.kind === "session" ? [[one.id, one.parent]] : [])),
  );
  expect(parents.get("p")).toBeUndefined();
  expect(parents.get("a")).toBe("Plan the release (k5m6)");
  expect(parents.get("b")).toBe("gone");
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

describe("machineName", () => {
  it("calls the machine this page runs on this computer, and another by its host", () => {
    expect(machineName("127.0.0.1")).toBe("This computer");
    expect(machineName("localhost")).toBe("This computer");
    expect(machineName("[::1]")).toBe("This computer");
    expect(machineName("")).toBe("This computer");
    expect(machineName("mac-studio.tail1234.ts.net")).toBe("mac-studio");
  });
});

describe("headingNote", () => {
  const work = { name: "Work", machine: "studio" };
  const alone = { name: "studio" };

  it("calls the machine the window runs on this computer, whatever its name", () => {
    expect(headingNote({ ...work, seen: "here" })).toBe("This computer");
    expect(headingNote({ ...alone, seen: "here" })).toBe("This computer");
  });

  it("names any other machine an environment is on", () => {
    expect(headingNote({ ...work, seen: "remote" })).toBe("studio");
    expect(headingNote({ ...work, seen: "serving" })).toBe("studio");
  });

  it("does not say again what the row is headed by", () => {
    expect(headingNote({ ...alone, seen: "remote" })).toBe("Remote");
    expect(headingNote({ ...alone, seen: "serving" })).toBeUndefined();
    expect(headingNote({ name: "This computer", seen: "here" })).toBeUndefined();
  });

  it("says first that the machine is not linked", () => {
    expect(headingNote({ ...work, seen: "remote" }, "timed out")).toBe("Not linked · studio");
    expect(headingNote({ ...alone, seen: "remote" }, "timed out")).toBe("Not linked");
    expect(headingNote({ ...work, seen: "here" }, "timed out")).toBe("Not linked · This computer");
  });

  it("does not call a machine not linked while it is first being linked", () => {
    expect(headingNote({ ...work, seen: "remote" }, "linking")).toBe("studio");
  });
});

it("uses the session title in the tree and tab and finds it by name", () => {
  const named = { ...session({}), title: "Fix the login" };
  expect(sessionName(named)).toBe("Fix the login");
  const rows = treeRows([named], { machine: "test", filter: "login", now: NOW });
  expect(rows.filter((row) => row.kind === "session")).toMatchObject([{ name: "Fix the login" }]);
});

it("names a session's window by its own name, else by the conversation's title", () => {
  const plain = session({});
  expect(windowName({ ...plain, title: "Fix the login" }, "Plan the move")).toBe("Fix the login");
  expect(windowName(plain, "Plan the move")).toBe("Plan the move");
  expect(windowName(plain, "New session")).toBe(sessionName(plain));
  expect(windowName(plain, " ")).toBe(sessionName(plain));
  expect(windowName(plain)).toBe(sessionName(plain));
});

describe("reported session activity", () => {
  it("does not call a listening idle agent working", () => {
    expect(sessionState(session({ running: true, state: "idle" }))).toBe("idle");
    expect(sessionState(session({ running: true, state: "failed", unread: true }))).toBe("fail");
    expect(sessionState(session({ running: false, state: "suspended" }))).toBe("suspended");
    expect(sessionState(session({ state: "suspended", unread: true }))).toBe("suspended");
    expect(sessionState(session({ running: false, state: "starting" }))).toBe("start");
  });
});

it("tells an idle agent that left work running in the background from one with nothing to do", () => {
  const left = { running: true, state: "idle", background: true } as const;
  expect(sessionState(session(left))).toBe("background");
  expect(sessionState(session({ ...left, ending: "finished", unread: true }))).toBe("background");
  expect(sessionState(session({ ...left, ending: "asked" }))).toBe("wait");
  expect(sessionState(session({ ...left, state: "working" }))).toBe("run");
  expect(sessionState(session({ ...left, waiting: true }))).toBe("wait");
  expect(standing([session(left)])).toEqual({ waiting: 0, working: 0 });
});

it("tells an agent at rest whose children work from one with nothing to do", () => {
  const rest = { running: true, state: "idle", delegating: true } as const;
  const asleep = { ...rest, running: false, state: "sleeping" } as const;
  expect(sessionState(session(rest))).toBe("delegating");
  expect(sessionState(session({ ...rest, ending: "finished", unread: true }))).toBe("delegating");
  expect(sessionState(session({ ...asleep, ending: "finished" }))).toBe("delegating");
  expect(standing([session(rest)])).toEqual({ waiting: 0, working: 0 });
});

it.each<[string, Partial<Session>]>([
  ["background", { background: true }],
  ["wait", { ending: "asked" }],
  ["wait", { waiting: true }],
  ["run", { state: "working" }],
  ["start", { state: "starting" }],
  ["fail", { state: "failed" }],
  ["suspended", { running: false, state: "suspended" }],
  ["stopped", { running: false, state: "stopped" }],
  ["moved", { running: false, state: "released" }],
  ["sleep", { running: false, state: "sleeping", ending: "asked" }],
])("says %s of a session before that its children work", (stands, own) => {
  const parent = session({ running: true, state: "idle", delegating: true, ...own });
  expect(sessionState(parent)).toBe(stands);
});

it.each([true, false])(
  "tells how the last turn ended whether or not it is unread: %s",
  (unread) => {
    const ended = { running: true, state: "idle", completed: 4, unread } as const;
    expect(sessionState(session({ ...ended, ending: "finished" }))).toBe("done");
    expect(sessionState(session({ ...ended, ending: "asked" }))).toBe("wait");
    expect(sessionState(session(ended))).toBe("idle");
    expect(sessionState(session({ ...ended, state: "failed" }))).toBe("fail");
    expect(sessionState(session({ ...ended, running: false, state: "sleeping" }))).toBe("sleep");
    expect(sessionState(session({ ...ended, running: false, state: "stopped" }))).toBe("stopped");
  },
);

describe("the sessions that need the user", () => {
  const ids = (sessions: Session[]) => needing(sessions).map((one) => one.id);

  it("are those asking, then those failed unread, then those finished unread", () => {
    const sessions = [
      session({
        id: "finished",
        running: true,
        state: "idle",
        ending: "finished",
        unread: true,
      }),
      session({ id: "failed", running: true, state: "failed", unread: true }),
      session({ id: "asking", running: true, state: "waiting", waiting: true }),
      session({ id: "asking too", running: true, state: "idle", ending: "asked" }),
    ];
    expect(ids(sessions)).toEqual(["asking", "asking too", "failed", "finished"]);
  });

  it("are none of those at work, at rest, stopped, interrupted, seen to fail or moved on", () => {
    const sessions = [
      session({ running: true, state: "starting" }),
      session({ running: true, state: "working", unread: true }),
      session({ running: true, state: "idle" }),
      session({ running: true, state: "idle", completed: 4, ending: "finished" }),
      session({ running: true, state: "idle", completed: 4, unread: true }),
      session({ running: true, state: "idle", background: true }),
      session({ state: "sleeping" }),
      session({ state: "stopped" }),
      session({ state: "suspended" }),
      session({ state: "suspended", unread: true }),
      session({ running: true, state: "failed" }),
      session({ state: "released", released: true }),
    ];
    expect(ids(sessions)).toEqual([]);
  });

  it("leave out those put to sleep or closed before their last turn was read", () => {
    const sessions = [
      session({ state: "sleeping", unread: true }),
      session({ state: "stopped", unread: true }),
    ];
    expect(ids(sessions)).toEqual([]);
  });

  it("leave out one finished unread that goes on in a later session", () => {
    const sessions = [
      session({ id: "before", code: "k5m6", started: 1, state: "stopped", unread: true }),
      session({ id: "after", code: "k5m6", started: 2, running: true, state: "working" }),
    ];
    expect(ids(sessions)).toEqual([]);
  });

  it("leave out a child, whose parent deals with it, unless the parent is not there", () => {
    const asks = { running: true, state: "waiting", waiting: true } as const;
    const sessions = [
      session({ ...asks, id: "tended", parent: { code: "p", present: true } }),
      session({ ...asks, id: "left", parent: { code: "p", present: false } }),
    ];
    expect(ids(sessions)).toEqual(["left"]);
    expect(standing(sessions).waiting).toBe(1);
  });

  it("leave out a temporary scratch session that ended, as the tree does", () => {
    const scratch = { root: "/scratch", directory: "/scratch/a", temporary: true };
    expect(ids([session({ state: "stopped", unread: true, scratch })])).toEqual([]);
  });
});

describe("where a row's new session starts", () => {
  it("is a session's worktree, and the scratch folder for a scratch session", () => {
    const root = "/data/scratch";
    const rows = treeRows(
      [
        session({ id: "fix", worktree: FIX, cwd: FIX }),
        session({
          id: "note",
          cwd: root,
          workspace: root,
          worktree: root,
          scratch: { root, directory: root, temporary: false },
        }),
      ],
      { machine: "mac", filter: "", now: NOW },
    );
    const startIn = (id: string) => {
      const row = rows.find((one) => one.kind === "session" && one.id === id);
      return row?.kind === "session" ? row.startIn : "missing";
    };
    expect(startIn("fix")).toBe(FIX);
    expect(startIn("note")).toBeUndefined();
  });
});

describe("the sessions as a list", () => {
  const list = (sessions: Session[], more: Partial<Parameters<typeof listRows>[1]> = {}) =>
    listRows(sessions, { machine: "mac", filter: "", now: NOW, ...more });
  const ids = (rows: readonly TreeRow[]) =>
    rows.flatMap((row) => (row.kind === "session" ? [row.id] : []));
  const openedUnder = (...codes: string[]) =>
    new Map(codes.map((code) => [`under:${code}`, true] as const));
  const whereOf = (rows: readonly TreeRow[], id: string) => {
    const row = rows.find((one) => one.kind === "session" && one.id === id);
    return row?.kind === "session" ? row.where : "missing";
  };
  const awake = (id: string, started: number, more: Partial<Session> = {}) =>
    session({ id, code: id, started, running: true, state: "idle", ...more });
  const asleep = (id: string, started: number, more: Partial<Session> = {}) =>
    session({ id, code: id, started, state: "sleeping", ...more });

  it("puts the sessions whose agent runs before those asleep or interrupted, the newest first in each", () => {
    const rows = list([
      awake("old-awake", 1),
      asleep("new-asleep", 4),
      awake("new-awake", 3, { state: "working" }),
      session({ id: "interrupted", started: 2, state: "suspended" }),
      session({ id: "failed", started: 5, state: "failed" }),
    ]);
    expect(ids(rows)).toEqual(["new-awake", "old-awake", "failed", "new-asleep", "interrupted"]);
  });

  it("lists each session right under the environment, with no workspace between", () => {
    const rows = list([
      awake("a", 2),
      awake("b", 1, { workspace: "/src/api", worktree: "/src/api", cwd: "/src/api" }),
    ]);
    expect(outline(rows)).toEqual(["environment mac -", "  session a", "  session b"]);
  });

  it("keeps a child under its parent, in the parent's tier, whatever workspace it works in", () => {
    const rows = list(
      [
        awake("p", 1),
        asleep("a", 4, {
          workspace: "/src/api",
          worktree: "/src/api",
          cwd: "/src/api",
          parent: { code: "p", present: true },
        }),
        awake("q", 2),
        awake("b", 3, { parent: { code: "p", present: true } }),
      ],
      { turned: openedUnder("p") },
    );
    expect(outline(rows)).toEqual([
      "environment mac -",
      "  session q",
      "  session p",
      "    session a",
      "    session b",
    ]);
    const child = rows.find((row) => row.kind === "session" && row.id === "a");
    expect(child?.kind === "session" ? [child.nested, child.parent] : []).toEqual([true, "p"]);
  });

  it("says the workspace, and the worktree when it differs, beside each session", () => {
    const rows = list([awake("main", 2), awake("fix", 1, { worktree: FIX, cwd: `${FIX}/src` })], {
      worktrees: new Map([["/src/app", [{ path: FIX, name: "fix-it" }]]]),
    });
    expect(whereOf(rows, "main")).toEqual({ workspace: "app", path: "/src/app" });
    expect(whereOf(rows, "fix")).toEqual({
      workspace: "app",
      worktree: "fix-it",
      path: `${FIX}/src`,
    });
  });

  it("names a worktree as the tree does where version control does not name it", () => {
    const rows = list([awake("fix", 1, { worktree: FIX, cwd: FIX })]);
    expect(whereOf(rows, "fix")).toEqual({
      workspace: "app",
      worktree: ".claude/worktrees/fix",
      path: FIX,
    });
  });

  it("says Scratch for scratch work, and the folder in it", () => {
    const root = "/data/scratch";
    const inside = `${root}/notes`;
    const rows = list([
      awake("note", 2, {
        cwd: root,
        workspace: root,
        worktree: root,
        scratch: { root, directory: root, temporary: false },
      }),
      awake("deeper", 1, {
        cwd: inside,
        workspace: root,
        worktree: inside,
        scratch: { root, directory: inside, temporary: false },
      }),
    ]);
    expect(whereOf(rows, "note")).toEqual({ workspace: "Scratch", path: root });
    expect(whereOf(rows, "deeper")).toEqual({
      workspace: "Scratch",
      worktree: "notes",
      path: inside,
    });
  });

  it("shows a continued conversation once, at its latest session", () => {
    const rows = list([
      session({ id: "continued", code: "k5m6", started: 2, running: true }),
      session({ id: "stopped", code: "k5m6", started: 1 }),
    ]);
    expect(ids(rows)).toEqual(["continued"]);
  });

  it("leaves out a temporary scratch session that ended", () => {
    const root = "/data/scratch";
    const rows = list([
      session({
        id: "gone",
        cwd: root,
        workspace: root,
        worktree: root,
        state: "sleeping",
        scratch: { root, directory: root, temporary: true },
      }),
    ]);
    expect(ids(rows)).toEqual([]);
  });

  it("keeps the archive below the sessions as the tree has it", () => {
    const rows = list(
      [awake("on", 2), session({ id: "closed", code: "cccc", state: "stopped", closed: NOW })],
      { turned: new Map([["archive", true]]) },
    );
    expect(outline(rows)).toEqual([
      "environment mac -",
      "  session on",
      "  archive Archived -",
      "    archive Today -",
      "      session closed",
    ]);
  });

  it("keeps only what the filter finds", () => {
    const rows = list([awake("a", 2, { agent: "codex" }), awake("b", 1)], { filter: "CODEX" });
    expect(ids(rows)).toEqual(["a"]);
  });

  it("hides a folded environment's rows, and counts the sessions waiting in its heading", () => {
    const rows = list([awake("asks", 2, { waiting: true }), awake("works", 1)], {
      turned: folded("environment"),
    });
    expect(outline(rows)).toEqual(["environment mac +"]);
    expect(rows[0]?.kind === "environment" ? rows[0].waiting : -1).toBe(1);
  });

  it("gives each row the key the tree gives it, so the keys stay on a session across the switch", () => {
    const rows = list([awake("a", 1)]);
    expect(rows.map((row) => row.key)).toEqual(["environment", "session:a"]);
  });

  describe("a parent's children", () => {
    const family = [
      awake("p", 1),
      awake("a", 3, { parent: { code: "p", present: true } }),
      awake("b", 2, { parent: { code: "p", present: true } }),
      awake("c", 4, { parent: { code: "a", present: true } }),
      awake("alone", 5),
    ];
    const rowOf = (rows: readonly TreeRow[], id: string) => {
      const row = rows.find((one) => one.kind === "session" && one.id === id);
      if (row?.kind !== "session") throw new Error(`no session ${id}`);
      return row;
    };

    it("are folded until the parent is opened, which says how many it hides", () => {
      const rows = list(family);
      expect(ids(rows)).toEqual(["alone", "p"]);
      expect(rowOf(rows, "p").under).toEqual({
        sessions: 2,
        terminals: 0,
        editors: 0,
        open: false,
      });
    });

    it("are themselves folded parents once theirs is opened", () => {
      const rows = list(family, { turned: openedUnder("p") });
      expect(ids(rows)).toEqual(["alone", "p", "a", "b"]);
      expect(rowOf(rows, "a").under).toMatchObject({ sessions: 1, open: false });
    });

    it("stand under each parent once everything is opened, but one the user folded", () => {
      expect(ids(list(family, { unfolded: true }))).toEqual(["alone", "p", "a", "c", "b"]);
      expect(ids(list(family, { unfolded: true, turned: folded("under:a") }))).toEqual([
        "alone",
        "p",
        "a",
        "b",
      ]);
    });

    it("stand under an opened parent, which says how many it has, the last marked", () => {
      const rows = list(family, { turned: openedUnder("p", "a") });
      expect(ids(rows)).toEqual(["alone", "p", "a", "c", "b"]);
      expect(rowOf(rows, "p").under).toEqual({ sessions: 2, terminals: 0, editors: 0, open: true });
      expect(rowOf(rows, "a").under).toEqual({ sessions: 1, terminals: 0, editors: 0, open: true });
      expect(rowOf(rows, "b").under).toBeUndefined();
      expect(rowOf(rows, "alone").under).toBeUndefined();
      expect([rowOf(rows, "a").last, rowOf(rows, "b").last, rowOf(rows, "c").last]).toEqual([
        undefined,
        true,
        true,
      ]);
      expect(rowOf(rows, "alone").last).toBeUndefined();
    });

    it("show though their parent is folded while the filter finds them, until folded under it", () => {
      const found = list(family, { filter: "claude" });
      expect(ids(found)).toEqual(["alone", "p", "a", "c", "b"]);
      const narrowed = list(family, {
        narrowed: folded("under:p"),
        filter: "claude",
      });
      expect(ids(narrowed)).toEqual(["alone", "p"]);
    });
  });

  describe("the terminals and editors", () => {
    const terminal = (id: string, more: Partial<Terminal> = {}): Terminal => ({
      id,
      cwd: "/src/app",
      workspace: "/src/app",
      worktree: "/src/app",
      title: null,
      running: true,
      cols: 80,
      rows: 24,
      ...more,
    });
    const rowOf = (rows: readonly TreeRow[], id: string) => {
      const row = rows.find((one) => one.kind === "session" && one.id === id);
      if (row?.kind !== "session") throw new Error(`no session ${id}`);
      return row;
    };
    const terminalRow = (rows: readonly TreeRow[], id: string) => {
      const row = rows.find((one) => one.kind === "terminal" && one.id === id);
      if (row?.kind !== "terminal") throw new Error(`no terminal ${id}`);
      return row;
    };
    const family = [awake("p", 1), awake("a", 2, { parent: { code: "p", present: true } })];
    const opened = [
      terminal("t", { session: "p", title: "npm run dev" }),
      terminal("e", { session: "p", editor: "Helix" }),
    ];

    it("hang under the session each was opened from, after its children, as the tree lists them", () => {
      const rows = list(family, { terminals: opened, turned: openedUnder("p") });
      expect(outline(rows)).toEqual([
        "environment mac -",
        "  session p",
        "    session a",
        "    group Terminals (1) -",
        "      terminal npm run dev",
        "    group Editors (1) -",
        "      terminal Terminal",
      ]);
      expect(rows.map((row) => row.key)).toEqual([
        "environment",
        "session:p",
        "session:a",
        "session-terminals:p",
        "session-terminal:t",
        "session-editors:p",
        "session-terminal:e",
      ]);
      expect(rowOf(rows, "p").under).toEqual({ sessions: 1, terminals: 1, editors: 1, open: true });
      expect(terminalRow(rows, "t")).toMatchObject({ session: "p", nested: true });
      expect(terminalRow(rows, "t").where).toBeUndefined();
    });

    it("hang under the latest session of a conversation alone, as the tree lists them", () => {
      const rows = list([awake("old", 1, { code: "same" }), awake("new", 2, { code: "same" })], {
        terminals: [terminal("t", { session: "same" })],
        turned: openedUnder("same"),
      });
      expect(outline(rows)).toEqual([
        "environment mac -",
        "  session new",
        "    group Terminals (1) -",
        "      terminal Terminal",
        "  session old",
      ]);
      expect(rowOf(rows, "old").under).toBeUndefined();
    });

    it("are all loose once the sessions are hidden, which hides the archive too, as in the tree", () => {
      const rows = list(
        [...family, session({ id: "closed", code: "closed", state: "stopped", closed: 5 })],
        { terminals: opened, hidden: new Set(["sessions"]) },
      );
      expect(outline(rows)).toEqual([
        "environment mac -",
        "  group Terminals (1) -",
        "    terminal npm run dev",
        "  group Editors (1) -",
        "    terminal Terminal",
      ]);
      expect(terminalRow(rows, "t")).toMatchObject({
        key: "terminal:t",
        where: { workspace: "app", path: "/src/app" },
      });
      expect(terminalRow(rows, "t").session).toBeUndefined();
    });

    it("are folded with the children under a session until it is opened, which still counts them", () => {
      const rows = list(family, { terminals: opened });
      expect(outline(rows)).toEqual(["environment mac -", "  session p"]);
      expect(rowOf(rows, "p").under).toEqual({
        sessions: 1,
        terminals: 1,
        editors: 1,
        open: false,
      });
    });

    it("are left out where their part is hidden, and the session counts them no more", () => {
      const rows = list(family, {
        terminals: opened,
        hidden: new Set(["terminals"]),
        turned: openedUnder("p"),
      });
      expect(outline(rows)).toEqual([
        "environment mac -",
        "  session p",
        "    session a",
        "    group Editors (1) -",
        "      terminal Terminal",
      ]);
      expect(rowOf(rows, "p").under).toEqual({ sessions: 1, terminals: 0, editors: 1, open: true });
    });

    it("keep a session the filter finds a terminal of, as the tree does", () => {
      const rows = list([...family, awake("alone", 3)], { terminals: opened, filter: "npm" });
      expect(outline(rows)).toEqual([
        "environment mac -",
        "  session p",
        "    group Terminals (1) -",
        "      terminal npm run dev",
      ]);
    });

    it("follow the sessions where no listed session opened them, each saying where it is", () => {
      const scratch = { root: "/data/scratch", directory: "/data/scratch/one", temporary: false };
      const rows = list(family, {
        worktrees: new Map([["/src/app", [{ path: FIX, name: "fix" }]]]),
        terminals: [
          terminal("shell"),
          terminal("gone", { session: "closed", cwd: FIX, worktree: FIX, running: false }),
          terminal("code", { editor: "Helix", cwd: FIX, worktree: FIX }),
          terminal("note", {
            editor: "Helix",
            cwd: scratch.directory,
            workspace: scratch.root,
            worktree: scratch.directory,
            scratch,
          }),
          terminal("lost", { cwd: null, workspace: null, worktree: null }),
        ],
      });
      expect(outline(rows)).toEqual([
        "environment mac -",
        "  session p",
        "  group Terminals (3) -",
        "    terminal Terminal",
        "    terminal Terminal",
        "    terminal Terminal",
        "  group Editors (2) -",
        "    terminal Terminal",
        "    terminal Terminal",
      ]);
      expect(rows.filter((row) => row.kind === "group")).toMatchObject([
        { key: "terminals:list", startTerminal: null },
        { key: "editors:list", startTerminal: null },
      ]);
      expect(terminalRow(rows, "shell")).toMatchObject({
        key: "terminal:shell",
        where: { workspace: "app", path: "/src/app" },
      });
      expect(terminalRow(rows, "shell").session).toBeUndefined();
      expect(terminalRow(rows, "gone")).toMatchObject({
        running: false,
        where: { workspace: "app", worktree: "fix", path: FIX },
      });
      expect(terminalRow(rows, "code").where).toEqual({
        workspace: "app",
        worktree: "fix",
        path: FIX,
      });
      expect(terminalRow(rows, "note").where).toEqual({
        workspace: "Scratch",
        worktree: "one",
        path: scratch.directory,
      });
      expect(terminalRow(rows, "lost").where).toBeUndefined();
    });

    it("leave out a temporary scratch terminal that ended, as the tree does", () => {
      const scratch = { root: "/data/scratch", directory: "/data/scratch/tmp", temporary: true };
      const rows = list(family, {
        terminals: [terminal("over", { running: false, scratch }), terminal("on", { scratch })],
      });
      expect(rows.flatMap((row) => (row.kind === "terminal" ? [row.id] : []))).toEqual(["on"]);
    });
  });
});
