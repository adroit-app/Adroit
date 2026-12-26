import { describe, expect, it } from "vitest";
import {
  agentLabel,
  defaultAgent,
  firstLineName,
  hasEnded,
  isClosed,
  keepSessions,
  keptChoices,
  openingChanged,
  type Session,
  type SessionsReply,
  sessionTree,
  startAgents,
  watchSessions,
  withoutContinued,
  worktreeName,
} from "./sessions.ts";

describe("a conversation continued in a later session", () => {
  const stopped = { id: "a", code: "k5m6", started: 1, running: false };
  const continued = { id: "b", code: "k5m6", started: 2, running: true };
  const ids = (listed: { id: string }[]) => listed.map((one) => one.id);

  it("is listed once, as its latest session, in either order", () => {
    expect(ids(withoutContinued([continued, stopped]))).toEqual(["b"]);
    expect(ids(withoutContinued([stopped, continued]))).toEqual(["b"]);
  });

  it("stays listed once the latest has stopped too", () => {
    expect(ids(withoutContinued([stopped, { ...continued, running: false }]))).toEqual(["b"]);
  });

  it("never hides a session that runs, nor those of other or unknown conversations", () => {
    const running = { ...stopped, running: true };
    const other = { id: "c", code: "w2x3", started: 0, running: false };
    const uncoded = [
      { id: "d", started: 0, running: false },
      { id: "e", started: 1, running: false },
    ];
    expect(ids(withoutContinued([running, continued, other, ...uncoded]))).toEqual([
      "a",
      "b",
      "c",
      "d",
      "e",
    ]);
  });
});

it("counts as closed what was closed or went elsewhere, not what failed or was interrupted", () => {
  for (const state of ["stopped", "released"] as const)
    expect(isClosed({ running: false, state })).toBe(true);
  for (const state of ["failed", "suspended", "sleeping", "starting"] as const)
    expect(isClosed({ running: false, state })).toBe(false);
  expect(isClosed({ running: true, state: "idle" })).toBe(false);
});

it("tells a session ended for good from one running or asleep", () => {
  expect(hasEnded({ running: false, state: "stopped" })).toBe(true);
  expect(hasEnded({ running: false, state: "failed" })).toBe(true);
  expect(hasEnded({ running: false, state: "sleeping" })).toBe(false);
  expect(hasEnded({ running: true, state: "idle" })).toBe(false);
});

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

function session(id: string, started: number): Session {
  return {
    id,
    cwd: "/src",
    workspace: "/src",
    worktree: "/src",
    agent: "claude",
    started,
    running: true,
    waiting: false,
  };
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("watching the sessions", () => {
  it("asks for a watch and tells each list, newest session first", async () => {
    const stream = new FakeStream();
    const seen: string[][] = [];

    watchSessions(stream, (sessions) => seen.push(sessions.map((s) => s.id)));
    stream.reply({ op: "sessions", sessions: [session("a", 1), session("b", 2)] });
    stream.reply({ op: "sessions", sessions: [session("a", 1), session("b", 2), session("c", 3)] });
    await tick();

    expect(stream.sent).toEqual([{ op: "watch" }]);
    expect(seen).toEqual([
      ["b", "a"],
      ["c", "b", "a"],
    ]);
  });

  it("ends with the machine's reason when it refuses", async () => {
    const stream = new FakeStream();
    const watch = watchSessions(stream, () => {});

    stream.reply({ op: "refused", reason: "the sessions could not be read" });

    await expect(watch.ended).resolves.toBe("the sessions could not be read");
    expect(stream.closed).toBe(true);
  });

  it("ends with no reason when the machine ends the stream", async () => {
    const stream = new FakeStream();
    const watch = watchSessions(stream, () => {});

    stream.reply(undefined);

    await expect(watch.ended).resolves.toBeNull();
  });

  it("tells nothing more once closed", async () => {
    const stream = new FakeStream();
    const seen: unknown[] = [];
    const watch = watchSessions(stream, (sessions) => seen.push(sessions));

    watch.close();
    stream.reply({ op: "sessions", sessions: [session("a", 1)] });
    await tick();

    expect(seen).toEqual([]);
    expect(stream.closed).toBe(true);
    await expect(watch.ended).resolves.toBeNull();
  });
});

describe("keeping the sessions listed", () => {
  it("watches again after a refusal, so what changed since is told", async () => {
    const streams = [new FakeStream(), new FakeStream()];
    const opened: FakeStream[] = [];
    const seen: string[][] = [];
    const issues: (string | undefined)[] = [];
    const watch = keepSessions(
      () => {
        const stream = streams.shift() ?? new FakeStream();
        opened.push(stream);
        return stream;
      },
      (sessions) => seen.push(sessions.map((one) => one.id)),
      (reason) => issues.push(reason),
      "viewer",
      async () => {},
    );
    opened[0]?.reply({ op: "sessions", sessions: [session("a", 1), session("b", 2)] });
    opened[0]?.reply({ op: "refused", reason: "the sessions could not be read" });
    await tick();
    opened[1]?.reply({ op: "sessions", sessions: [session("a", 1)] });
    await tick();

    expect(opened[1]?.sent).toEqual([{ op: "watch", viewer: "viewer" }]);
    expect(seen).toEqual([["b", "a"], ["a"]]);
    expect(issues).toEqual([undefined, "the sessions could not be read", undefined]);

    watch.close();
    await tick();
    expect(opened).toHaveLength(2);
    expect(opened[1]?.closed).toBe(true);
  });
});

describe("the agents offered to start", () => {
  it("are named as their machine names them, and by their id when it names none", () => {
    const offered = startAgents({
      op: "agents",
      agents: ["work", "personal", "tool"],
      labels: { work: "Claude Code", personal: "My Codex" },
    });

    expect(offered).toEqual([
      { id: "work", label: "Claude Code" },
      { id: "personal", label: "My Codex" },
      { id: "tool", label: "tool" },
    ]);
    expect(agentLabel("personal")).toBe("My Codex");
  });

  it("start on the one the machine makes the default, and on none it does not name", () => {
    expect(defaultAgent({ op: "agents", agents: ["claude", "work"], default: "work" })).toBe(
      "work",
    );
    expect(defaultAgent({ op: "agents", agents: ["claude"] })).toBeUndefined();
  });

  it("are none when the machine answers otherwise", () => {
    expect(startAgents({ op: "refused", reason: "no" } satisfies SessionsReply)).toEqual([]);
    expect(defaultAgent({ op: "refused", reason: "no" })).toBeUndefined();
  });
});

describe("the session tree", () => {
  const at = (id: string, workspace: string, worktree: string, started: number): Session => ({
    id,
    cwd: worktree,
    workspace,
    worktree,
    agent: "claude",
    started,
    running: true,
    waiting: false,
  });

  it("groups sessions by workspace, then worktree, the most recently started first", () => {
    const tree = sessionTree([
      at("a", "/src/api", "/src/api", 1),
      at("b", "/src/web", "/src/web", 2),
      at("c", "/src/api", "/src/api/.claude/worktrees/oauth", 3),
      at("d", "/src/api", "/src/api", 4),
    ]);

    expect(
      tree.map((w) => [
        w.workspace,
        w.worktrees.map((t) => [t.worktree, t.sessions.map((s) => s.id)]),
      ]),
    ).toEqual([
      [
        "/src/api",
        [
          ["/src/api", ["d", "a"]],
          ["/src/api/.claude/worktrees/oauth", ["c"]],
        ],
      ],
      ["/src/web", [["/src/web", ["b"]]]],
    ]);
  });

  it("names a worktree by where it lies in its workspace, and the main one by none", () => {
    expect(worktreeName("/src/api", "/src/api")).toBe("");
    expect(worktreeName("/src/api", "/src/api/.claude/worktrees/oauth")).toBe(
      ".claude/worktrees/oauth",
    );
    expect(worktreeName("/src/api", "/elsewhere/oauth")).toBe("oauth");
  });
});

describe("the sessions an agent kept", () => {
  it("keeps the profile context of a native history selection", () => {
    expect(
      keptChoices({ op: "kept", sessions: [{ id: "native", profile_revision: "context" }] }),
    ).toEqual([{ id: "native", title: "native", profileRevision: "context" }]);
  });
  it("are offered with their titles and times, and nothing when the machine refused", () => {
    expect(
      keptChoices({
        op: "kept",
        sessions: [{ id: "a", title: "earlier", updated_at: "2026-12-06T01:00:00Z" }, { id: "b" }],
      }),
    ).toEqual([
      { id: "a", title: "earlier" },
      { id: "b", title: "b" },
    ]);
    expect(keptChoices({ op: "refused", reason: "no" })).toEqual([]);
  });
});

it("takes an explicit name only from the first line of prompt text", () => {
  expect(firstLineName([{ type: "text", text: "name: Fix the login\nPlease investigate" }])).toBe(
    "Fix the login",
  );
  expect(
    firstLineName([{ type: "text", text: "Investigate\nname: Not the first line" }]),
  ).toBeUndefined();
  expect(firstLineName([{ type: "text", text: "name:   " }])).toBeUndefined();
});

it("refreshes a displayed starting session without replacing a draft on unrelated list changes", () => {
  expect(openingChanged(undefined, undefined, undefined)).toBe(false);
  expect(openingChanged("s", "s", "starting")).toBe(false);
  expect(openingChanged("s", "s", "idle")).toBe(true);
  expect(openingChanged("s", "other", "idle")).toBe(false);
  expect(openingChanged("s", "s", undefined)).toBe(true);
});
