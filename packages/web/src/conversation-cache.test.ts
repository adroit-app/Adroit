import type { ConversationReplay } from "@next-adroit/chat";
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
