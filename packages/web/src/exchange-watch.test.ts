import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Message, Party } from "./correspondence.ts";
import { ExchangeWatch, type MessageSource } from "./exchange-watch.ts";

const party = (code: string): Party => ({ code, session: code, name: code, cwd: "/w" });
const isMe = (one: Party) => one.code === "me";
const message = (sequence: number): Message => ({
  sequence,
  id: `m${sequence}`,
  sender: party("me"),
  recipient: party("ann"),
  body: "hello",
  at: sequence,
  delivery: { state: "accepted", host: "h", at: 1, native_message: null },
});

function machine() {
  const kept: Message[] = [];
  const did: string[] = [];
  let broken = false;
  const source: MessageSource = {
    messages: async (after) => {
      did.push("read");
      if (broken) throw new Error("not linked");
      return { messages: kept.filter((one) => one.sequence > after), next: null };
    },
    proposals: async () => ({ proposals: [], next: null, pending: 0 }),
    decide: async (id, to) => {
      did.push(`decide ${id} ${to?.join() ?? "none"}`);
    },
    policy: async (action) => {
      did.push(`policy ${action.op}`);
      return { settings: { enabled: true, requests: true }, opened_by: null, requesters: [] };
    },
  };
  return { source, kept, did, breaks: (on: boolean) => (broken = on) };
}

describe("following what a session says with others", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it("looks now and then while put aside, and closely while shown", async () => {
    const { source, did } = machine();
    const watch = new ExchangeWatch(source, isMe);
    watch.follow(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(did).toEqual(["read"]);
    const release = watch.closely();
    await vi.advanceTimersByTimeAsync(3500);
    expect(did.filter((one) => one === "read").length).toBe(5);
    expect(did).toContain("policy read");
    release();
    did.length = 0;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(did.filter((one) => one === "read").length).toBeLessThanOrEqual(1);
    watch.follow(false);
    did.length = 0;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(did).toEqual([]);
  });

  it("tells only what changed", async () => {
    const { source, kept } = machine();
    const watch = new ExchangeWatch(source, isMe);
    const seen = vi.fn();
    watch.subscribe(seen);
    watch.follow(true);
    const release = watch.closely();
    await vi.advanceTimersByTimeAsync(2500);
    const before = seen.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5000);
    expect(seen.mock.calls.length).toBe(before);
    kept.push(message(1));
    await vi.advanceTimersByTimeAsync(1000);
    expect(seen.mock.calls.length).toBe(before + 1);
    expect(watch.told.exchanges.map((one) => one.peer.code)).toEqual(["ann"]);
    release();
  });

  it("keeps what it told while the machine cannot be read, and says why", async () => {
    const { source, kept, breaks } = machine();
    kept.push(message(1));
    const watch = new ExchangeWatch(source, isMe);
    watch.follow(true);
    const release = watch.closely();
    await vi.advanceTimersByTimeAsync(0);
    breaks(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(watch.told.problem).toBe("not linked");
    expect(watch.told.exchanges).toHaveLength(1);
    breaks(false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(watch.told.problem).toBeNull();
    release();
  });

  it("reads again as soon as the user decided", async () => {
    const { source, did } = machine();
    const watch = new ExchangeWatch(source, isMe);
    watch.follow(true);
    await vi.advanceTimersByTimeAsync(0);
    did.length = 0;
    await watch.decide("p1", ["ann"]);
    expect(did).toEqual(["decide p1 ann", "read"]);
  });
});
