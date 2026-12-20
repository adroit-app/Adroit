import { type ChatState, initialState, type ToolEntry } from "@adroit-app/chat-core";
import type { Meta, StoryObj } from "@storybook/web-components-vite";
import { expect, userEvent, waitFor } from "storybook/test";
import { workOf } from "../src/activity.ts";
import { activityView } from "../src/activity-view.ts";
import { element } from "../src/dom.ts";
import type { ProcessSource, SessionProcess, StopHow } from "../src/processes.ts";
import { pressRowAct } from "./row-act.ts";

const meta: Meta = { title: "Activity" };
export default meta;

const MINUTE = 60_000;
const text = (text: string) => ({ type: "text" as const, text });

function conversation(now: number): ChatState {
  const tool = (id: string, title: string, over: Partial<ToolEntry> = {}): ToolEntry => ({
    kind: "tool",
    id,
    title,
    name: null,
    toolKind: "read",
    status: "completed",
    content: [],
    locations: [],
    rawInput: null,
    rawOutput: null,
    ...over,
  });
  return {
    ...initialState("main"),
    entries: [
      { kind: "subagent", id: "explore" },
      tool("run-dev", "bun run dev", { content: [{ type: "terminal", terminalId: "dev" }] }),
      {
        kind: "background-end",
        id: "test-ended",
        work: { type: "terminal", id: "test" },
        at: { time: now - 4 * MINUTE, agent: true },
        result: { state: "failed" },
      },
      { kind: "subagent", id: "review" },
    ],
    subagents: {
      explore: {
        sessionId: "explore",
        title: "Explore",
        description: "Find where tokens are refreshed",
        activity: "running",
        terminals: {},
        times: { startedAt: now - 72_000, endedAt: null, agent: true },
        entries: [
          {
            kind: "session-message",
            id: "task",
            senderSessionId: "main",
            recipientSessionId: "explore",
            content: [
              text(
                "Find every place an expired token is refreshed or thrown away, and say which tests cover it.",
              ),
            ],
          },
          tool("s1", 'Searched for "refresh("', {
            times: { startedAt: 0, endedAt: 2000, agent: true },
            locations: [{ path: "/w/src/auth/token.ts" }],
          }),
          tool("s2", "Read src/auth/legacy.ts", {
            status: "failed",
            content: [{ type: "content", content: text("No such file") }],
          }),
          tool("s3", "Reading src/auth/session.ts", {
            status: "in_progress",
            locations: [{ path: "/w/src/auth/session.ts" }],
          }),
        ],
      },
      review: {
        sessionId: "review",
        title: "Review",
        description: "Check the token's lifetime",
        activity: "idle",
        terminals: {},
        times: { startedAt: now - 20 * MINUTE, endedAt: now - 12 * MINUTE, agent: true },
        entries: [
          { kind: "agent", id: "said", content: [text("The lifetime is read once, at start")] },
        ],
      },
    },
    terminals: {
      dev: {
        id: "dev",
        command: "bun run dev --port 5173",
        output:
          "VITE ready in 214 ms\n  ➜  Local: http://localhost:5173/\n[vite] hmr update /src/auth/token.ts\n[vite] page reload src/login.ts\n",
        exitStatus: null,
        times: { startedAt: now - 18 * MINUTE, endedAt: null, agent: true },
      },
      test: {
        id: "test",
        command: "cargo test -p auth",
        output: "test result: FAILED\n2 tests failed\n",
        exitStatus: { exitCode: 101 },
      },
    },
    background: [
      { type: "subagent", sessionId: "explore" },
      { type: "terminal", terminalId: "dev" },
    ],
  };
}

/** A machine whose old server ignores being asked to end. */
function machine(now: number): ProcessSource & { stopped: [number, StopHow | undefined][] } {
  const started = Math.floor((now - 120 * MINUTE) / 1000);
  const one = (
    pid: number,
    parent: number,
    command: string,
    megabytes: number,
  ): SessionProcess => ({
    pid,
    parent,
    started,
    name: command.split(" ")[0] ?? command,
    command,
    memory: megabytes * 1024 * 1024,
    cpu_time: 1000,
  });
  let running = [
    one(400, 90, `/bin/zsh -c eval "bun run dev --port 5173"`, 4),
    one(401, 400, "bun run dev --port 5173", 208),
    one(500, 90, "node old-server.js", 88),
    one(501, 500, "esbuild --service", 31),
    one(502, 501, "esbuild-worker", 12),
    one(503, 500, "node watch.js", 24),
    one(600, 90, "postgres -D ./data", 64),
    ...["checkpointer", "background writer", "walwriter", "autovacuum", "logical replication"].map(
      (name, at) => one(601 + at, 600, `postgres: ${name}`, 4),
    ),
  ];
  const stopped: [number, StopHow | undefined][] = [];
  return {
    stopped,
    list: async () => running,
    async stop(process, how) {
      stopped.push([process.pid, how]);
      if (process.pid === 500 && !how?.force) return;
      running = running.filter(
        (each) => each.pid !== process.pid && !(how?.withChildren && each.parent === process.pid),
      );
    },
    details: async (process) => ({
      folder: "/Users/me/src/app",
      ports: process.pid === 400 ? [5173] : [],
    }),
    address: (port) => `http://localhost:${port}`,
  };
}

function mounted(brief = false) {
  const now = Date.now();
  const source = machine(now);
  const went: string[] = [];
  const view = activityView(
    source,
    {
      entry: (id) => went.push(`entry ${id}`),
      subagent: (id) => went.push(`subagent ${id}`),
      terminal: (id) => went.push(`terminal ${id}`),
    },
    brief,
  );
  view.update(workOf(conversation(now), now), true);
  const box = element("aside", { className: "details" }, view.element);
  box.style.cssText = "width: 360px; min-height: 700px; background: var(--panel);";
  Object.assign(box, { machine: source, went });
  view.show();
  return box;
}

type Mounted = HTMLElement & { machine: ReturnType<typeof machine>; went: string[] };
const mountedIn = (canvas: HTMLElement) => canvas.querySelector("aside.details") as Mounted;
const section = (canvas: HTMLElement, name: string) =>
  canvas.querySelector<HTMLElement>(`[aria-label="${name}"]`) as HTMLElement;
const row = (within: HTMLElement, title: string) =>
  [...within.querySelectorAll<HTMLElement>(".detail-row")].find(
    (one) => one.querySelector(".detail-title")?.textContent === title,
  ) as HTMLElement;
const press = (within: HTMLElement, title: string) =>
  pressRowAct(within.querySelector(`[title="${title}"]`) as HTMLElement);
const titles = (within: HTMLElement) =>
  [...within.querySelectorAll(".detail-title")].map((one) => one.textContent);

/** What runs, what has finished, and the processes that belong to neither. */
export const Everything: StoryObj = {
  render: () => mounted(),
  play: async ({ canvasElement }) => {
    const others = section(canvasElement, "Other processes");
    await waitFor(() => expect(row(others, "node old-server.js")).toBeTruthy());
    // The server the agent left running is its shell's, and not listed again.
    expect(titles(others).some((one) => one?.includes("bun run dev"))).toBe(false);
    expect(titles(section(canvasElement, "Finished"))).toEqual([
      "cargo test -p auth",
      "Review · Check the token's lifetime",
    ]);

    const running = section(canvasElement, "Running");
    const subagent = row(running, "Explore · Find where tokens are refreshed");
    await userEvent.click(subagent);
    expect(subagent.ariaExpanded).toBe("true");
    const opened = subagent.nextElementSibling as HTMLElement;
    expect(opened.textContent).toContain("Asked to");
    expect(titles(opened)).toContain("Read src/auth/legacy.ts");
    expect(opened.textContent).toContain("No such file");
    expect(opened.textContent).toContain("token.ts, session.ts");
    await press(subagent, "Show in the conversation");
    await press(subagent, "Open its transcript");
    expect(mountedIn(canvasElement).went).toEqual(["entry explore", "subagent explore"]);

    const shell = row(running, "bun run dev --port 5173");
    await userEvent.click(shell);
    const facts = shell.nextElementSibling as HTMLElement;
    await waitFor(() => expect(facts.textContent).toContain("localhost:5173"));
    expect(facts.textContent).toContain("400 · 1 under it");
    expect(facts.textContent).toContain("212.0 MB");
  },
};

/** Children fold under the one that started them; many start folded. */
export const ProcessesFold: StoryObj = {
  render: () => mounted(),
  play: async ({ canvasElement }) => {
    const others = section(canvasElement, "Other processes");
    await waitFor(() => expect(row(others, "postgres -D ./data")).toBeTruthy());
    const server = row(others, "node old-server.js");
    expect(row(others, "esbuild-worker").checkVisibility()).toBe(true);
    await press(server, "Hide what is under it");
    expect(row(others, "esbuild-worker").checkVisibility()).toBe(false);
    const database = row(others, "postgres -D ./data");
    expect(database.textContent).toContain("5 processes under it");
    expect(row(others, "postgres: walwriter").checkVisibility()).toBe(false);
    await press(database, "Show what is under it");
    expect(row(others, "postgres: walwriter").checkVisibility()).toBe(true);
  },
};

/** Stop asks; one that goes on running is offered to be ended by force. */
export const StopThatIsIgnored: StoryObj = {
  render: () => mounted(),
  play: async ({ canvasElement }) => {
    const { machine } = mountedIn(canvasElement);
    const others = section(canvasElement, "Other processes");
    await waitFor(() => expect(row(others, "node old-server.js")).toBeTruthy());
    await press(row(others, "node old-server.js"), "Stop");
    expect(row(others, "node old-server.js").textContent).toContain("Stopping…");
    await waitFor(
      () => expect(row(others, "node old-server.js").textContent).toContain("Still running"),
      { timeout: 8000 },
    );
    await userEvent.click(
      row(others, "node old-server.js").querySelector(".detail-urge") as HTMLElement,
    );
    await waitFor(() => expect(row(others, "node old-server.js")).toBeUndefined());
    expect(machine.stopped.map(([pid, how]) => [pid, how?.force === true])).toEqual([
      [500, false],
      [500, true],
    ]);
  },
};

/** Stopping a shell ends what it runs as well. */
export const StopShell: StoryObj = {
  render: () => mounted(),
  play: async ({ canvasElement }) => {
    const { machine } = mountedIn(canvasElement);
    const running = section(canvasElement, "Running");
    const shell = () => row(running, "bun run dev --port 5173");
    await waitFor(() => expect(shell().querySelector('[title="Stop"]')).toBeTruthy());
    await press(shell(), "Stop");
    expect(machine.stopped).toEqual([[400, { withChildren: true }]]);
  },
};

export const Filtered: StoryObj = {
  render: () => mounted(),
  play: async ({ canvasElement }) => {
    const choose = (name: string) =>
      userEvent.click(
        [...canvasElement.querySelectorAll<HTMLElement>(".detail-chip")].find(
          (one) => one.textContent === name,
        ) as HTMLElement,
      );
    await choose("Subagents");
    expect(titles(section(canvasElement, "Running"))).toEqual([
      "Explore · Find where tokens are refreshed",
    ]);
    expect(section(canvasElement, "Other processes").hidden).toBe(true);
    await choose("Processes");
    await waitFor(() =>
      expect(titles(section(canvasElement, "Other processes"))).toContain(
        "bun run dev --port 5173",
      ),
    );
    expect(section(canvasElement, "Running").hidden).toBe(true);
  },
};

/** Beside the other parts of a tab, only what runs. */
export const InShort: StoryObj = {
  render: () => mounted(true),
  play: async ({ canvasElement }) => {
    expect(titles(mountedIn(canvasElement))).toEqual([
      "Explore · Find where tokens are refreshed",
      "bun run dev --port 5173",
    ]);
  },
};
