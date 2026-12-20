import { type Entry, initialState, type ToolEntry, type TurnEntry } from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { askedPrompts, patchLines, plainWords } from "./asked-prompts.ts";

const text = (text: string) => ({ type: "text" as const, text });
const user = (id: string, said: string, time?: number, takenIn = false): Entry => ({
  kind: "user",
  id,
  content: [text(said)],
  ...(time === undefined ? {} : { at: { time, agent: true } }),
  ...(takenIn ? { takenIn: true as const } : {}),
});
const agent = (id: string, said: string): Entry => ({ kind: "agent", id, content: [text(said)] });
const turn = (id: string, over: Partial<TurnEntry> = {}): TurnEntry => ({
  kind: "turn",
  id,
  outcome: "ended",
  stopReason: null,
  usage: null,
  error: null,
  thinkingTokens: null,
  ...over,
});
const ran = (startedAt: number, endedAt: number | null) => ({
  times: { startedAt, endedAt, agent: true },
});
const edit = (id: string, path: string, patch: string | null, over: Partial<ToolEntry> = {}) => ({
  kind: "tool" as const,
  id,
  title: "Edit",
  name: null,
  toolKind: "edit" as const,
  status: "completed" as const,
  content: [
    {
      type: "diff" as const,
      changes: [{ operation: "modify" as const, path }],
      ...(patch === null ? {} : { patch: { format: "git_patch" as const, text: patch } }),
    },
  ],
  locations: [],
  rawInput: null,
  rawOutput: null,
  ...over,
});
const read = (entries: Entry[], subagents = {}) =>
  askedPrompts({ ...initialState("main"), entries, subagents });

describe("the prompts of a conversation", () => {
  it("tells when each was asked, how its work ended and how long it took", () => {
    const [first, second] = read([
      user("u1", "one", 1000),
      turn("t1", ran(1000, 36_000)),
      user("u2", "two", 50_000),
      turn("t2", { outcome: "running", ...ran(50_000, null) }),
    ]);
    expect(first).toMatchObject({ id: "u1", at: 1000, outcome: "ended", took: 35_000 });
    expect(second).toMatchObject({ outcome: "running", took: null, startedAt: 50_000 });
  });
  it("counts the work the agent took up again by itself with the prompt before it", () => {
    const [only] = read([
      user("u1", "one"),
      turn("t1", ran(0, 10_000)),
      turn("t2", { outcome: "failed", ...ran(60_000, 65_000) }),
    ]);
    expect(only).toMatchObject({ outcome: "failed", took: 15_000 });
  });
  it("has no length while one of its stretches has none known", () => {
    const [only] = read([user("u1", "one"), turn("t1", ran(0, 10_000)), turn("t2")]);
    expect(only?.took).toBeNull();
  });
  it("says why the work failed", () => {
    const error = { summary: "Overloaded", code: 1, message: "x", data: null };
    const [only] = read([user("u1", "one"), turn("t1", { outcome: "failed", error })]);
    expect(only?.failure).toBe("Overloaded");
  });
  it("goes by the work a prompt was taken into, and by none when nothing followed it", () => {
    const [, into] = read([
      user("u1", "one"),
      turn("t1", { outcome: "running", ...ran(0, null) }),
      user("u2", "and this", 5000, true),
      agent("a1", "yes"),
    ]);
    expect(into).toMatchObject({ outcome: "running", takenIn: true, startedAt: null, took: null });
    const [, left] = read([user("u1", "one"), turn("t1"), user("u2", "left", 5000, true)]);
    expect(left).toMatchObject({ outcome: null, takenIn: true });
  });
  it("keeps the last thing the agent said of each", () => {
    const [first, second] = read([
      user("u1", "one"),
      turn("t1"),
      agent("a1", "Looking"),
      agent("a2", "It is set in config.ts"),
      user("u2", "two"),
    ]);
    expect(first?.answer).toBe("It is set in config.ts");
    expect(second?.answer).toBeNull();
  });
  it("counts the lines changed in each file, over every edit of it", () => {
    const [only] = read([
      user("u1", "one"),
      turn("t1"),
      edit("e1", "/w/a.ts", "--- a/a.ts\n+++ b/a.ts\n@@ -1,2 +1,3 @@\n one\n-two\n+2\n+3\n"),
      edit("e2", "/w/a.ts", "@@ -9 +9 @@\n---- old\n++++ new\n"),
      edit("e3", "/w/b.ts", null),
      edit("e4", "/w/never.ts", "@@ -1 +1 @@\n-a\n+b\n", { status: "failed" }),
    ]);
    expect(only?.files).toMatchObject([
      { path: "/w/a.ts", added: 3, removed: 2, entry: "e2" },
      { path: "/w/b.ts", added: null, removed: null, entry: "e3" },
    ]);
  });
  it("gives each file of a patch over several its own part", () => {
    const patch =
      "diff --git a/x.ts b/x.ts\n--- a/x.ts\n+++ b/x.ts\n@@ -1 +1 @@\n-a\n+b\n" +
      "diff --git a/y.ts b/y.ts\n--- /dev/null\n+++ b/y.ts\n@@ -0,0 +1,2 @@\n+c\n+d\n";
    const one = edit("e1", "", patch);
    one.content = [
      {
        type: "diff",
        changes: [
          { operation: "modify", path: "/w/x.ts" },
          { operation: "add", path: "/w/y.ts" },
        ],
        patch: { format: "git_patch", text: patch },
      },
    ];
    const [only] = read([user("u1", "one"), turn("t1"), one]);
    expect(only?.files).toMatchObject([
      { path: "/w/x.ts", added: 1, removed: 1 },
      { path: "/w/y.ts", added: 2, removed: 0 },
    ]);
  });
  it("tells files of the same name in nested folders apart", () => {
    const patch =
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n" +
      "diff --git a/dir/a.ts b/dir/a.ts\n--- /dev/null\n+++ b/dir/a.ts\n@@ -0,0 +1,2 @@\n+c\n+d\n";
    const one = edit("e1", "", patch);
    one.content = [
      {
        type: "diff",
        changes: [
          { operation: "modify", path: "/w/a.ts" },
          { operation: "add", path: "/w/dir/a.ts" },
        ],
        patch: { format: "git_patch", text: patch },
      },
    ];
    const [only] = read([user("u1", "one"), turn("t1"), one]);
    expect(only?.files).toMatchObject([
      { path: "/w/a.ts", added: 1, removed: 1 },
      { path: "/w/dir/a.ts", added: 2, removed: 0 },
    ]);
  });
  it("takes no changed line for the name of a file", () => {
    const patch =
      "diff --git a/a.ts b/a.ts\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-a\n+b\n" +
      "diff --git a/notes b/notes\n--- a/notes\n+++ b/notes\n@@ -1 +1,3 @@\n c\n+d\n+++ w/a.ts\n";
    const one = edit("e1", "", patch);
    one.content = [
      {
        type: "diff",
        changes: [
          { operation: "modify", path: "/w/a.ts" },
          { operation: "modify", path: "/w/notes" },
        ],
        patch: { format: "git_patch", text: patch },
      },
    ];
    const [only] = read([user("u1", "one"), turn("t1"), one]);
    expect(only?.files).toMatchObject([
      { path: "/w/a.ts", added: 1, removed: 1 },
      { path: "/w/notes", added: 2, removed: 0 },
    ]);
  });
  it("counts what a subagent changed with the prompt that had it started", () => {
    const explore = {
      sessionId: "s",
      title: null,
      description: null,
      activity: "idle",
      terminals: {},
      entries: [edit("e1", "/w/a.ts", "@@ -1 +1 @@\n-a\n+b\n")],
    };
    const [only] = read([user("u1", "one"), turn("t1"), { kind: "subagent", id: "s" }], {
      s: explore,
    });
    expect(only?.files).toMatchObject([{ path: "/w/a.ts", added: 1, removed: 1, entry: "s" }]);
  });
  it("keeps the images sent with a prompt", () => {
    const image = { type: "image" as const, mimeType: "image/png", data: "AAA" };
    const [only] = read([{ kind: "user", id: "u1", content: [text("see"), image] }]);
    expect(only?.images).toEqual([{ mimeType: "image/png", data: "AAA" }]);
  });
});

describe("a patch's lines", () => {
  it("leaves out the names of the files, and tells a changed line from a heading", () => {
    expect(patchLines("--- a/x\n+++ b/x\n@@ -1,2 +1,1 @@ fn\n same\n--- gone\n")).toEqual([
      { kind: "hunk", text: "@@ -1,2 +1,1 @@ fn" },
      { kind: "context", text: " same" },
      { kind: "removed", text: "--- gone" },
    ]);
  });
});

describe("an answer in plain words", () => {
  it("drops the marks of Markdown and keeps what they mark", () => {
    expect(plainWords("## Done\n\nSee **`a.ts`** and [the spec](https://example.com/a).")).toBe(
      "Done\n\nSee a.ts and the spec.",
    );
  });
});
