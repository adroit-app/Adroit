// One attachment owns its streams and worker, never the terminal program.
import type { Update } from "./model.ts";

export interface TerminalChannel {
  recv(): Promise<Uint8Array | undefined>;
  send(bytes: Uint8Array): Promise<void>;
  close(): void;
}
export interface TerminalWorker {
  start(rows: number, cols: number): Promise<unknown>;
  feed(bytes: Uint8Array): Promise<{ update: Update; ms: number }>;
  input(json: string): Promise<Uint8Array>;
  finish(): Promise<unknown>;
  close(): void;
}
export interface AttachmentOptions {
  rows: number;
  cols: number;
  /** Resolve after drawing; stop waiting when the signal is aborted. */
  draw(update: Update, signal: AbortSignal): Promise<void>;
  /** JSON units retained while input waits; includes the active send. */
  maxPending?: number;
}

export function attachTerminal(
  channel: TerminalChannel,
  worker: TerminalWorker,
  options: AttachmentOptions,
) {
  const abort = new AbortController();
  let closed = false;
  let failure: string | undefined;
  let pending = 0;
  let workQueue = Promise.resolve();
  let inputQueue = Promise.resolve();
  const limit = options.maxPending ?? 32 * 1024 * 1024;

  function close() {
    if (closed) return;
    closed = true;
    abort.abort();
    channel.close();
    worker.close();
  }
  function fail(error: unknown) {
    if (!closed) failure = error instanceof Error ? error.message : String(error);
    close();
  }
  function work<T>(job: () => Promise<T>): Promise<T> {
    const result = workQueue.then(() => {
      if (closed) throw new Error("the terminal attachment is closed");
      return job();
    });
    workQueue = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  const started = work(() => worker.start(options.rows, options.cols));
  function input(message: unknown): Promise<void> {
    if (closed) return Promise.reject(new Error("the terminal attachment is closed"));
    let json: string;
    try {
      json = JSON.stringify(message);
      if (json === undefined) throw new Error("terminal input must be a JSON message");
    } catch (error) {
      return Promise.reject(error);
    }
    if (json.length > limit - pending) {
      const error = new Error("the terminal input queue is full; reconnect before sending more");
      fail(error);
      return Promise.reject(error);
    }
    pending += json.length;
    const result = inputQueue.then(async () => {
      const bytes = await work(() => worker.input(json));
      if (closed) throw new Error("the terminal attachment is closed");
      await channel.send(bytes);
    });
    inputQueue = result.then(
      () => {},
      () => {},
    );
    return result
      .catch((error) => {
        fail(error);
        throw error;
      })
      .finally(() => {
        pending -= json.length;
      });
  }

  const done = (async () => {
    try {
      await started;
      while (!closed) {
        const bytes = await channel.recv();
        if (closed) break;
        if (bytes === undefined) {
          await work(() => worker.finish());
          break;
        }
        const { update } = await work(() => worker.feed(bytes));
        if (closed) break;
        await options.draw(update, abort.signal);
        // The machine attaches with felis's eager offer. Awaiting drawing
        // paces this Link stream; it sends no pull-cycle end markers.
      }
    } catch (error) {
      fail(error);
    } finally {
      close();
    }
    return failure;
  })();

  return { input, close, done, idle: () => inputQueue };
}
