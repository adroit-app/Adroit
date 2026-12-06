import { describe, expect, it } from "vitest";

import {
  applyWork,
  type Folder,
  MAX_FOLDERS,
  mayOpen,
  plainFolder,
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

describe("what the work stream shows", () => {
  it("is nothing at first, then each patch applied in turn", () => {
    const first = applyWork(new Map(), {
      op: "patch",
      changes: [
        { part: "folder", path: "/a", folder: listed("x") },
        { part: "folder", path: "/b", folder: listed("y") },
      ],
    });
    const next = applyWork(first, {
      op: "patch",
      changes: [
        { part: "folder", path: "/a" },
        { part: "folder", path: "/b", folder: listed("y", "z") },
      ],
    });

    expect([...first.entries()]).toEqual([
      ["/a", listed("x")],
      ["/b", listed("y")],
    ]);
    expect([...next.entries()]).toEqual([["/b", listed("y", "z")]]);
  });
});

describe("watching the work", () => {
  it("sends each sight and tells what is shown after each message", async () => {
    const stream = new FakeStream();
    const seen: string[][] = [];
    const watch = watchWork(stream, (folders) => seen.push([...folders.keys()]));

    watch.look({ folders: ["/a"] });
    stream.reply({ op: "patch", changes: [{ part: "folder", path: "/a", folder: listed("x") }] });
    await tick();
    watch.look({ folders: ["/a", "/b"] });
    stream.reply({ op: "patch", changes: [{ part: "folder", path: "/b", folder: listed() }] });
    await tick();

    expect(stream.sent).toEqual([{ folders: ["/a"] }, { folders: ["/a", "/b"] }]);
    expect(seen).toEqual([["/a"], ["/a", "/b"]]);
  });

  it("ends with no reason when the machine ends the stream, and closes it", async () => {
    const stream = new FakeStream();
    const watch = watchWork(stream, () => {});

    stream.reply(undefined);

    await expect(watch.ended).resolves.toBeNull();
    expect(stream.closed).toBe(true);
  });

  it("tells nothing more once closed", async () => {
    const stream = new FakeStream();
    const seen: unknown[] = [];
    const watch = watchWork(stream, (folders) => seen.push(folders));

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
