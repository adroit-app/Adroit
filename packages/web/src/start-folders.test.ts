import { describe, expect, it } from "vitest";
import { workedSessions } from "./sessions.ts";
import {
  completing,
  completions,
  type FolderOption,
  folderOptions,
  isPath,
  nextOption,
  recentFolders,
  startsIn,
} from "./start-folders.ts";

const session = (
  cwd: string,
  started: number,
  more: { agent?: string; workspace?: string; worktree?: string; scratch?: boolean } = {},
) => ({
  cwd,
  started,
  agent: more.agent ?? "claude",
  workspace: more.workspace ?? cwd,
  worktree: more.worktree ?? more.workspace ?? cwd,
  ...(more.scratch ? { scratch: { root: "/s", directory: cwd, temporary: false } } : {}),
});

describe("recentFolders", () => {
  it("names each folder once, the latest started first, with the agent that started there last", () => {
    expect(
      recentFolders(
        [
          session("/w/a", 1, { agent: "codex" }),
          session("/w/b", 3),
          session("/w/a", 5, { agent: "claude" }),
        ],
        null,
      ),
    ).toEqual([
      { path: "/w/a", agent: "claude" },
      { path: "/w/b", agent: "claude" },
    ]);
  });

  it("offers the folders of forgotten sessions among the others by when they started", () => {
    const folders = [
      { path: "/w/gone", workspace: "/w/gone", agent: "codex", started: 2, hidden: true },
      { path: "/w/a", workspace: "/w/a", agent: "codex", started: 1 },
    ];
    expect(
      recentFolders([session("/w/a", 3), session("/w/b", 1), ...workedSessions(folders)], null),
    ).toEqual([
      { path: "/w/a", agent: "claude" },
      { path: "/w/gone", agent: "codex" },
      { path: "/w/b", agent: "claude" },
    ]);
  });

  it("offers a session's project rather than a worktree of its own", () => {
    expect(
      recentFolders(
        [session("/w/a-wt/feature", 1, { workspace: "/w/a", worktree: "/w/a-wt/feature" })],
        null,
      ),
    ).toEqual([{ path: "/w/a", agent: "claude" }]);
  });

  it("leaves out the sessions that worked in scratch", () => {
    expect(
      recentFolders(
        [
          session("/s/2026-12-17-x", 2, { scratch: true }),
          session("/home/me/.local/share/adroit-next/scratch", 3),
          session("/w/a", 1),
        ],
        "/home/me/.local/share/adroit-next/scratch",
      ),
    ).toEqual([{ path: "/w/a", agent: "claude" }]);
  });
});

const names = (options: FolderOption[]) => options.map((one) => `${one.kind}:${one.path}`);

describe("folderOptions", () => {
  const recent = [
    { path: "/home/me/work/app", agent: "claude" },
    { path: "/home/me/notes", agent: "codex" },
  ];

  it("offers scratch first, then the folders used lately", () => {
    expect(names(folderOptions({ recent, completions: [], typed: "", home: "/home/me" }))).toEqual([
      "scratch:",
      "recent:/home/me/work/app",
      "recent:/home/me/notes",
    ]);
  });

  it("names a folder by its last part and the folder it is in from home", () => {
    const [, app] = folderOptions({ recent, completions: [], typed: "", home: "/home/me" });
    expect(app).toMatchObject({ name: "app", parent: "~/work", agent: "claude" });
  });

  it("narrows by what is typed, scratch included", () => {
    expect(
      names(folderOptions({ recent, completions: [], typed: "NOT", home: "/home/me" })),
    ).toEqual(["recent:/home/me/notes"]);
    expect(
      names(folderOptions({ recent, completions: [], typed: "scr", home: "/home/me" })),
    ).toEqual(["scratch:"]);
  });

  it("after a typed path, offers the folders used lately under it, then those completing it", () => {
    expect(
      names(
        folderOptions({
          recent,
          completions: ["/home/me/work/app/", "/home/me/work/api/"],
          typed: "~/work/a",
          home: "/home/me",
        }),
      ),
    ).toEqual(["recent:/home/me/work/app", "completion:/home/me/work/api/"]);
  });
});

describe("isPath", () => {
  it("is a path from the root or from home", () => {
    expect(isPath("/w")).toBe(true);
    expect(isPath(" ~/w")).toBe(true);
    expect(isPath("~")).toBe(true);
    expect(isPath("app")).toBe(false);
  });
});

describe("completing", () => {
  it("is the folder to list and the start of the name written after it", () => {
    expect(completing("/w/ap", "/home/me")).toEqual({ folder: "/w", prefix: "ap" });
    expect(completing("/w/", "/home/me")).toEqual({ folder: "/w", prefix: "" });
    expect(completing("/a", "/home/me")).toEqual({ folder: "/", prefix: "a" });
    expect(completing("~/wo", "/home/me")).toEqual({ folder: "/home/me", prefix: "wo" });
  });

  it("is nothing for a path from home before home is known, and for a name", () => {
    expect(completing("~/wo", null)).toBeNull();
    expect(completing("app", "/home/me")).toBeNull();
  });
});

describe("completions", () => {
  it("is the folders in the listed folder whose names start with what is written, ending in /", () => {
    const entries = [
      { name: "app", directory: true },
      { name: "api", directory: true },
      { name: "apple.txt", directory: false },
      { name: "docs", directory: true },
    ];
    expect(completions("/w", entries, "ap")).toEqual(["/w/app/", "/w/api/"]);
    expect(completions("/", entries, "d")).toEqual(["/docs/"]);
  });

  it("leaves hidden folders out until a dot is written", () => {
    const entries = [
      { name: ".config", directory: true },
      { name: "code", directory: true },
    ];
    expect(completions("/w", entries, "")).toEqual(["/w/code/"]);
    expect(completions("/w", entries, ".")).toEqual(["/w/.config/"]);
  });
});

describe("startsIn", () => {
  it("is the folder a typed path names, from home and without a trailing slash", () => {
    expect(startsIn("~/work/app/", "/home/me")).toBe("/home/me/work/app");
    expect(startsIn(" /w ", null)).toBe("/w");
    expect(startsIn("/", null)).toBe("/");
    expect(startsIn("", null)).toBe("");
  });
});

describe("nextOption", () => {
  it("moves round the options, from none to the first or the last", () => {
    expect(nextOption(-1, 1, 3)).toBe(0);
    expect(nextOption(-1, -1, 3)).toBe(2);
    expect(nextOption(2, 1, 3)).toBe(0);
    expect(nextOption(0, 1, 0)).toBe(-1);
  });
});
