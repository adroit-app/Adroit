// A watch of one of a machine's lists, opened again whenever it ends: a
// machine that fails to read a list once can still read it the next time.

/** A watch of a list, over once `ended` resolves, with why when there is a reason. */
export interface Watch {
  /** Gives the watch up; nothing more is told. */
  close(): void;
  readonly ended: Promise<string | null>;
}

/**
 * Keeps a watch `open` makes going until it is closed. `open` calls `arrived`
 * with each list. `issue` is told why the watch ended, or `lost` when it does
 * not say, and nothing once a list arrives again.
 */
export function keepWatch(
  open: (arrived: () => void) => Watch,
  issue: (reason?: string) => void,
  lost: string,
  wait: (ms: number, signal: AbortSignal) => Promise<void> = retryAfter,
): Watch {
  const abort = new AbortController();
  let current: Watch | undefined;
  const ended = (async () => {
    let delay = 500;
    while (!abort.signal.aborted) {
      let reason: string | null;
      try {
        current = open(() => {
          delay = 500;
          issue();
        });
        reason = await current.ended;
      } catch (error) {
        reason = error instanceof Error ? error.message : String(error);
      }
      current = undefined;
      if (abort.signal.aborted) break;
      issue(reason ?? lost);
      await wait(delay, abort.signal);
      delay = Math.min(5000, delay * 2);
    }
    return null;
  })();
  return {
    ended,
    close() {
      abort.abort();
      current?.close();
    },
  };
}

function retryAfter(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}
