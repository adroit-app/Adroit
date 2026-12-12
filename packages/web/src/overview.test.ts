import { describe, expect, it } from "vitest";
import type { Digest } from "./digest.ts";
import { conversationFacts, overviewFacts, showsProcesses } from "./overview.ts";
import { rememberAgentLabels, type Session } from "./sessions.ts";

// The machine names its agents; the page calls each by the name it gives.
rememberAgentLabels({
  op: "agents",
  agents: ["claude", "codex"],
  labels: { claude: "Claude Code", codex: "Codex" },
});

const session = (over: Partial<Session> = {}): Session => ({
  id: "s1",
  cwd: "/src/app",
  workspace: "/src/app",
  worktree: "/src/app",
  agent: "claude",
  started: new Date(2026, 11, 7, 14, 5).getTime(),
  running: true,
  waiting: false,
  ...over,
});

describe("overviewFacts", () => {
  it("says how the session stands, its agent, when it started and where it works", () => {
    expect(overviewFacts(session())).toEqual([
      { key: "State", value: "Working", state: "run" },
      { key: "Agent", value: "Claude Code" },
      { key: "Started", value: "2026-12-07 14:05" },
      { key: "Folder", value: "/src/app", mono: true },
    ]);
  });

  it("names the worktree and the workspace apart when the session works in another worktree", () => {
    const facts = overviewFacts(
      session({
        cwd: "/src/app/.claude/worktrees/fix/crates",
        worktree: "/src/app/.claude/worktrees/fix",
        waiting: true,
      }),
    );

    expect(facts[0]).toEqual({ key: "State", value: "Waiting on you", state: "wait" });
    expect(facts.slice(3)).toEqual([
      { key: "Folder", value: "/src/app/.claude/worktrees/fix/crates", mono: true },
      { key: "Worktree", value: "/src/app/.claude/worktrees/fix", mono: true },
      { key: "Workspace", value: "/src/app", mono: true },
    ]);
  });

  it("says a session that ended stands idle, and one released moved elsewhere", () => {
    expect(overviewFacts(session({ running: false }))[0]?.value).toBe("Idle");
    expect(overviewFacts(session({ running: false, released: true }))[0]?.value).toBe(
      "Moved elsewhere",
    );
  });
});

describe("what the overview says of the conversation", () => {
  const empty: Digest = {
    model: null,
    context: null,
    waiting: null,
    prompts: [],
    links: [],
    images: [],
    subagents: [],
    background: [],
  };
  it("names the model, how full the context is, and what the agent waits on", () => {
    expect(
      conversationFacts({
        ...empty,
        model: "Opus",
        context: { used: 50_000, size: 200_000, share: 0.25, cost: "$1.50" },
        waiting: "Permission for rm -rf build",
      }),
    ).toEqual([
      { key: "Model", value: "Opus" },
      { key: "Context", value: "25% of 200.0k · $1.50" },
      { key: "Waiting for", value: "Permission for rm -rf build" },
    ]);
  });
  it("says nothing the agent has not reported", () => {
    expect(conversationFacts(empty)).toEqual([]);
    expect(
      conversationFacts({ ...empty, context: { used: 1500, size: 0, share: 0, cost: null } }),
    ).toEqual([{ key: "Context", value: "1.5k tokens" }]);
  });
});

describe("showsProcesses", () => {
  it("lists the processes of a running session alone: a stopped one has none to read", () => {
    expect(showsProcesses(session())).toBe(true);
    expect(showsProcesses(session({ running: false }))).toBe(false);
  });
});
