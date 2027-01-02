import { describe, expect, it } from "vitest";
import type { Session } from "./sessions.ts";
import { WaitingNotices } from "./waiting-notices.ts";

const session = (id: string, more: Partial<Session> = {}): Session => ({
  id,
  cwd: `/w/${id}`,
  workspace: `/w/${id}`,
  worktree: `/w/${id}`,
  agent: "claude",
  started: 0,
  running: true,
  waiting: false,
  state: "working",
  ...more,
});

describe("what the user is told of sessions", () => {
  it("tells nothing of the sessions first seen, however they stand", () => {
    const notices = new WaitingNotices();
    expect(notices.seen([session("a", { state: "waiting", waiting: true })])).toEqual([]);
  });

  it("tells of a session that came to wait on the user, by its title", () => {
    const notices = new WaitingNotices();
    notices.seen([session("a", { title: "Fix the bug" })]);
    expect(notices.seen([session("a", { title: "Fix the bug", state: "waiting" })])).toEqual([
      { session: "a", title: "Fix the bug", need: "wait", body: "Waiting on you" },
    ]);
  });

  it("tells of a session whose turn finished unread", () => {
    const notices = new WaitingNotices();
    notices.seen([session("a", { code: "zvpw" })]);
    expect(
      notices.seen([
        session("a", { code: "zvpw", state: "idle", ending: "finished", unread: true }),
      ]),
    ).toEqual([{ session: "a", title: "zvpw", need: "done", body: "Completed" }]);
  });

  it("tells of a session whose answer ended with a question", () => {
    const notices = new WaitingNotices();
    notices.seen([session("a", { title: "Fix the bug" })]);
    const asked = session("a", { title: "Fix the bug", state: "idle", ending: "asked" });
    expect(notices.seen([asked])).toEqual([
      { session: "a", title: "Fix the bug", need: "wait", body: "Waiting on you" },
    ]);
  });

  it("tells once of a turn finished unread, though it was asleep before it was seen", () => {
    const done = { ending: "finished", completed: 4, unread: true } as const;
    const asleep = { running: false, state: "sleeping" } as const;
    const notices = new WaitingNotices();
    notices.seen([session("a"), session("b"), session("c")]);
    const idle = session("b", { state: "idle", ...done });
    const told = notices.seen([
      session("a", { ...asleep, ...done }),
      idle,
      session("c", { ...asleep, completed: 4, unread: true }),
    ]);
    expect(told.map((one) => [one.session, one.need])).toEqual([
      ["a", "done"],
      ["b", "done"],
    ]);
    expect(notices.seen([session("b", { ...asleep, ...done })])).toEqual([]);
  });

  it("tells of a session whose turn failed unread", () => {
    const notices = new WaitingNotices();
    notices.seen([session("a", { code: "zvpw" })]);
    const failed = session("a", { code: "zvpw", state: "failed", unread: true });
    expect(notices.seen([failed])).toEqual([
      { session: "a", title: "zvpw", need: "fail", body: "Failed" },
    ]);
    expect(notices.seen([failed])).toEqual([]);
  });

  it("tells nothing of a turn that failed in sight", () => {
    const notices = new WaitingNotices();
    notices.seen([session("a")]);
    expect(notices.seen([session("a", { state: "failed" })])).toEqual([]);
  });

  it("tells nothing of a turn that finished in sight, nor of one looked at since", () => {
    const notices = new WaitingNotices();
    notices.seen([
      session("a"),
      session("b", { state: "idle", ending: "finished", completed: 4, unread: true }),
    ]);
    const read = [
      session("a", { state: "idle", ending: "finished", completed: 4 }),
      session("b", { state: "idle", ending: "finished", completed: 4 }),
    ];
    expect(notices.seen(read)).toEqual([]);
  });

  it("tells of a later turn finished unread, though the one before was finished too", () => {
    const notices = new WaitingNotices();
    notices.seen([session("a", { state: "idle", ending: "finished", completed: 4 })]);
    const later = session("a", { state: "idle", ending: "finished", completed: 9, unread: true });
    expect(notices.seen([later])).toHaveLength(1);
  });

  it("tells once, until the session moves on and comes back", () => {
    const notices = new WaitingNotices();
    notices.seen([session("a")]);
    notices.seen([session("a", { state: "waiting" })]);
    expect(notices.seen([session("a", { state: "waiting" })])).toEqual([]);
    notices.seen([session("a")]);
    expect(notices.seen([session("a", { state: "waiting" })])).toHaveLength(1);
  });

  it("tells of a session that appears already waiting, once others were seen", () => {
    const notices = new WaitingNotices();
    notices.seen([]);
    expect(notices.seen([session("b", { state: "waiting" })])).toHaveLength(1);
  });

  it("leaves a child to its parent, until the parent is not there to deal with it", () => {
    const needs = [
      { state: "waiting" },
      { state: "failed", unread: true },
      { state: "sleeping", running: false, ending: "finished", unread: true },
    ] as const;
    const notices = new WaitingNotices();
    const all = (present: boolean) =>
      needs.map((one, at) => session(`c${at}`, { ...one, parent: { code: "p", present } }));
    notices.seen([]);
    expect(notices.seen(all(true))).toEqual([]);
    expect(notices.seen(all(false)).map((one) => one.need)).toEqual(["wait", "fail", "done"]);
  });

  it("leaves a turn that ended while the session's children worked to the one they bring about", () => {
    const notices = new WaitingNotices();
    const done = { state: "idle", ending: "finished", completed: 4, unread: true } as const;
    const asleep = { ...done, running: false, state: "sleeping" } as const;
    notices.seen([session("a"), session("b")]);
    const stands = (more: Partial<Session>) =>
      notices.seen([session("a", { ...done, ...more }), session("b", { ...asleep, ...more })]);
    expect(stands({ delegating: true })).toEqual([]);
    // The children ended, and the parent is yet to be told of it.
    expect(stands({})).toEqual([]);
    expect(stands({})).toEqual([]);
    expect(stands({ completed: 9 }).map((one) => one.session)).toEqual(["a", "b"]);
  });

  it("tells once of a turn whose session's children work again after it", () => {
    const notices = new WaitingNotices();
    const done = { state: "idle", ending: "finished", completed: 4, unread: true } as const;
    notices.seen([session("a")]);
    expect(notices.seen([session("a", done)])).toHaveLength(1);
    expect(notices.seen([session("a", { ...done, delegating: true })])).toEqual([]);
    expect(notices.seen([session("a", done)])).toEqual([]);
  });

  it("tells of a question or a failure right after the session's children worked", () => {
    const notices = new WaitingNotices();
    const rest = { state: "idle", completed: 4, delegating: true } as const;
    notices.seen([session("a", rest), session("b", rest)]);
    const needs = notices.seen([
      session("a", { state: "waiting", completed: 4 }),
      session("b", { state: "failed", completed: 5, unread: true }),
    ]);
    expect(needs.map((one) => one.need)).toEqual(["wait", "fail"]);
  });

  it("names a session by its folder when it has neither title nor code", () => {
    const notices = new WaitingNotices();
    notices.seen([session("a")]);
    expect(notices.seen([session("a", { state: "waiting" })])[0]?.title).toBe("a");
  });
});
