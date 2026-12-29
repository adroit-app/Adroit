import { describe, expect, it } from "vitest";
import type { AskedPrompt } from "./asked-prompts.ts";
import type { Digest } from "./digest.ts";
import { sessionStatus } from "./session-status.ts";
import { rememberAgentLabels, type Session } from "./sessions.ts";

// The machine names its agents; the page calls each by the name it gives.
rememberAgentLabels({ op: "agents", agents: ["claude"], labels: { claude: "Claude Code" } });

const NOW = new Date(2026, 11, 7, 14, 40).getTime();
const MINUTE = 60_000;

const session = (over: Partial<Session> = {}): Session => ({
  id: "s1",
  cwd: "/src/app",
  workspace: "/src/app",
  worktree: "/src/app",
  agent: "claude",
  started: NOW - 60 * MINUTE,
  running: true,
  waiting: false,
  state: "working",
  ...over,
});
const prompt = (over: Partial<AskedPrompt> = {}): AskedPrompt => ({
  id: "p",
  text: "Fix it",
  at: null,
  images: [],
  outcome: "running",
  takenIn: false,
  startedAt: NOW - 4 * MINUTE,
  took: null,
  failure: null,
  answer: null,
  files: [],
  ...over,
});
const digest = (over: Partial<Digest> = {}): Digest => ({
  model: null,
  context: null,
  doing: null,
  waiting: null,
  prompts: [],
  links: [],
  images: [],
  work: [],
  ...over,
});
const status = (
  over: Partial<Session> = {},
  read: Digest | undefined = digest(),
  branches: string[] = [],
) => sessionStatus(session(over), read, branches, NOW);

describe("how a session stands", () => {
  it("says what it does and for how long while it works, by the agent and its model", () => {
    expect(
      status(
        {},
        digest({
          model: "Opus",
          doing: "Run the tests",
          prompts: [prompt(), prompt({ takenIn: true, startedAt: null })],
        }),
        ["fix-login"],
      ),
    ).toMatchObject({
      state: "run",
      label: "Working",
      since: "4m 00s",
      who: "Claude Code · Opus",
      says: "Run the tests",
      failed: false,
      waiting: null,
      facts: [
        { key: "Branch", value: "fix-login" },
        { key: "Folder", value: "/src/app" },
      ],
    });
  });

  it("puts what it waits on the user for in place of what it does", () => {
    const waiting = { permission: true, about: "git push", entry: "a", at: NOW - 12 * MINUTE };
    expect(
      status(
        { state: "waiting", waiting: true },
        digest({ doing: "git push", waiting, prompts: [prompt()] }),
      ),
    ).toMatchObject({ label: "Waiting on you", since: "12m 00s", says: null, waiting });
  });

  it("does not say what it answered before while it waits for something it has not told", () => {
    const answered = digest({ prompts: [prompt({ outcome: "ended", answer: "Done." })] });
    expect(status({ state: "waiting", waiting: true }, answered).says).toBeNull();
    expect(status({ state: "starting" }, answered).says).toBeNull();
  });

  it("says since when it is idle, and the first words of what it answered", () => {
    expect(
      status(
        { state: "idle" },
        digest({
          prompts: [
            prompt({
              outcome: "ended",
              startedAt: NOW - 10 * MINUTE,
              took: 2 * MINUTE,
              answer: "\n**Refreshed** once.\n\nMore of it.",
            }),
          ],
        }),
      ),
    ).toMatchObject({ label: "Idle", since: "since 14:32", says: "Answered: Refreshed once." });
  });

  it("says what its answer ended by asking, and since when", () => {
    const asked = prompt({
      outcome: "ended",
      startedAt: NOW - 10 * MINUTE,
      took: 2 * MINUTE,
      answer: "The checks pass.\n\n**Shall I merge it?**\n",
    });
    expect(status({ state: "idle", ending: "asked" }, digest({ prompts: [asked] }))).toMatchObject({
      label: "Waiting on you",
      since: "since 14:32",
      says: "Shall I merge it?",
      asked: true,
    });
    expect(status({ state: "idle" }, digest({ prompts: [asked] })).asked).toBe(false);
  });

  it("says why its last work failed", () => {
    const failed = prompt({ outcome: "failed", took: 1, failure: "The limit is reached" });
    expect(
      status({ state: "failed", running: false }, digest({ prompts: [failed] })),
    ).toMatchObject({ label: "Failed", says: "The limit is reached", failed: true });
  });

  it("says no more than it knows", () => {
    expect(status({ state: "idle", ending: "finished" }, undefined)).toMatchObject({
      label: "Completed",
      unread: false,
    });
    expect(status({ state: "idle", ending: "finished", unread: true }, undefined)).toMatchObject({
      label: "Completed",
      unread: true,
    });
    expect(status({ state: "idle" }, undefined)).toMatchObject({
      since: null,
      says: null,
      who: "Claude Code",
      waiting: null,
    });
    expect(
      status({ state: "idle" }, digest({ prompts: [prompt({ outcome: "ended" })] })).since,
    ).toBeNull();
  });

  it("names the workspace of a session that works in another worktree", () => {
    const worktree = "/src/app/.claude/worktrees/fix";
    expect(status({ cwd: worktree, worktree }).facts).toEqual([
      { key: "Folder", value: worktree },
      { key: "Workspace", value: "/src/app" },
    ]);
  });
});

it("says a child waits on its parent while the parent is there, and on the user otherwise", () => {
  const waits = (present: boolean) =>
    status({ state: "waiting", waiting: true, parent: { code: "p", present } });
  expect(waits(true)).toMatchObject({ label: "Waiting on its parent", tended: true });
  expect(waits(false)).toMatchObject({ label: "Waiting on you", tended: false });
});
