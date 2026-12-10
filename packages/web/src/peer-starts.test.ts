import { describe, expect, it } from "vitest";
import { PeerStarts } from "./peer-starts.ts";
import { type JsonChannel, type Session, watchSessions } from "./sessions.ts";

const parent = { id: "parent" };
const first = { id: "first", reveal_from: "abcd" };
const second = { id: "second", reveal_from: "abcd" };

describe("foreground peer starts in one window", () => {
  it("does not replay foreground openings present in the initial list", () => {
    const starts = new PeerStarts();
    expect(starts.observe([first, parent], "abcd", true)).toEqual([]);
    expect(starts.observe([first, parent], "abcd", true)).toEqual([]);
  });

  it("reveals a new foreground child of the visible parent once", () => {
    const starts = new PeerStarts();
    starts.observe([parent], "abcd", true);
    expect(starts.observe([first, parent], "abcd", true)).toEqual(["first"]);
    expect(starts.observe([first, parent], "abcd", true)).toEqual([]);
    starts.observe([parent], "abcd", true);
    expect(starts.observe([first, parent], "abcd", true)).toEqual([]);
  });

  it("notices an attention hint that arrives after its session was first listed", () => {
    const starts = new PeerStarts();
    starts.observe([{ id: "first" }, parent], "abcd", true);
    expect(starts.observe([first, parent], "abcd", true)).toEqual(["first"]);
  });

  it("leaves background starts and another selected conversation alone", () => {
    const starts = new PeerStarts();
    starts.observe([parent], "abcd", true);
    expect(starts.observe([{ id: "background" }, first, parent], "different", true)).toEqual([]);
    expect(starts.observe([first, parent], "abcd", true)).toEqual([]);
  });

  it("never defers a focus change from a hidden, unfocused or blocked window", () => {
    const starts = new PeerStarts();
    starts.observe([parent], "abcd", true);
    expect(starts.observe([first, parent], "abcd", false)).toEqual([]);
    expect(starts.observe([first, parent], "abcd", true)).toEqual([]);
  });

  it("opens a batch oldest first so its newest child is selected last", () => {
    const starts = new PeerStarts();
    starts.observe([parent], "abcd", true);
    expect(starts.observe([second, first, parent], "abcd", true)).toEqual(["first", "second"]);
  });

  it("keeps the server's chronological tie order through the real session watcher", async () => {
    const source: Session = {
      id: "parent",
      code: "abcd",
      cwd: "/work",
      workspace: "/work",
      worktree: "/work",
      agent: "test",
      started: 0,
      running: true,
      waiting: false,
    };
    const replies = [
      { op: "sessions", sessions: [source] },
      {
        op: "sessions",
        sessions: [
          source,
          { ...source, ...first, started: 1 },
          { ...source, ...second, started: 1 },
        ],
      },
    ];
    const channel: JsonChannel = {
      async sendJson() {},
      async recvJson<Message>() {
        return replies.shift() as Message | undefined;
      },
      close() {},
    };
    const starts = new PeerStarts();
    const opened: string[] = [];
    const watching = watchSessions(channel, (listed) =>
      opened.push(...starts.observe(listed, "abcd", true)),
    );
    await watching.ended;
    expect(opened).toEqual(["first", "second"]);
  });
});
