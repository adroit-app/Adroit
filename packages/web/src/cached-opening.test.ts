import type { SessionChat } from "@next-adroit/chat";
import { afterEach, expect, it, vi } from "vitest";
import {
  openCachedConversation,
  prepareConversationPreview,
  resumeConversation,
} from "./cached-opening.ts";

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
  expect(await opening).toMatchObject({ connection: live });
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

it("lets the renderer attach while a late cache read remains pending", async () => {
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
  expect(finished).toBe(true);
  await vi.advanceTimersByTimeAsync(10);
  await opening;
  expect(finished).toBe(true);
});

for (const retired of ["closed", "live"] as const) {
  it(`does not mount a late saved preview after it is ${retired}`, async () => {
    let release!: (value: import("@next-adroit/chat").ConversationReplay) => void;
    const stored = new Promise<import("@next-adroit/chat").ConversationReplay>((resolve) => {
      release = resolve;
    });
    const preview = prepareConversationPreview({
      parent: {} as HTMLElement,
      cache: { get: () => stored },
      machine: "a",
      session: "s",
      current: () => true,
      retry() {},
    });
    if (retired === "closed") preview.close();
    else preview.settled();
    release({ sessionId: "native", through: 1, stopped: false, updates: [] });
    expect(await preview.ready).toBe(false);
    expect(preview.available).toBe(false);
    preview.close();
  });
}

it("does not open transport when the pane was already aborted", async () => {
  vi.useFakeTimers();
  const abort = new AbortController();
  abort.abort();
  const open = vi.fn(() => new Promise<SessionChat>(() => {}));
  let finished = false;
  void openCachedConversation({
    parent: {} as HTMLElement,
    cache: { get: async () => undefined },
    machine: "a",
    session: "s",
    current: () => true,
    retry() {},
    open,
    signal: abort.signal,
  }).then(() => {
    finished = true;
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(finished).toBe(true);
  expect(open).not.toHaveBeenCalled();
});

it("keeps a late preview eligible until the caller finishes rendering live history", async () => {
  const live = connection();
  const preview = { mount: vi.fn(), close: vi.fn(), failed: vi.fn(), settled: vi.fn() };
  await openCachedConversation({
    parent: {} as HTMLElement,
    cache: { get: async () => undefined },
    machine: "a",
    session: "s",
    current: () => true,
    retry() {},
    preview,
    open: async () => live,
  });
  await Promise.resolve();
  expect(preview.settled).not.toHaveBeenCalled();
});

const saved = { sessionId: "s", through: 4, stopped: false, updates: [] };

it("goes on from the saved conversation when there is one", async () => {
  const live = connection();
  const open = vi.fn(async () => live);

  const opened = await resumeConversation(async () => saved, open);

  expect(opened).toBe(live);
  expect(open).toHaveBeenCalledExactlyOnceWith(saved);
});

it("opens the whole conversation when the host cannot go on from the saved one", async () => {
  const live = connection();
  const open = vi.fn(async (resume?: unknown) => {
    if (resume) throw new Error("the host's log does not go on from the saved conversation");
    return live;
  });

  const opened = await resumeConversation(async () => saved, open);

  expect(opened).toBe(live);
  expect(open).toHaveBeenLastCalledWith(undefined);
});

it("opens the whole conversation when nothing is saved or storage fails", async () => {
  const open = vi.fn(async () => connection());

  await resumeConversation(async () => undefined, open);
  await resumeConversation(async () => Promise.reject(new Error("denied")), open);

  expect(open.mock.calls).toEqual([[undefined], [undefined]]);
});

it("passes on any other failure to open", async () => {
  const failure = new Error("the link is gone");

  await expect(
    resumeConversation(
      async () => saved,
      async () => Promise.reject(failure),
    ),
  ).rejects.toBe(failure);
});
