import {
  type ChatState,
  initialState,
  type Subagent,
  type TerminalView,
  type ToolEntry,
} from "@adroit-app/chat-core";
import { describe, expect, it } from "vitest";
import { processOf, subagentDetail, tail, type Work, workOf } from "./activity.ts";
import type { SessionProcess } from "./processes.ts";

const text = (text: string) => ({ type: "text" as const, text });
const tool = (id: string, title: string, over: Partial<ToolEntry> = {}): ToolEntry => ({
  kind: "tool",
  id,
  title,
  name: null,
  toolKind: "execute",
  status: "completed",
  content: [],
  locations: [],
  rawInput: null,
  rawOutput: null,
  ...over,
});
const subagent = (sessionId: string, over: Partial<Subagent> = {}): Subagent => ({
  sessionId,
  title: "Explore",
  description: "Find the tests",
  entries: [],
  terminals: {},
  activity: "running",
  ...over,
});
const terminal = (id: string, over: Partial<TerminalView> = {}): TerminalView => ({
  id,
  command: "npm run dev",
  output: "",
  exitStatus: null,
  ...over,
});
const state = (change: Partial<ChatState>): ChatState => ({ ...initialState("main"), ...change });
const NOW = 1_000_000;

describe("a session's work", () => {
  it("names a running subagent by its role and task, and says its step", () => {
    const [one] = workOf(
      state({
        entries: [{ kind: "subagent", id: "sub1" }],
        subagents: {
          sub1: subagent("sub1", {
            entries: [tool("t1", "Read a.ts"), tool("t2", "Read b.ts", { status: "in_progress" })],
            times: { startedAt: NOW - 5000, endedAt: null, agent: true },
          }),
        },
      }),
      NOW,
    );
    expect(one).toMatchObject({
      kind: "subagent",
      id: "sub1",
      name: "Explore · Find the tests",
      says: "Read b.ts",
      state: "running",
      startedAt: NOW - 5000,
      entry: "sub1",
    });
  });

  it("lists a finished subagent with how its report begins", () => {
    const [one] = workOf(
      state({
        subagents: {
          sub1: subagent("sub1", {
            activity: "idle",
            entries: [{ kind: "agent", id: "a1", content: [text("Three tests cover it.\nMore")] }],
            times: { startedAt: 1, endedAt: 2, agent: true },
          }),
        },
      }),
      NOW,
    );
    expect(one).toMatchObject({ state: "done", says: "Three tests cover it.", endedAt: 2 });
  });

  it("lists a shell left running with its last line, and leaves out one the agent waited for", () => {
    const work = workOf(
      state({
        entries: [
          tool("t1", "npm run dev", {
            content: [{ type: "terminal", terminalId: "dev" }],
          }),
        ],
        terminals: {
          dev: terminal("dev", { output: "ready\npage reload\n\n" }),
          ls: terminal("ls", { command: "ls", exitStatus: { exitCode: 0 } }),
        },
        background: [{ type: "terminal", terminalId: "dev" }],
      }),
      NOW,
    );
    expect(work).toHaveLength(1);
    expect(work[0]).toMatchObject({
      kind: "shell",
      name: "npm run dev",
      says: "page reload",
      entry: "t1",
    });
  });

  it("puts what finished after what runs, the latest first, and says how a shell ended", () => {
    const ended = (id: string, time: number) => ({
      kind: "background-end" as const,
      id: `end-${id}`,
      work: { type: "terminal" as const, id },
      at: { time, agent: true },
      result: { state: "done" as const },
    });
    const work = workOf(
      state({
        entries: [ended("first", 10), ended("second", 20), ended("third", 15)],
        terminals: {
          first: terminal("first", { exitStatus: { exitCode: 101 }, output: "2 tests failed\n" }),
          second: terminal("second", { exitStatus: { exitCode: 0 } }),
          third: terminal("third", { exitStatus: { signal: "SIGTERM" }, ended: "stopped" }),
          dev: terminal("dev"),
        },
        background: [{ type: "terminal", terminalId: "dev" }],
      }),
      NOW,
    );
    expect(work.map((one) => [one.id, one.state, one.says])).toEqual([
      ["dev", "running", null],
      ["second", "done", null],
      ["third", "ended", "Stopped"],
      ["first", "failed", "Exited with 101 · 2 tests failed"],
    ]);
  });

  it("says nothing runs any more once its session stopped", () => {
    const work = workOf(state({ subagents: { sub1: subagent("sub1") } }), NOW, true);
    expect(work.map((one) => one.state)).toEqual(["ended"]);
  });
});

describe("a subagent's details", () => {
  it("say a step cut off with its session ended, not that it runs", () => {
    const cutOff = subagent("sub1", {
      entries: [tool("t1", "Edit a.ts", { status: "cancelled" })],
    });
    expect(subagentDetail(cutOff, NOW).steps.map((one) => one.state)).toEqual(["ended"]);
  });

  it("are what it was asked, each step with why it failed, and the files it touched, once", () => {
    const detail = subagentDetail(
      subagent("sub1", {
        entries: [
          {
            kind: "session-message",
            id: "m1",
            senderSessionId: "main",
            recipientSessionId: "sub1",
            content: [text("Find every test.")],
          },
          tool("t1", "Read a.ts", {
            locations: [{ path: "/w/a.ts" }],
            times: { startedAt: 0, endedAt: 2000, agent: true },
          }),
          tool("t2", "Read old.ts", {
            status: "failed",
            content: [{ type: "content", content: text("No such file\nat old.ts") }],
            locations: [{ path: "/w/old.ts" }],
          }),
          tool("t3", "Edit a.ts", { status: "in_progress", locations: [{ path: "/w/a.ts" }] }),
        ],
      }),
      NOW,
    );
    expect(detail.task).toBe("Find every test.");
    expect(detail.steps).toEqual([
      { id: "t1", title: "Read a.ts", state: "done", says: null, ms: 2000 },
      { id: "t2", title: "Read old.ts", state: "failed", says: "No such file", ms: null },
      { id: "t3", title: "Edit a.ts", state: "running", says: null, ms: null },
    ]);
    expect(detail.files).toEqual(["/w/a.ts", "/w/old.ts"]);
  });
});

describe("the end of an output", () => {
  it("is its last lines with something in them", () => {
    expect(tail("a\n\nb  \nc\n\n", 2)).toBe("b\nc");
    expect(tail("", 3)).toBe("");
  });
});

describe("the process of a shell", () => {
  const shell = (command: string): Work => ({
    kind: "shell",
    id: "dev",
    name: command,
    says: null,
    state: "running",
    startedAt: null,
    endedAt: null,
    entry: null,
    terminal: terminal("dev", { command }),
  });
  const running = (pid: number, command: string, parent?: number): SessionProcess => ({
    pid,
    started: 1,
    name: "x",
    command,
    memory: 1,
    ...(parent === undefined ? {} : { parent }),
  });

  it("is the outermost one whose command line holds the shell's command, however it is quoted", () => {
    const wrapper = running(
      10,
      `/bin/zsh -c source ~/.snap && eval 'npm run "dev"' < /dev/null`,
      1,
    );
    const inner = running(11, "npm run dev", 10);
    expect(processOf(shell('npm run "dev"'), [inner, wrapper, running(12, "node vite", 11)])).toBe(
      wrapper,
    );
  });

  it.each([
    "sleep 100",
    "sleep 1 2",
    "nosleep 1",
    "sh -c 'sleep 100 && date'",
    "sh -c 'echo sleep 1; sleep 600'",
    "sh -c 'echo eval sleep 1'",
    "tail -f /tmp/sleep 1",
    'watch --label "sleep 1"',
  ])("is not the process of another command, `%s`", (command) => {
    expect(processOf(shell("sleep 1"), [running(10, command, 1)])).toBeUndefined();
  });

  it.each([
    "sleep 1",
    "/usr/bin/sleep 1",
    "/bin/bash -l -c 'sleep 1'",
    "sh -c 'sleep 1'",
    "bash -c 'cd x;sleep 1; date'",
    "sh -c '(sleep 1) 2>&1'",
  ])("is the process that runs it among others, `%s`", (command) => {
    const one = running(10, command, 1);
    expect(processOf(shell("sleep 1"), [one])).toBe(one);
  });

  it("is none when several could be it, when none is, and once the shell has ended", () => {
    const twice = [running(10, "npm run dev", 1), running(20, "npm run dev", 1)];
    expect(processOf(shell("npm run dev"), twice)).toBeUndefined();
    expect(processOf(shell("cargo watch"), twice)).toBeUndefined();
    expect(
      processOf({ ...shell("npm run dev"), state: "done" }, twice.slice(0, 1)),
    ).toBeUndefined();
  });
});
