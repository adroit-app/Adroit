import { describe, expect, it } from "vitest";
import type { RepositoryChoices } from "./folders.ts";
import { resourceKey } from "./layout.ts";
import {
  addressed,
  fileItems,
  type PickerPlace,
  type PickerSources,
  pageRows,
  pathRows,
  pickable,
  pickerItems,
  pickerQuery,
  pickerRows,
  repositoryQuery,
} from "./picker.ts";
import type { Session } from "./sessions.ts";
import type { Listed } from "./tree-programs.ts";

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
const place = (fields: Partial<PickerPlace> = {}): PickerPlace => ({
  key: "here",
  name: "studio",
  sessions: [],
  programs: [],
  folders: [],
  home: null,
  ...fields,
});
const terminal = (id: string, fields: Partial<Listed> = {}): Listed => ({
  id,
  title: null,
  cwd: "/repo",
  running: true,
  rows: 24,
  cols: 80,
  host: "here",
  resource: { kind: "terminal", machine: "here", id },
  ...fields,
});
const sources = (fields: Partial<PickerSources> = {}): PickerSources => ({
  places: [place()],
  actions: [],
  visited: [],
  ...fields,
});
const find = (from: Partial<PickerSources>, typed: string, offered?: RepositoryChoices) => {
  const all = sources(from);
  const items = [...pickerItems(all), ...(all.files ? fileItems(all.files, all) : [])];
  return pickerRows(items, pickerQuery(typed), offered);
};
const keys = (from: Partial<PickerSources>, typed: string) =>
  find(from, typed).rows.map((row) => row.key);
const key = (id: string) => resourceKey({ kind: "session", machine: "here", id });

describe("the picker", () => {
  it("ranks a folder of the name typed ahead of the sessions that work in it", () => {
    const places = [
      place({
        sessions: [
          session("logo", {
            cwd: "/ghq/adroit-app/Adroit",
            workspace: "/ghq/adroit-app/Adroit",
            worktree: "/ghq/adroit-app/Adroit",
            title: "Draw the logo",
            started: 9,
          }),
        ],
        folders: ["/ghq/adroit-app/adroit-chat", "/ghq/arto-app/arto"],
      }),
    ];
    expect(keys({ places }, "adroit")).toEqual([
      "folder:/ghq/adroit-app/Adroit",
      "folder:/ghq/adroit-app/adroit-chat",
      "session:logo",
    ]);
    expect(keys({ places }, "arto")).toEqual(["folder:/ghq/arto-app/arto"]);
  });

  it("finds sessions by name, code, agent and folder, together", () => {
    const places = [
      place({
        sessions: [
          session("a", { title: "新ロゴに更新", code: "a7x9", agent: "claude", cwd: "/src/brand" }),
          session("b", { title: "Billing", code: "b2c3", agent: "codex", cwd: "/src/pay" }),
        ],
      }),
    ];
    const sessions = (typed: string) =>
      keys({ places }, typed).filter((one) => one.startsWith("session:"));
    expect(sessions("brand ロゴ")).toEqual(["session:a"]);
    expect(sessions("Ａ７Ｘ")).toEqual(["session:a"]);
    expect(sessions("codex")).toEqual(["session:b"]);
    expect(sessions("nowhere")).toEqual([]);
  });

  it("finds running terminals and editors by name, program and file", () => {
    const programs = [
      terminal("dev", { name: "Dev server", program: "bun" }),
      terminal("over", { name: "Dev over", running: false }),
      terminal("vim", {
        title: "main.ts",
        editor: "Neovim",
        editing: { editor: "Neovim", path: "/repo/src/main.ts" },
      }),
    ];
    const places = [place({ programs })];
    expect(find({ places }, "dev").rows.map((row) => row.title)).toEqual(["Dev server"]);
    expect(find({ places }, "bun").rows.map((row) => row.title)).toEqual(["Dev server"]);
    expect(find({ places }, "src main").rows.map((row) => row.path)).toEqual(["/repo/src/main.ts"]);
  });

  it("offers the work of every environment, told apart and found by its name", () => {
    const places = [
      place({ sessions: [session("near")], folders: ["/src/api"] }),
      place({ key: "far", name: "mini", sessions: [session("away")], folders: ["/src/api"] }),
    ];
    expect(keys({ places }, "api")).toEqual(["folder:/src/api", "folder:/src/api@far"]);
    expect(find({ places }, "mini away").rows[0]).toMatchObject({
      key: "session:away",
      place: "far",
      facts: ["test", "mini"],
    });
    expect(keys({ places: [place({ sessions: [session("near")] })] }, "studio")).toEqual([]);
  });

  it("finds files by name and path once something is typed, after what else matches as well", () => {
    const from = {
      places: [place({ sessions: [session("s", { title: "Settings page" })] })],
      files: { place: "here", root: "/repo", paths: ["web/settings.ts", "docs/web.md"] },
      actions: [{ action: "settings.open" as const, does: "Open Settings", keys: "Mod+," }],
    };
    expect(keys(from, "settings")).toEqual([
      "session:s",
      "action:settings.open",
      "file:/repo/web/settings.ts",
    ]);
    expect(find(from, "web settings.ts").rows).toMatchObject([
      { kind: "file", file: "/repo/web/settings.ts", cwd: "/repo/web" },
    ]);
    expect(keys(from, "").some((one) => one.startsWith("file:"))).toBe(false);
  });

  it("finds actions by what they do and by name, and alone after >", () => {
    const from = {
      places: [place({ sessions: [session("s", { title: "Split the pane work" })] })],
      actions: [
        { action: "pane.split_right" as const, does: "Split the pane to the right" },
        {
          action: "terminal.new" as const,
          does: "Open a terminal in the directory shown, in place of the pane",
          keys: "Mod+t",
        },
      ],
    };
    expect(keys(from, "split pane")).toContain("action:pane.split_right");
    expect(find(from, "new term").rows).toMatchObject([
      { action: "terminal.new", title: "Open a terminal in the directory shown", keys: "Mod+t" },
    ]);
    expect(keys(from, "> split")).toEqual(["action:pane.split_right"]);
    expect(keys(from, ">")).toEqual(["action:pane.split_right", "action:terminal.new", "scratch"]);
    expect(keys(from, "").some((one) => one.startsWith("action:"))).toBe(false);
  });

  it("offers no action that only means something where the keys are, or by a tab's number", () => {
    expect(
      (["cursor.down", "picker.open", "tab.3", "details.tab_1", "prompt.leave"] as const).some(
        pickable,
      ),
    ).toBe(false);
    expect((["pane.close", "tab.next", "settings.open"] as const).every(pickable)).toBe(true);
  });

  it("starts with what waits, then what was shown, other work and folders", () => {
    const places = [
      place({
        sessions: [
          session("new", { started: 20 }),
          session("older", { started: 10 }),
          session("asks", { waiting: true, state: "waiting", started: 2 }),
          session("before", { started: 3 }),
          session("now", { started: 4 }),
        ],
        folders: ["/other"],
      }),
    ];
    const from = { places, visited: [key("now"), key("before")], shown: key("now") };
    expect(keys(from, "")).toEqual([
      "session:asks",
      "session:before",
      "session:now",
      "session:new",
      "session:older",
      "scratch",
      "folder:/repo",
      "folder:/other",
    ]);
  });

  it("stands first on what was shown before, so opening it again goes back", () => {
    const sessions = [
      session("asks", { waiting: true, state: "waiting" }),
      session("before"),
      session("now"),
    ];
    const places = [place({ sessions })];
    const back = find({ places, visited: [key("now"), key("before")], shown: key("now") }, "");
    expect(back.rows[back.start]?.key).toBe("session:before");
    const fresh = find({ places, visited: [key("now")], shown: key("now") }, "");
    expect(fresh.start).toBe(0);
  });

  it("goes back from a file to what was shown before it", () => {
    const file = resourceKey({ kind: "file", machine: "here", path: "/repo/now.png" });
    const back = find(
      {
        places: [place({ sessions: [session("before")] })],
        files: { place: "here", root: "/repo", paths: ["now.png"] },
        visited: [file, key("before")],
        shown: file,
      },
      "",
    );
    expect(back.rows[back.start]?.key).toBe("session:before");
  });

  it("offers a file open in an editor once, as the editor", () => {
    const editor = terminal("vim", {
      title: "main.ts",
      editor: "Neovim",
      editing: { editor: "Neovim", path: "/repo/main.ts" },
    });
    const files = { place: "here", root: "/repo", paths: ["main.ts", "main.css"] };
    const { rows } = find({ places: [place({ programs: [editor] })], files }, "main");
    expect(rows.map((row) => [row.kind, row.title])).toEqual([
      ["program", "main.ts"],
      ["file", "main.css"],
    ]);
  });

  it("goes back to a file last previewed, through the editor it is open in", () => {
    const path = "/repo/main.ts";
    const editor = terminal("vim", { editor: "Neovim", editing: { editor: "Neovim", path } });
    const back = find(
      {
        places: [place({ sessions: [session("now"), session("older")], programs: [editor] })],
        files: { place: "here", root: "/repo", paths: ["main.ts"] },
        visited: [
          key("now"),
          resourceKey({ kind: "file", machine: "here", path }),
          key("older"),
          resourceKey(editor.resource),
        ],
        shown: key("now"),
      },
      "",
    );
    expect(back.rows[back.start]?.kind).toBe("program");
  });

  it("puts what was shown lately first among equal matches", () => {
    const sessions = [
      session("a", { title: "Fix the login", started: 9 }),
      session("b", { title: "Fix the logout", started: 1 }),
    ];
    const places = [place({ sessions })];
    expect(keys({ places }, "fix")).toEqual(["session:a", "session:b"]);
    expect(keys({ places, visited: [key("b")] }, "fix")).toEqual(["session:b", "session:a"]);
  });

  it("filters sessions by state, taking no folder or released record for waiting work", () => {
    const sessions = [
      session("waiting", { title: "API asks", waiting: true, state: "waiting", started: 6 }),
      session("idle", { title: "API idle", started: 5 }),
      session("working", { title: "API work", state: "working", started: 4 }),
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
    const places = [place({ sessions, folders: ["/waiting/api"] })];
    const filtered = (typed: string) => keys({ places }, typed);
    expect(filtered("api @waiting")).toEqual(["session:waiting"]);
    expect(filtered("@running api")).toEqual([
      "session:waiting",
      "session:idle",
      "session:working",
    ]);
    expect(filtered("@idle")).toEqual(["session:idle"]);
    expect(filtered("@stopped")).toEqual(["session:stopped"]);
    expect(filtered("@sleeping")).toEqual(["session:sleeping"]);
    expect(filtered("@released")).toEqual(["session:released"]);
    expect(filtered("@waiting @running")).toEqual(["session:waiting"]);
    expect(filtered("@unknown")).toEqual([]);
  });

  it("offers each folder worked in once, its scratch folders never", () => {
    const places = [
      place({
        sessions: [
          session("new", { cwd: "/repo/new", worktree: "/repo/new", started: 20 }),
          session("old", { cwd: "/repo/old", started: 1 }),
          session("s", {
            cwd: "/scratch/x",
            workspace: "/scratch/x",
            worktree: "/scratch/x",
            scratch: { root: "/scratch", directory: "/scratch/x", temporary: true },
          }),
        ],
        folders: ["/repo", "/ghq/project"],
      }),
    ];
    const folders = keys({ places }, "").filter((one) => one.startsWith("folder:"));
    expect([...folders].sort()).toEqual([
      "folder:/ghq/project",
      "folder:/repo",
      "folder:/repo/new",
      "folder:/repo/old",
    ]);
  });

  it("does not let the home folder's name find everything under it", () => {
    const places = [place({ home: "/Users/me", folders: ["/Users/me/src/api"] })];
    expect(keys({ places }, "me")).toEqual([]);
    expect(find({ places }, "src").rows[0]).toMatchObject({
      path: "~/src/api",
      cwd: "/Users/me/src/api",
    });
  });
});

describe("repositories elsewhere", () => {
  const clone = {
    kind: "clone" as const,
    target: "https://github.com/o/api",
    path: "github.com/o/api",
  };
  const from = { places: [place({ folders: ["/ghq/github.com/o/api-copy"] })] };

  it("come after what matches here", () => {
    const { rows } = find(from, "github.com/o/api", {
      handled: false,
      choices: [clone],
      truncated: false,
    });
    expect(rows.map((row) => row.kind)).toEqual(["folder", "clone"]);
    expect(rows.at(-1)).toMatchObject({ target: clone.target, title: "Clone github.com/o/api" });
  });

  it("stand alone where an extension takes the query as its own", () => {
    const { rows } = find(
      { places: [place({ folders: ["/work/github:Team/"] })] },
      "github:Team/",
      {
        handled: true,
        choices: [
          { kind: "query", title: "Team", query: "github:Team/" },
          { ...clone, description: "An API" },
        ],
        truncated: false,
      },
    );
    expect(rows.map((row) => row.kind)).toEqual(["query", "clone"]);
    expect(rows[0]).toMatchObject({ title: "Team", query: "github:Team/" });
    expect(rows[1]).toMatchObject({ facts: ["An API"] });
  });

  it("are asked for by words alone, and waited for only where the words address them", () => {
    expect(["api", "github:Team/"].map(repositoryQuery)).toEqual([true, true]);
    expect(["@idle api", "> split", "~/src", "/src"].some(repositoryQuery)).toBe(false);
    expect(addressed("github:Team/")).toBe(true);
    expect(addressed("fix login")).toBe(false);
  });
});

describe("a path typed", () => {
  const here = place({ home: "/Users/me", folders: ["/Users/me/src/api", "/work/api"] });
  const items = pickerItems(sources({ places: [here] }));
  const listed = {
    folder: "/Users/me/src",
    entries: [
      { name: "app", directory: true },
      { name: "api", directory: true },
      { name: "a.md", directory: false },
      { name: ".apart", directory: true },
      { name: "web", directory: true },
    ],
  };
  const paths = (typed: string, held?: typeof listed) =>
    pathRows(items, typed, here, held).map((row) => (row.kind === "file" ? row.file : row.cwd));

  it("offers what it begins to name, folders first and hidden ones only after a dot", () => {
    expect(paths("~/src/a", listed)).toEqual([
      "/Users/me/src/app",
      "/Users/me/src/api",
      "/Users/me/src/a.md",
    ]);
    expect(paths("~/src/.a", listed)).toEqual(["/Users/me/src/.apart"]);
  });

  it("puts what it names whole first, and the folder itself when it ends in a slash", () => {
    expect(paths("/Users/me/src/api", listed)[0]).toBe("/Users/me/src/api");
    expect(paths("~/src/", listed)[0]).toBe("/Users/me/src");
  });

  it("offers the known folders it leads to before the machine answers", () => {
    expect(paths("~/sr")).toEqual(["/Users/me/src/api"]);
    expect(paths("/wo")).toEqual(["/work/api"]);
  });
});

describe("a page typed", () => {
  const places = [place({ key: "here", name: "studio" }), place({ key: "there", name: "builder" })];

  it("is offered on each machine that may serve it, the window's own first", () => {
    const rows = pageRows("localhost:5173/a", places);
    expect(rows.map((row) => [row.place, row.kind === "page" && row.url, ...row.facts])).toEqual([
      ["here", "http://localhost:5173/a", "Served on studio"],
      ["there", "http://localhost:5173/a", "Served on builder"],
    ]);
  });

  it("is offered once when it is on the web", () =>
    expect(pageRows("https://example.com/", places).map((row) => row.place)).toEqual(["here"]));

  it("is looked up neither as an extension's address nor in its repositories", () => {
    expect(addressed("localhost:5173")).toBe(false);
    expect(repositoryQuery("localhost:5173")).toBe(false);
    expect(addressed("github:owner/")).toBe(true);
  });

  it("is still looked up when it is on the web, where it may name a repository", () => {
    expect(addressed("https://github.com/owner/name")).toBe(true);
    expect(repositoryQuery("https://github.com/owner/name")).toBe(true);
  });

  it("is not seen in other words", () => expect(pageRows("fix login", places)).toEqual([]));
});
