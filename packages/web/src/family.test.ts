import { describe, expect, it } from "vitest";
import { familyOf, possibleParents } from "./family.ts";
import type { Session } from "./sessions.ts";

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
