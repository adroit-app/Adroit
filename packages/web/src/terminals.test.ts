import { describe, expect, it } from "vitest";
import {
  keepTerminals,
  ledTo,
  type Terminal,
  terminalId,
  terminalName,
  terminalsOver,
  watchTerminals,
} from "./terminals.ts";

const terminal: Terminal = {
  id: "abc",
  title: "shell",
  cwd: "/elsewhere",
  workspace: "/repo",
  worktree: "/repo/topic",
  rows: 24,
  cols: 80,
  running: true,
};

describe("the machine's kept terminals", () => {
  it("resubscribes after a temporary refusal on the same live Link", async () => {
    const seen: Terminal[][] = [];
    const issues: (string | undefined)[] = [];
    const waits: { ms: number; resume(): void }[] = [];
    let attempts = 0;
    let end: (() => void) | undefined;
    const watch = keepTerminals(
      () => {
        const first = ++attempts === 1;
        let listed = false;
        return {
          async sendJson() {},
          async recvJson<T>() {
            if (first) return { op: "refused", reason: "temporarily unavailable" } as T;
            if (!listed) {
              listed = true;
              return { op: "terminals", terminals: [terminal] } as T;
            }
            return new Promise<T | undefined>((resolve) => {
              end = () => resolve(undefined);
            });
          },
          close() {
            end?.();
          },
        };
      },
      (terminals) => seen.push(terminals),
      (reason) => issues.push(reason),
      (ms, signal) =>
        new Promise<void>((resolve) => {
          waits.push({ ms, resume: resolve });
          signal.addEventListener("abort", () => resolve(), { once: true });
        }),
    );
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(issues).toEqual(["temporarily unavailable"]);
    expect(waits[0]?.ms).toBe(500);
    waits[0]?.resume();
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(attempts).toBe(2);
    expect(seen).toEqual([[terminal]]);
    expect(issues).toEqual(["temporarily unavailable", undefined]);
    watch.close();
    expect(await watch.ended).toBeNull();
  });
  it("cancels a pending retry without opening another stream", async () => {
    let attempts = 0;
    let waiting = false;
    const watch = keepTerminals(
      () => {
        attempts++;
        throw new Error("not ready");
      },
      () => {},
      () => {},
      (_ms, signal) =>
        new Promise<void>((resolve) => {
          waiting = true;
          signal.addEventListener("abort", () => resolve(), { once: true });
        }),
    );
    for (let i = 0; i < 20; i++) await Promise.resolve();
    expect(waiting).toBe(true);
    watch.close();
    expect(await watch.ended).toBeNull();
    expect(attempts).toBe(1);
  });
  it("routes a terminal without confusing session and start routes", () => {
    expect(terminalId("#/terminal/abc")).toBe("abc");
    expect(terminalId("#/session/abc")).toBeUndefined();
    expect(terminalId("#/terminal/%zz")).toBeUndefined();
    expect(terminalId("#/terminal/abc/other")).toBeUndefined();
    expect(terminalName({ ...terminal, title: null })).toBe("Terminal");
    expect(terminalName(terminal)).toBe("shell");
  });
  it("calls a terminal by what it was opened for, then its title, then the program in front", () => {
    const told = { ...terminal, name: "Watch the tests", title: "zsh", program: "cargo" };
    expect(terminalName(told)).toBe("Watch the tests");
    expect(terminalName({ ...told, name: " " })).toBe("zsh");
    expect(terminalName({ ...told, name: undefined, title: "" })).toBe("cargo");
  });
  it("watches replacements in host order and finishes a refused watch", async () => {
    const sent: unknown[] = [];
    const seen: Terminal[][] = [];
    const replies = [
      { op: "terminals", terminals: [terminal] },
      { op: "terminals", terminals: [] },
      { op: "refused", reason: "the host is unavailable" },
    ];
    let closed = 0;
    const watch = watchTerminals(
      {
        async sendJson(message) {
          sent.push(message);
        },
        async recvJson<T>() {
          return replies.shift() as T | undefined;
        },
        close() {
          closed++;
        },
      },
      (terminals) => seen.push(terminals),
    );
    expect(await watch.ended).toBe("the host is unavailable");
    expect(sent).toEqual([{ op: "watch" }]);
    expect(seen).toEqual([[terminal], []]);
    expect(closed).toBe(1);
  });
  it("does not tell a late list after the window gives up its watch", async () => {
    let reply!: (message: unknown) => void;
    let seen = false;
    const watch = watchTerminals(
      {
        async sendJson() {},
        recvJson<T>() {
          return new Promise<T | undefined>((resolve) => {
            reply = (value) => resolve(value as T);
          });
        },
        close() {},
      },
      () => {
        seen = true;
      },
    );
    await Promise.resolve();
    watch.close();
    reply({ op: "terminals", terminals: [terminal] });
    expect(await watch.ended).toBeNull();
    expect(seen).toBe(false);
  });
});

describe("the terminals shown that are over", () => {
  it("are those whose program ended and those the machine no longer lists", () => {
    const listed = [
      { ...terminal, id: "running" },
      { ...terminal, id: "ended", running: false },
    ];
    expect(terminalsOver(["running", "ended", "gone"], listed, new Set())).toEqual([
      "ended",
      "gone",
    ]);
  });
  it("are not one just started, which a list made before leaves out, until it ends", () => {
    const started = new Set(["new"]);
    expect(terminalsOver(["new"], [], started)).toEqual([]);
    expect(terminalsOver(["new"], [{ ...terminal, id: "new", running: false }], started)).toEqual([
      "new",
    ]);
  });
});

describe("where a view closed on its own leads", () => {
  const closedTo = new Map([
    ["#/terminal/a", "#/terminal/b"],
    ["#/terminal/b", "#/session/s"],
  ]);
  it("is through every view that closed after it", () => {
    expect(ledTo(closedTo, "#/terminal/a", "#/terminal/a")).toBe(true);
    expect(ledTo(closedTo, "#/terminal/a", "#/session/s")).toBe(true);
    expect(ledTo(closedTo, "#/terminal/a", "#/session/other")).toBe(false);
  });
  it("ends where closings lead back to one another", () => {
    const round = new Map([
      ["a", "b"],
      ["b", "a"],
    ]);
    expect(ledTo(round, "a", "c")).toBe(false);
  });
});
