import { describe, expect, it } from "vitest";
import { ahead, readTimeline, type Status, type Tree, unfinished } from "./timeline.ts";

describe("a retained timeline", () => {
  it("reads a reply across Link message boundaries and releases its stream", async () => {
    const pieces = ['{"op":"timeline","tr', 'ees":[]}\n'];
    let closed = false;
    let request: unknown;
    const trees = await readTimeline(
      {
        sendJson: async (value) => {
          request = value;
        },
        finish() {},
        recv: async () => {
          const text = pieces.shift();
          return text === undefined ? undefined : new TextEncoder().encode(text);
        },
        close() {
          closed = true;
        },
      },
      "abcd",
    );
    expect(trees).toEqual([]);
    expect(request).toEqual({ op: "read", session: "abcd" });
    expect(closed).toBe(true);
  });
});

const tree = (title: string, status: Status, ...children: Tree[]): Tree => ({
  task: { id: title, parent: null, title, status, weight: 1, description: null, note: null },
  status,
  progress: { pending: 0, in_progress: 0, completed: 0, blocked: 0 },
  leaves: 1,
  leaves_done: 0,
  started_ms: 0,
  ended_ms: null,
  history: [],
  children,
});

describe("what a goal has left", () => {
  const titles = (trees: readonly Tree[]) => trees.map((one) => one.task.title);
  const goal = tree(
    "goal",
    "in_progress",
    tree("found", "completed"),
    tree("later", "pending"),
    tree("build", "in_progress", tree("typed", "completed"), tree("tested", "in_progress")),
    tree("shipped", "pending", tree("reviewed", "pending"), tree("merged", "pending")),
    tree("stuck", "blocked"),
    tree("dropped", "completed", tree("never done", "pending")),
  );

  it("names what is under way and blocked first, then what comes, and counts the rest", () => {
    const left = ahead(goal, 3);
    expect(titles(left.next)).toEqual(["tested", "stuck", "later"]);
    expect([left.more, left.done]).toEqual([2, 3]);
  });
  it("leaves out nothing that is under way, however few are asked for", () => {
    expect(titles(ahead(goal, 1).next)).toEqual(["tested", "stuck"]);
  });
  it("is told of goals not finished, the last one set first", () => {
    expect(
      titles(unfinished([tree("a", "pending"), tree("b", "completed"), tree("c", "blocked")])),
    ).toEqual(["c", "a"]);
  });
});
