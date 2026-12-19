import { describe, expect, it } from "vitest";

import {
  addedAbout,
  applyWork,
  type Folder,
  MAX_FOLDERS,
  mayOpen,
  plainFolder,
  runCommand,
  stillOpen,
  treeRows,
  watchWork,
} from "./work.ts";

class FakeStream {
  readonly sent: unknown[] = [];
  closed = false;
  readonly #replies: Array<(reply: unknown) => void> = [];
  readonly #queued: unknown[] = [];

  async sendJson(message: unknown): Promise<void> {
    this.sent.push(message);
  }

  recvJson<Message>(): Promise<Message | undefined> {
    if (this.#queued.length > 0)
      return Promise.resolve(this.#queued.shift() as Message | undefined);
    return new Promise((resolve) => this.#replies.push((reply) => resolve(reply as Message)));
  }

  reply(reply: unknown): void {
    const waiting = this.#replies.shift();
    if (waiting) waiting(reply);
    else this.#queued.push(reply);
  }

  close(): void {
    this.closed = true;
  }
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("running an extension's command", () => {
  it("asks once and answers what the machine said", async () => {
    const stream = new FakeStream();
    const ran = runCommand(stream, "me.load", "refresh", { kind: "machine" });
    stream.reply({ op: "done", message: "read again" });

    expect(await ran).toEqual({ op: "done", message: "read again" });
    expect(stream.sent).toEqual([
      { extension: "me.load", id: "refresh", subject: { kind: "machine" } },
    ]);
    expect(stream.closed).toBe(true);
  });

  it("is refused when the machine ends the stream without answering", async () => {
    const stream = new FakeStream();
    const ran = runCommand(stream, "me.load", "refresh", { kind: "machine" });
    stream.reply(undefined);

    expect((await ran).op).toBe("refused");
  });

  it("sends what an item gave, and hands on the view it is answered with", async () => {
    const stream = new FakeStream();
    const ran = runCommand(stream, "me.hub", "open", { kind: "machine" }, { number: 12 });
    const view = { as: "markdown", markdown: "# Fix the login" };
    stream.reply({ op: "done", view });

    expect(await ran).toEqual({ op: "done", view });
    expect(stream.sent).toEqual([
      { extension: "me.hub", id: "open", subject: { kind: "machine" }, argument: { number: 12 } },
    ]);
  });
});

function listed(...names: Array<string>): Folder {
  return {
    state: "listed",
    entries: names.map((name) => ({
      name: name.replace(/\/$/, ""),
      directory: name.endsWith("/"),
    })),
    truncated: false,
  };
}

describe("what extensions add", () => {
  const load = { kind: "status" as const, id: "load", title: "Load", text: "1.2" };
  const machine = { kind: "machine" as const };
  const added = (extension: string, contributions: (typeof load)[]) => ({
    part: "added" as const,
    extension,
    subject: machine,
    contributions,
  });

  it("is kept by extension and subject, and taken away when none is added", () => {
    const shown = applyWork(
      { folders: new Map() },
      { op: "patch", changes: [added("me.b", [load]), added("me.a", [load])] },
    );

    expect(addedAbout(shown, machine).map((one) => one.extension)).toEqual(["me.a", "me.b"]);
    expect(addedAbout(shown, { kind: "session", id: "s" })).toEqual([]);

    const after = applyWork(shown, { op: "patch", changes: [added("me.a", [])] });
    expect(addedAbout(after, machine).map((one) => one.extension)).toEqual(["me.b"]);
    expect(applyWork(after, { op: "patch", changes: [added("me.b", [])] }).added).toBeUndefined();
  });

  it("about a worktree is kept apart from what is about another", () => {
    const at = (path: string) => ({ kind: "worktree" as const, path });
    const shown = applyWork(
      { folders: new Map() },
      {
        op: "patch",
        changes: [
          { part: "added", extension: "me.a", subject: at("/a"), contributions: [load] },
          { part: "added", extension: "me.a", subject: at("/b"), contributions: [load] },
        ],
      },
    );

    expect(addedAbout(shown, at("/a"))).toHaveLength(1);
  });
});

describe("what the work stream shows", () => {
  it("is nothing at first, then each patch applied in turn", () => {
    const first = applyWork(
      { folders: new Map() },
      {
        op: "patch",
        changes: [
          { part: "folder", path: "/a", folder: listed("x") },
          { part: "folder", path: "/b", folder: listed("y") },
        ],
      },
    );
    const next = applyWork(first, {
      op: "patch",
      changes: [
        { part: "folder", path: "/a" },
        { part: "folder", path: "/b", folder: listed("y", "z") },
      ],
    });

    expect([...first.folders.entries()]).toEqual([
      ["/a", listed("x")],
      ["/b", listed("y")],
    ]);
    expect([...next.folders.entries()]).toEqual([["/b", listed("y", "z")]]);
  });

  it("keeps the repository as last told, and none once told so", () => {
    const repository = {
      path: "/a",
      look: { at: "log" as const },
      shown: { state: "none" as const },
    };
    const told = applyWork(
      { folders: new Map() },
      {
        op: "patch",
        changes: [{ part: "repository", repository }],
      },
    );
    const kept = applyWork(told, {
      op: "patch",
      changes: [{ part: "folder", path: "/a", folder: listed() }],
    });
    const gone = applyWork(kept, { op: "patch", changes: [{ part: "repository" }] });

    expect(told.repository).toEqual(repository);
    expect(kept.repository).toEqual(repository);
    expect(gone.repository).toBeUndefined();
  });
});

describe("watching the work", () => {
  it("sends each sight and tells what is shown after each message", async () => {
    const stream = new FakeStream();
    const seen: string[][] = [];
    const watch = watchWork(stream);
    watch.watch((work) => seen.push([...work.folders.keys()]));

    watch.look({ folders: ["/a"] });
    stream.reply({ op: "patch", changes: [{ part: "folder", path: "/a", folder: listed("x") }] });
    await tick();
    watch.look({ folders: ["/a", "/b"] });
    stream.reply({ op: "patch", changes: [{ part: "folder", path: "/b", folder: listed() }] });
    await tick();

    expect(stream.sent).toEqual([{ folders: ["/a"] }, { folders: ["/a", "/b"] }]);
    expect(seen).toEqual([["/a"], ["/a", "/b"]]);
  });

  it("keeps what each part of the page looks at when another part looks elsewhere", () => {
    const stream = new FakeStream();
    const watch = watchWork(stream);
    const repository = { path: "/a", look: { at: "log" as const } };

    watch.look({ folders: ["/a"] });
    watch.look({ repository });
    watch.look({ folders: [] });
    watch.look({ repository: undefined });

    expect(stream.sent).toEqual([
      { folders: ["/a"] },
      { folders: ["/a"], repository },
      { folders: [], repository },
      { folders: [] },
    ]);
  });

  it("tells each watcher until it stops watching", async () => {
    const stream = new FakeStream();
    const watch = watchWork(stream);
    const one: number[] = [];
    const two: number[] = [];
    watch.watch((work) => one.push(work.folders.size));
    const stop = watch.watch((work) => two.push(work.folders.size));

    stream.reply({ op: "patch", changes: [{ part: "folder", path: "/a", folder: listed() }] });
    await tick();
    stop();
    stream.reply({ op: "patch", changes: [{ part: "folder", path: "/b", folder: listed() }] });
    await tick();

    expect(one).toEqual([1, 2]);
    expect(two).toEqual([1]);
  });

  it("ends with no reason when the machine ends the stream, and closes it", async () => {
    const stream = new FakeStream();
    const watch = watchWork(stream);

    stream.reply(undefined);

    await expect(watch.ended).resolves.toBeNull();
    expect(stream.closed).toBe(true);
  });

  it("tells nothing more once closed", async () => {
    const stream = new FakeStream();
    const seen: unknown[] = [];
    const watch = watchWork(stream);
    watch.watch((work) => seen.push(work));

    watch.close();
    stream.reply({ op: "patch", changes: [{ part: "folder", path: "/a", folder: listed() }] });

    await expect(watch.ended).resolves.toBeNull();
    expect(seen).toEqual([]);
  });
});

describe("the rows of a file tree", () => {
  it("lists the root's entries, and an open folder's entries under it", () => {
    const folders = new Map([
      ["/w", listed("src/", "README.md")],
      ["/w/src", listed("main.rs")],
    ]);

    expect(treeRows("/w", new Set(["/w/src"]), folders)).toEqual([
      { path: "/w/src", name: "src", depth: 0, directory: true, open: true },
      { path: "/w/src/main.rs", name: "main.rs", depth: 1, directory: false, open: false },
      { path: "/w/README.md", name: "README.md", depth: 0, directory: false, open: false },
    ]);
  });

  it("shows an open folder not yet read as loading, and one that could not be as why", () => {
    const folders = new Map<string, Folder>([
      ["/w", listed("a/", "b/")],
      ["/w/b", { state: "unreadable", reason: "denied" }],
    ]);

    expect(treeRows("/w", new Set(["/w/a", "/w/b"]), folders)).toEqual([
      { path: "/w/a", name: "a", depth: 0, directory: true, open: true },
      { path: "/w/a", name: "Loading…", depth: 1, directory: false, open: false, note: true },
      { path: "/w/b", name: "b", depth: 0, directory: true, open: true },
      { path: "/w/b", name: "denied", depth: 1, directory: false, open: false, note: true },
    ]);
  });

  it("says when a folder held more than was listed", () => {
    const folders = new Map<string, Folder>([
      ["/w", { state: "listed", entries: [{ name: "a", directory: false }], truncated: true }],
    ]);

    expect(treeRows("/w", new Set(), folders).at(-1)).toEqual({
      path: "/w",
      name: "More not shown",
      depth: 0,
      directory: false,
      open: false,
      note: true,
    });
  });

  it("joins names under the root folder without doubling the slash", () => {
    expect(treeRows("/", new Set(), new Map([["/", listed("etc/")]]))[0]?.path).toBe("/etc");
  });
});

describe("the folders still open", () => {
  it("are those the folder above still lists, with everything under them", () => {
    const folders = new Map([
      ["/w", listed("a/", "b/")],
      ["/w/a", listed("c/")],
      ["/w/b", listed()],
    ]);

    expect([...stillOpen("/w", new Set(["/w/a", "/w/a/c", "/w/b"]), folders)]).toEqual([
      "/w/a",
      "/w/a/c",
      "/w/b",
    ]);
  });

  it("leave out a folder gone from the one above, and every folder opened under it", () => {
    const folders = new Map([
      ["/w", listed("b/")],
      ["/w/a", listed("c/")],
      ["/w/b", listed()],
    ]);

    expect([...stillOpen("/w", new Set(["/w/a", "/w/a/c", "/w/b"]), folders)]).toEqual(["/w/b"]);
  });

  it("keep a folder while the one above is not read, cannot be, or lists only some", () => {
    const folders = new Map<string, Folder>([
      ["/w", listed("a/", "b/")],
      ["/w/b", { state: "unreadable", reason: "denied" }],
      ["/x", { state: "listed", entries: [], truncated: true }],
    ]);

    expect([...stillOpen("/w", new Set(["/w/a", "/w/a/c", "/w/b", "/w/b/d"]), folders)]).toEqual([
      "/w/a",
      "/w/a/c",
      "/w/b",
      "/w/b/d",
    ]);
    expect([...stillOpen("/x", new Set(["/x/y"]), folders)]).toEqual(["/x/y"]);
  });
});

describe("a folder's path", () => {
  it("has no slash at its end, but the root keeps its one", () => {
    expect(plainFolder("/w/")).toBe("/w");
    expect(plainFolder("/w//")).toBe("/w");
    expect(plainFolder("/w")).toBe("/w");
    expect(plainFolder("/")).toBe("/");
    expect(plainFolder("//")).toBe("/");
  });
});

describe("opening another folder", () => {
  it("is allowed while the sight, with its root, stays within the machine's bound", () => {
    const open = (count: number) => new Set(Array.from({ length: count }, (_, i) => `/w/${i}`));

    expect(mayOpen(open(MAX_FOLDERS - 2))).toBe(true);
    expect(mayOpen(open(MAX_FOLDERS - 1))).toBe(false);
  });
});

it("keeps the worktrees told of each workspace until they are no longer listed", () => {
  const told = (path: string, worktrees?: string[]) => ({
    op: "patch" as const,
    changes: [{ part: "worktrees" as const, path, ...(worktrees ? { worktrees } : {}) }],
  });
  const one = applyWork({ folders: new Map() }, told("/api", ["/api-wt/fix"]));
  const both = applyWork(one, told("/web", []));
  expect(both.worktrees).toEqual(
    new Map([
      ["/api", ["/api-wt/fix"]],
      ["/web", []],
    ]),
  );
  expect(applyWork(applyWork(both, told("/api")), told("/web")).worktrees).toBeUndefined();
});
