import { type ConversationReplay, resumeRefused, type SessionChat } from "@next-adroit/chat";
import { cachedConversation } from "./cached-conversation.ts";
import type { ConversationCache } from "./conversation-cache.ts";

export type Preview = Pick<ReturnType<typeof cachedConversation>, "mount" | "failed" | "close"> & {
  ready?: Promise<boolean>;
  readonly available?: boolean;
  settled?(): void;
};
interface Opening {
  parent: HTMLElement;
  cache: Pick<ConversationCache, "get">;
  machine: string;
  session: string;
  open(): Promise<SessionChat>;
  current(): boolean;
  retry(): void;
  signal?: AbortSignal;
  preview?: Preview;
}

/** A slow storage read can still provide a preview while the live replay is pending. */
export function prepareConversationPreview(parts: Omit<Opening, "open" | "preview">) {
  let value: ReturnType<typeof cachedConversation> | undefined;
  let parent = parts.parent;
  let closed = false;
  let settled = false;
  let failed = false;
  const close = () => {
    closed = true;
    value?.close();
    parts.signal?.removeEventListener("abort", close);
  };
  parts.signal?.addEventListener("abort", close, { once: true });
  const ready = Promise.resolve()
    .then(() => parts.cache.get(parts.machine, parts.session))
    .then(
      (replay) => {
        if (!replay || closed || settled || parts.signal?.aborted || !parts.current()) return false;
        value = cachedConversation(replay, parts.retry);
        value.mount(parent);
        if (failed) value.failed();
        return true;
      },
      () => false,
    );
  return {
    ready,
    get available() {
      return value !== undefined;
    },
    mount(into: HTMLElement) {
      parent = into;
      value?.mount(into);
    },
    failed() {
      failed = true;
      value?.failed();
    },
    settled() {
      settled = true;
    },
    close,
  };
}

export async function openCachedConversation(
  parts: Opening,
): Promise<{ connection: SessionChat; preview?: Preview } | { offline: Preview } | undefined> {
  if (parts.signal?.aborted) {
    parts.preview?.close();
    return;
  }
  let connection: SessionChat | undefined;
  let cancelled = parts.signal?.aborted ?? false;
  const preview = parts.preview ?? prepareConversationPreview(parts);
  let cancel!: () => void;
  const aborted = new Promise<undefined>((resolve) => {
    cancel = () => resolve(undefined);
  });
  const stop = () => {
    cancelled = true;
    connection?.close();
    preview.close();
    cancel();
    parts.signal?.removeEventListener("abort", stop);
  };
  parts.signal?.addEventListener("abort", stop, { once: true });
  const current = () => !cancelled && parts.current();
  preview.mount(parts.parent);
  const opening = Promise.resolve()
    .then(() => parts.open())
    .then(
      (value) => {
        connection = value;
        if (!current()) value.close();
        return { connection: value, error: null };
      },
      (error: unknown) => ({ connection: undefined, error }),
    );
  const opened = await Promise.race([opening, aborted]);
  if (!opened || !current()) {
    stop();
    return;
  }
  if (!opened.connection) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      preview.ready ?? Promise.resolve(true),
      aborted,
      new Promise((resolve) => {
        timer = setTimeout(resolve, 1000);
      }),
    ]);
    clearTimeout(timer);
    parts.signal?.removeEventListener("abort", stop);
    if (!current()) {
      stop();
      return;
    }
    if (preview.available ?? true) {
      preview.failed();
      return { offline: preview };
    }
    preview.close();
    throw opened.error;
  }
  void opened.connection.replayed().then(
    () => {
      parts.signal?.removeEventListener("abort", stop);
    },
    () => {
      parts.signal?.removeEventListener("abort", stop);
    },
  );
  return { connection: opened.connection, preview };
}

/** Rendering can fetch images after the initial history marker has arrived. */
export async function replayWhileOpen(
  connection: SessionChat,
  signal: AbortSignal,
): Promise<boolean> {
  if (signal.aborted) {
    connection.close();
    return false;
  }
  let stop!: () => void;
  const cancelled = new Promise<false>((resolve) => {
    stop = () => {
      connection.close();
      resolve(false);
    };
  });
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([connection.replayed().then(() => true), cancelled]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/**
 * Opens a conversation going on from its saved copy, so only what came after
 * it is replayed; the whole of it when there is no copy or the host's log does
 * not go on from it.
 */
export async function resumeConversation(
  saved: () => Promise<ConversationReplay | undefined>,
  open: (resume?: ConversationReplay) => Promise<SessionChat>,
): Promise<SessionChat> {
  const resume = await saved().catch(() => undefined);
  if (!resume) return open(undefined);
  try {
    return await open(resume);
  } catch (error) {
    if (!resumeRefused(error)) throw error;
    return open(undefined);
  }
}
