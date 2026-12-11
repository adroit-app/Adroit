import { describe, expect, it } from "vitest";
import { pickerRows } from "./picker.ts";
import type { Session } from "./sessions.ts";

const session = (id: string, fields: Partial<Session> = {}): Session => ({
  id,
  title: id,
  agent: "test",
  cwd: "/repo",
  workspace: "/repo",
  worktree: "/repo",
  started: 1,
  running: true,
  waiting: false,
  state: "idle",
  ...fields,
});
describe("the command picker", () => {
  it("offers scratch first without a project and excludes it from state filters", () => {
    expect(pickerRows([session("waiting", { waiting: true })], [], "")[0]).toMatchObject({
      kind: "scratch",
      key: "scratch",
      cwd: "",
    });
    expect(pickerRows([], [], "scratch")[0]?.key).toBe("scratch");
    expect(pickerRows([], [], "@waiting scratch")).toEqual([]);
  });
  it("matches the scratch session by its name alone, so a folder named in the query comes first", () => {
    expect(pickerRows([], ["/home/dev/proj"], "proj").map((row) => row.key)).toEqual([
      "folder:/home/dev/proj",
    ]);
  });
  it("offers a clone after matching folders while state filters offer none", () => {
    const repository = { target: "https://github.com/o/api", path: "github.com/o/api" };
    const offered = {
      handled: false,
      choices: [{ kind: "clone" as const, ...repository }],
      truncated: false,
    };
    const rows = pickerRows([], ["/ghq/github.com/o/api-copy"], "github.com/o/api", offered);
    expect(rows.map((row) => row.kind)).toEqual(["folder", "clone"]);
    expect(rows.at(-1)).toMatchObject({
      target: repository.target,
      title: "Clone github.com/o/api",
    });
    expect(pickerRows([], [], "@waiting", offered)).toEqual([]);
  });
  it("lets a provider own a query and offers a narrower query without changing its spelling", () => {
    const rows = pickerRows([], ["/work/github:Team/"], "github:Team/", {
      handled: true,
      choices: [
        { kind: "query", title: "Team", query: "github:Team/" },
        {
          kind: "clone",
          target: "github.com/Team/api",
          path: "github.com/Team/api",
          description: "An API",
        },
      ],
      truncated: false,
    });
    expect(rows.map((row) => row.kind)).toEqual(["query", "clone"]);
    expect(rows[0]).toMatchObject({ title: "Team", query: "github:Team/" });
    expect(rows[1]).toMatchObject({ detail: "An API" });
  });
  it("puts waiting conversations before newer work, and known folders after conversations", () => {
    const rows = pickerRows(
      [
        session("new", { started: 20 }),
        session("waiting", { waiting: true, state: "waiting", started: 2 }),
        session("old"),
      ],
      ["/repo", "/other", "/repo"],
      "",
    );
    expect(rows.map((row) => row.key)).toEqual([
      "scratch",
      "session:waiting",
      "session:new",
      "session:old",
      "folder:/repo",
      "folder:/other",
    ]);
  });
  it("matches ordered characters across names, codes and paths, including full-width input", () => {
    const sessions = [
      session("a", { title: "Authentication handlers", code: "a7x9", cwd: "/src/api" }),
      session("b", { title: "Billing" }),
    ];
    expect(pickerRows(sessions, [], "auth hdl").map((row) => row.key)).toEqual(["session:a"]);
    expect(pickerRows(sessions, [], "Ａ７Ｘ").map((row) => row.key)).toEqual(["session:a"]);
    expect(pickerRows([], ["/ghq/github.com/team/next-Adroit"], "gh nxtadr")).toHaveLength(1);
    expect(pickerRows(sessions, [], "impossible")).toEqual([]);
  });
  it("ranks compact boundary matches ahead of scattered path matches", () => {
    const rows = pickerRows([], ["/src/big-old-app", "/src/boa"], "boa");
    expect(rows.map((row) => row.cwd)).toEqual(["/src/boa", "/src/big-old-app"]);
  });
  it("prefers a folder's own name over characters scattered through its parents", () => {
    expect(
      pickerRows([], ["/b/team/project", "/many/segments/bt"], "bt").map((row) => row.cwd),
    ).toEqual(["/many/segments/bt", "/b/team/project"]);
  });
  it("filters session state without treating folder names or released records as waiting work", () => {
    const sessions = [
      session("waiting", { title: "API asks", waiting: true, state: "waiting" }),
      session("idle", { title: "API idle" }),
      session("working", { title: "API work", state: "working" }),
      session("stopped", { title: "API stopped", running: false, state: "stopped" }),
      session("released", {
        title: "API released",
        running: false,
        waiting: true,
        released: true,
        state: "released",
      }),
      session("sleeping", { title: "API sleeping", running: false, state: "sleeping" }),
    ];
    const keys = (query: string) =>
      pickerRows(sessions, ["/waiting/api"], query).map((row) => row.key);
    expect(keys("api @waiting")).toEqual(["session:waiting"]);
    expect(keys("@running api")).toEqual(["session:waiting", "session:idle", "session:working"]);
    expect(keys("@idle")).toEqual(["session:idle"]);
    expect(keys("@stopped")).toEqual(["session:stopped"]);
    expect(keys("@sleeping")).toEqual(["session:sleeping"]);
    expect(keys("@released")).toEqual(["session:released"]);
    expect(keys("@waiting @running")).toEqual(["session:waiting"]);
    expect(keys("@unknown")).toEqual([]);
  });
  it("lets a selection reach its original machine directory and execution", () => {
    const original = session("one", { cwd: "/src/日本語", title: "Name" });
    const [row] = pickerRows([original], [], "Name");
    expect(row).toMatchObject({ kind: "session", id: "one", cwd: original.cwd, title: "Name" });
  });
  it("includes the tree's workspaces and recent working directories once each", () => {
    const rows = pickerRows(
      [
        session("old", { cwd: "/repo/old", started: 1 }),
        session("new", { cwd: "/repo/new", worktree: "/repo/new", started: 20 }),
      ],
      ["/repo", "/ghq/project"],
      "",
    );
    expect(rows.filter((row) => row.kind === "folder").map((row) => row.cwd)).toEqual([
      "/repo/new",
      "/repo",
      "/repo/old",
      "/ghq/project",
    ]);
  });
});
