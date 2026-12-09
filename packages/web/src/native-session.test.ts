import type { Link } from "@next-adroit/link";
import { afterEach, expect, it, vi } from "vitest";
import type { Session } from "./sessions.ts";

const opened = vi.hoisted(() => [] as string[]);
class Element extends EventTarget {
  hidden = false;
  disabled = false;
  textContent = "";
  dataset: Record<string, string> = {};
  children: unknown[] = [];
  append(...children: unknown[]) {
    this.children.push(...children);
  }
  replaceChildren(...children: unknown[]) {
    this.children = children;
  }
}
vi.mock("./dom.ts", () => ({
  element: (_tag: string, properties: object, ...children: unknown[]) => {
    const element = Object.assign(new Element(), properties);
    element.append(...children);
    return element;
  },
}));
vi.mock("@next-adroit/term", () => ({
  TerminalView: class {
    element = new Element();
    ready = Promise.resolve();
    done = new Promise<undefined>(() => {});
    focus() {}
    close() {}
    resizeEnabled() {}
  },
}));

import { nativeSession } from "./native-session.ts";

class Machine {
  requests: { op: string; resolve(value: unknown): void; reject(error: Error): void }[] = [];
  ask<T>(_stream: string, request: { op: string }): Promise<T> {
    return new Promise((resolve, reject) => {
      this.requests.push({ op: request.op, resolve: (value) => resolve(value as T), reject });
    });
  }
  open(name: string) {
    opened.push(name);
    return {};
  }
  reply(op: string, value: unknown) {
    const request = this.requests.shift();
    expect(request?.op).toBe(op);
    request?.resolve(value);
  }
}
const source: Session = {
  id: "old",
  agent: "test",
  cwd: "/repo",
  workspace: "/repo",
  worktree: "/repo",
  started: 1,
  running: false,
  waiting: false,
  state: "released",
  released: true,
};
async function flush() {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}
function fixture() {
  const machine = new Machine();
  const returned = vi.fn(async (_session: Session) => {});
  const native = nativeSession(
    machine as unknown as Link,
    source,
    true,
    () => true,
    () => {},
    returned,
  );
  const controls = native.controls as unknown as Element;
  const region = native.element as unknown as Element;
  const open = controls.children[0] as Element;
  const back = (region.children[0] as Element).children[1] as Element;
  return { machine, returned, native, open, back };
}
afterEach(() => {
  opened.length = 0;
  vi.useRealTimers();
});

it("keeps a reconnect action when the machine temporarily refuses its terminal list", async () => {
  const { machine, native, open } = fixture();
  await flush();
  machine.reply("native_status", { op: "native", id: "old", terminal: "t" });
  await flush();
  machine.reply("list", { op: "refused", reason: "temporarily unavailable" });
  await native.ready;
  expect(native.active()).toBe(true);
  expect(open.hidden).toBe(false);
  expect(open.disabled).toBe(false);
  open.dispatchEvent(new Event("click"));
  expect(opened).toEqual(["terminal/t"]);
  native.close();
});

it("ignores a stale recovery reply during a later native generation", async () => {
  const { machine, native, back, open, returned } = fixture();
  await flush();
  machine.reply("native_status", { op: "native", id: "old", terminal: "t" });
  await flush();
  const stale = machine.requests.shift();
  expect(stale?.op).toBe("list");
  back.dispatchEvent(new Event("click"));
  machine.reply("return_native", {
    op: "started",
    session: { ...source, id: "new", running: true, state: "idle" },
  });
  await flush();
  expect(returned).toHaveBeenCalledOnce();
  expect(native.active()).toBe(false);
  open.dispatchEvent(new Event("click"));
  machine.reply("native", { op: "native", id: "new", terminal: "t2" });
  await flush();
  stale?.resolve({ op: "terminals", terminals: [{ id: "t", running: true }] });
  await flush();
  expect(machine.requests).toEqual([]);
  await native.ready;
  expect(native.active()).toBe(true);
  expect(opened).toEqual(["terminal/t2"]);
  native.close();
});

it("recovers a terminal registered after a reconnect first observed no association", async () => {
  vi.useFakeTimers();
  const { machine, native } = fixture();
  await flush();
  machine.reply("native_status", { op: "native", id: "old", terminal: null });
  await native.ready;
  expect(native.active()).toBe(false);
  await vi.advanceTimersByTimeAsync(500);
  machine.reply("native_status", { op: "native", id: "old", terminal: "t" });
  await flush();
  machine.reply("list", { op: "terminals", terminals: [{ id: "t", running: true }] });
  await flush();
  expect(native.active()).toBe(true);
  expect(opened).toEqual(["terminal/t"]);
  native.close();
  await vi.advanceTimersByTimeAsync(30_000);
  expect(machine.requests).toEqual([]);
});
