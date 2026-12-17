import type { ConversationReplay, SessionChat } from "@next-adroit/chat";
import { cachedConversation } from "./cached-conversation.ts";
import type { ConversationCache } from "./conversation-cache.ts";

export type Preview = Pick<ReturnType<typeof cachedConversation>, "mount" | "failed" | "close">;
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

/** A slow or unavailable cache must not turn into a new network dependency. */
export function savedConversation(
  parts: Pick<Opening, "cache" | "machine" | "session">,
): Promise<ConversationReplay | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), 100);
    void parts.cache.get(parts.machine, parts.session).then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      () => {
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

export async function openCachedConversation(
  parts: Opening,
): Promise<{ connection: SessionChat; preview?: Preview } | { offline: Preview } | undefined> {
  let connection: SessionChat | null = null;
  let preview = parts.preview;
  let cancelled = parts.signal?.aborted ?? false;
  let cancel!: () => void;
  const aborted = new Promise<undefined>((resolve) => {
    cancel = () => resolve(undefined);
  });
  const stop = () => {
    cancelled = true;
    connection?.close();
    preview?.close();
    cancel();
  };
  parts.signal?.addEventListener("abort", stop, { once: true });
  const current = () => !cancelled && parts.current();
  const opening = Promise.resolve()
    .then(() => parts.open())
    .then(
      (value) => {
        connection = value;
        if (!current()) value.close();
        return { connection: value, error: null };
      },
      (error: unknown) => ({ connection: null, error }),
    );
  try {
    if (!preview) {
      const saved = savedConversation(parts);
      const replay = await Promise.race([
        saved,
        opening.then((opened) =>
          opened.connection
            ? opened.connection.replayed().then(
                () => undefined,
                () => saved,
              )
            : saved,
        ),
        aborted,
      ]);
      if (!current()) return;
      preview = replay ? cachedConversation(replay, parts.retry) : undefined;
    }
    preview?.mount(parts.parent);
    const opened = await Promise.race([opening, aborted]);
    if (!opened || !current()) {
      stop();
      return;
    }
    if (!opened.connection) {
      if (!preview) throw opened.error;
      preview.failed();
      return { offline: preview };
    }
    if (preview) {
      try {
        await Promise.race([opened.connection.replayed(), aborted]);
      } catch {
        opened.connection.close();
        if (!current()) {
          preview.close();
          return;
        }
        preview.failed();
        return { offline: preview };
      }
    }
    if (!current()) {
      stop();
      return;
    }
    return { connection: opened.connection, preview };
  } finally {
    parts.signal?.removeEventListener("abort", stop);
  }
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
