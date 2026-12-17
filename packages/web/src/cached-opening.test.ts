import type { SessionChat } from "@next-adroit/chat";
import { afterEach, expect, it, vi } from "vitest";
import { openCachedConversation } from "./cached-opening.ts";

afterEach(() => vi.useRealTimers());
const connection = () =>
  ({ replayed: vi.fn(async () => {}), close: vi.fn() }) as unknown as SessionChat;

it("does not wait for the full first replay when no saved conversation exists", async () => {
  const live = connection();
  vi.mocked(live.replayed).mockImplementation(() => new Promise(() => {}));
  const opened = await openCachedConversation({
    parent: {} as HTMLElement,
    cache: { get: async () => undefined },
    machine: "a",
    session: "s",
    current: () => true,
    retry() {},
    open: async () => live,
  });
  expect(opened && "connection" in opened && opened.connection).toBe(live);
});

it("bounds a stalled storage read instead of holding the live conversation indefinitely", async () => {
  vi.useFakeTimers();
  const live = connection();
  const opening = openCachedConversation({
    parent: {} as HTMLElement,
    cache: { get: () => new Promise(() => {}) },
    machine: "a",
    session: "s",
    current: () => true,
    retry() {},
    open: async () => live,
  });
  await vi.advanceTimersByTimeAsync(100);
  const opened = await opening;
  expect(opened && "connection" in opened && opened.connection).toBe(live);
});

it("closes a connection overtaken by a different view without mounting saved history", async () => {
  const live = connection();
  const opened = await openCachedConversation({
    parent: {} as HTMLElement,
    cache: { get: async () => undefined },
    machine: "a",
    session: "s",
    current: () => false,
    retry() {},
    open: async () => live,
  });
  expect(opened).toBeUndefined();
  await vi.waitFor(() => expect(live.close).toHaveBeenCalled());
});

it("releases a pending replay as soon as its pane is closed", async () => {
  const abort = new AbortController();
  const live = connection();
  vi.mocked(live.replayed).mockImplementation(() => new Promise(() => {}));
  const preview = { mount: vi.fn(), close: vi.fn(), failed: vi.fn() };
  const opening = openCachedConversation({
    parent: {} as HTMLElement,
    cache: { get: async () => undefined },
    machine: "a",
    session: "s",
    current: () => !abort.signal.aborted,
    signal: abort.signal,
    preview,
    retry() {},
    open: async () => live,
  });
  await vi.waitFor(() => expect(live.replayed).toHaveBeenCalled());
  abort.abort();
  expect(await opening).toBeUndefined();
  expect(live.close).toHaveBeenCalled();
  expect(preview.close).toHaveBeenCalled();
});

it("also cancels replay started after the live renderer attaches", async () => {
  const { replayWhileOpen } = await import("./cached-opening.ts");
  const abort = new AbortController();
  const live = connection();
  vi.mocked(live.replayed).mockImplementation(() => new Promise(() => {}));
  const replay = replayWhileOpen(live, abort.signal);
  abort.abort();
  expect(await replay).toBe(false);
  expect(live.close).toHaveBeenCalled();
});

it("shows a ready live connection without waiting for stalled saved history", async () => {
  vi.useFakeTimers();
  const live = connection();
  let finished = false;
  const opening = openCachedConversation({
    parent: {} as HTMLElement,
    cache: { get: () => new Promise(() => {}) },
    machine: "a",
    session: "s",
    current: () => true,
    retry() {},
    open: async () => live,
  }).then((result) => {
    finished = true;
    return result;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(finished).toBe(true);
  const result = await opening;
  expect(result && "connection" in result && result.connection).toBe(live);
});

it("still gives saved history a chance while live history has not replayed", async () => {
  vi.useFakeTimers();
  const live = connection();
  vi.mocked(live.replayed).mockImplementation(() => new Promise(() => {}));
  let finished = false;
  const opening = openCachedConversation({
    parent: {} as HTMLElement,
    cache: { get: () => new Promise((resolve) => setTimeout(() => resolve(undefined), 10)) },
    machine: "a",
    session: "s",
    current: () => true,
    retry() {},
    open: async () => live,
  }).then(() => {
    finished = true;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(finished).toBe(false);
  await vi.advanceTimersByTimeAsync(10);
  await opening;
  expect(finished).toBe(true);
});
