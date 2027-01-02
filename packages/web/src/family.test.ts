import { describe, expect, it } from "vitest";
import { familyOf, markDelegating, possibleParents } from "./family.ts";
import type { Session } from "./sessions.ts";
import { sessionState } from "./tree-rows.ts";

const session = (code: string, more: Partial<Session> = {}): Session => ({
  id: `s-${code}`,
  code,
  cwd: "/w",
  workspace: "/w",
  worktree: "/w",
  agent: "claude",
  started: 0,
  running: true,
  waiting: false,
  state: "idle",
  ...more,
});
const under = (code: string) => ({ parent: { code, present: true } });
const codes = (sessions: readonly Session[]) => sessions.map((one) => one.code);

describe("a session's family", () => {
  it("is the one that manages it and those it manages", () => {
    const top = session("top");
    const mid = session("mid", under("top"));
    const low = session("low", under("mid"));
    const all = [top, mid, low, session("other")];
    expect(familyOf(mid, all)).toEqual({
      parent: { code: "top", session: top },
      children: [low],
    });
    expect(familyOf(top, all)).toEqual({ parent: null, children: [mid] });
  });

  it("names a parent no longer listed by its code alone", () => {
    expect(familyOf(session("a", under("gone")), []).parent).toEqual({
      code: "gone",
      session: undefined,
    });
  });

  it("leaves out children that were closed, and counts a continued one once", () => {
    const all = [
      session("done", { ...under("top"), running: false, state: "stopped" }),
      session("a", { ...under("top"), id: "before", running: false, state: "failed", started: 1 }),
      session("a", { ...under("top"), id: "after", started: 2 }),
    ];
    expect(familyOf(session("top"), all).children.map((one) => one.id)).toEqual(["after"]);
  });
});

describe("a parent at rest", () => {
  const stands = (...all: Session[]) =>
    Object.fromEntries(markDelegating(all).map((one) => [one.code, sessionState(one)]));
  const asleep = { running: false, state: "sleeping" } as const;

  it.each<[string, Partial<Session>]>([
    ["works", { state: "working" }],
    ["starts", { state: "starting" }],
    ["left work running in the background", { background: true }],
  ])("has its children working while one %s", (_, child) => {
    const all = [session("top"), session("idle", under("top"))];
    expect(stands(...all, session("a", { ...under("top"), ...child })).top).toBe("delegating");
  });

  it.each<[string, Partial<Session>]>([
    ["is idle", {}],
    ["completed", { ending: "finished", unread: true }],
    ["asks", { state: "waiting", waiting: true }],
    ["asks in the middle of its turn", { state: "working", waiting: true }],
    ["ended its turn with a question", { ending: "asked" }],
    ["sleeps", asleep],
    ["failed", { state: "failed" }],
    ["was interrupted", { running: false, state: "suspended" }],
    ["is closed", { running: false, state: "stopped" }],
    ["went on elsewhere", { running: false, state: "released", released: true }],
  ])("has none working when its only child %s", (_, child) => {
    expect(stands(session("top"), session("a", { ...under("top"), ...child })).top).toBe("idle");
  });

  it("has them working while only a child of its child does", () => {
    const low = session("low", { ...under("mid"), state: "working" });
    for (const mid of [{}, asleep])
      expect(stands(session("top"), session("mid", { ...under("top"), ...mid }), low)).toEqual({
        top: "delegating",
        mid: "delegating",
        low: "run",
      });
    const asks = session("mid", { ...under("top"), ending: "asked" });
    expect(stands(session("top"), asks, low)).toMatchObject({ top: "idle", mid: "wait" });
  });

  it("follows its children though nothing of its own changes", () => {
    const top = session("top", { ending: "finished", completed: 2 });
    const child = (state: Session["state"]) => session("a", { ...under("top"), state });
    expect(stands(top, child("idle")).top).toBe("done");
    expect(stands(top, child("working")).top).toBe("delegating");
    expect(stands(top, child("failed")).top).toBe("done");
  });

  it("takes nothing for work from the earlier session of a child that goes on in a later one", () => {
    const before = { ...under("top"), id: "before", running: false, started: 1 };
    const after = session("a", { ...under("top"), id: "after", started: 2 });
    expect(stands(session("top"), after, session("a", { ...before, state: "starting" })).top).toBe(
      "idle",
    );
  });

  it("is found though sessions answer to each other in a ring, or to one not listed", () => {
    const ring = [session("a", under("b")), session("b", under("a"))];
    expect(stands(...ring)).toEqual({ a: "idle", b: "idle" });
    expect(stands(...ring, session("c", { ...under("a"), state: "working" }))).toEqual({
      a: "delegating",
      b: "delegating",
      c: "run",
    });
    expect(stands(session("a", { ...under("gone"), state: "working" }))).toEqual({ a: "run" });
  });
});

describe("the sessions that may manage one", () => {
  it("are neither itself, nor any that answers to it, nor closed", () => {
    const me = session("me");
    const all = [
      me,
      session("child", under("me")),
      session("grandchild", under("child")),
      session("closed", { running: false, state: "stopped" }),
      session("asleep", { running: false, state: "sleeping" }),
      session("free"),
    ];
    expect(codes(possibleParents(me, all))).toEqual(["asleep", "free"]);
  });

  it("are those of its workspace first, then the latest started", () => {
    const all = [
      session("far", { workspace: "/x", started: 9 }),
      session("old", { started: 1 }),
      session("new", { started: 2 }),
    ];
    expect(codes(possibleParents(session("me"), all))).toEqual(["new", "old", "far"]);
  });
});
