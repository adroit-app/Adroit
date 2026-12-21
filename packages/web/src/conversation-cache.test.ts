import type { ConversationReplay } from "@adroit/chat";
import { afterEach, expect, it, vi } from "vitest";
import { ConversationCache } from "./conversation-cache.ts";

const replay: ConversationReplay = { sessionId: "native", through: 4, stopped: false, updates: [] };
afterEach(() => vi.useRealTimers());

it("does not hold up a live conversation when browser storage is unavailable or denied", async () => {
  for (const factory of [
    null,
    {
      open() {
        throw new Error("denied");
      },
    } as unknown as IDBFactory,
  ]) {
    const cache = new ConversationCache(factory);
    expect(await cache.get("machine", "session")).toBeUndefined();
    expect(await cache.put("machine", "session", replay)).toBe(false);
    await cache.remove("machine", "session");
  }
});

it("saves the first busy snapshot promptly, then throttles later snapshots", async () => {
  vi.useFakeTimers();
  class Recording extends ConversationCache {
    saved: ConversationReplay[] = [];
    override async put(_machine: string, _id: string, value: ConversationReplay) {
      this.saved.push(value);
      return true;
    }
  }
  const cache = new Recording(null);
  const older = vi.fn(() => replay);
  const latest = vi.fn(() => ({ ...replay, through: 5 }));
  cache.remember("machine", "session", older);
  cache.remember("machine", "session", latest);
  expect(older).not.toHaveBeenCalled();
  expect(latest).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(0);
  expect(older).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledTimes(1);
  expect(cache.saved.map((value) => value.through)).toEqual([5]);
  cache.remember("machine", "session", latest);
  cache.remember("machine", "session", latest);
  await vi.advanceTimersByTimeAsync(999);
  expect(latest).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(latest).toHaveBeenCalledTimes(2);
});

it("does not recreate a forgotten conversation from a delayed write", async () => {
  vi.useFakeTimers();
  const cache = new ConversationCache(null);
  const reader = vi.fn(() => replay);
  cache.remember("machine", "session", reader);
  await cache.remove("machine", "session");
  cache.remember("machine", "session", reader);
  await vi.advanceTimersByTimeAsync(2000);
  expect(reader).not.toHaveBeenCalled();
});

it("carries a conversation's copy to the environment it moved to, unless one is there already", async () => {
  class Kept extends ConversationCache {
    held = new Map<string, ConversationReplay>();
    override async get(machine: string, id: string) {
      return this.held.get(`${machine}/${id}`);
    }
    override async put(machine: string, id: string, value: ConversationReplay) {
      this.held.set(`${machine}/${id}`, value);
      return true;
    }
    override async remove(machine: string, id: string) {
      this.held.delete(`${machine}/${id}`);
    }
  }
  const cache = new Kept(null);
  cache.held.set("m/s1", replay);
  cache.held.set("m/s2", replay);
  const newer = { ...replay, through: 9 };
  cache.held.set("m@work/s2", newer);

  await cache.move("m", "m@work", "s1");
  await cache.move("m", "m@work", "s2");

  expect([...cache.held]).toEqual([
    ["m@work/s2", newer],
    ["m@work/s1", replay],
  ]);
});

it("keeps copies of a conversation that moved back to where it was", async () => {
  vi.useFakeTimers();
  class Recording extends ConversationCache {
    saved: string[] = [];
    override async put(machine: string, _id: string, _value: ConversationReplay) {
      this.saved.push(machine);
      return true;
    }
  }
  const cache = new Recording(null);
  await cache.move("m", "m@work", "s");
  await cache.move("m@work", "m", "s");

  cache.remember("m", "s", () => replay);
  await vi.advanceTimersByTimeAsync(0);

  expect(cache.saved).toEqual(["m"]);
  vi.useRealTimers();
});
