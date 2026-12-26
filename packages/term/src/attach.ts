// One attachment owns its streams and worker, never the terminal program.
import type { CellSize, Update } from "./model.ts";

export interface TerminalChannel {
  recv(): Promise<Uint8Array | undefined>;
  send(bytes: Uint8Array): Promise<void>;
  close(): void;
}
/** A theme's colours, `#rrggbb`: the sixteen, the text's and the ground's. */
export interface Palette {
  palette: string[];
  foreground: string;
  background: string;
}
export interface TerminalWorker {
  start(rows: number, cols: number, cellSize?: CellSize, palette?: Palette): Promise<unknown>;
  theme(palette: Palette): Promise<{ update: Update; ms: number }>;
  feed(bytes: Uint8Array): Promise<{ update: Update; ms: number }>;
  input(json: string): Promise<Uint8Array>;
  scroll(rows: number): Promise<Uint8Array>;
  finish(): Promise<unknown>;
  close(): void;
}
export interface AttachmentOptions {
  rows: number;
  cols: number;
  cellSize?: CellSize;
  /** The theme it starts in. */
  palette?: Palette;
  /** Takes each change of the screen as it is known; drawing it may come later. */
  update(update: Update): void;
  /** JSON units retained while input waits; includes the active send. */
  maxPending?: number;
  /** Bytes of output held while the worker takes in what came before them. */
  maxUnread?: number;
}

export function attachTerminal(
  channel: TerminalChannel,
  worker: TerminalWorker,
  options: AttachmentOptions,
) {
  let closed = false;
  let failure: string | undefined;
  let pending = 0;
  let workQueue = Promise.resolve();
  let inputQueue = Promise.resolve();
  const limit = options.maxPending ?? 32 * 1024 * 1024;
  const unreadLimit = options.maxUnread ?? 8 * 1024 * 1024;
  let arrived: Uint8Array[] = [];
  let unread = 0;
  // How the output ended, once it has: taking in what arrived comes first.
  let ended: (() => Promise<unknown>) | undefined;
  let wake = () => {};
  let changed = Promise.resolve();
  // Wakes whichever of the reader and the feeder waits for the other.
  function change() {
    wake();
    changed = new Promise((resolve) => {
      wake = resolve;
    });
  }
  change();

  function close() {
    if (closed) return;
    closed = true;
    channel.close();
    worker.close();
    wake();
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

  const started = work(() =>
    worker.start(options.rows, options.cols, options.cellSize, options.palette),
  );

  async function theme(palette: Palette): Promise<void> {
    const { update } = await work(() => worker.theme(palette));
    if (!closed) options.update(update);
  }
  function input(message: unknown): Promise<void> {
    if (closed) return Promise.reject(new Error("the terminal attachment is closed"));
    let json: string;
    try {
      json = JSON.stringify(message);
      if (json === undefined) throw new Error("terminal input must be a JSON message");
    } catch (error) {
      return Promise.reject(error);
    }
    return enqueue(json.length, () => worker.input(json));
  }

  function scroll(rows: number): Promise<void> {
    if (!Number.isInteger(rows) || rows < -2147483648 || rows > 2147483647)
      return Promise.reject(new Error("viewport steps must be a signed 32-bit integer"));
    return enqueue(8 + String(rows).length, () => worker.scroll(rows));
  }

  function enqueue(size: number, encode: () => Promise<Uint8Array>): Promise<void> {
    if (closed) return Promise.reject(new Error("the terminal attachment is closed"));
    if (size > limit - pending) {
      const error = new Error("the terminal input queue is full; reconnect before sending more");
      fail(error);
      return Promise.reject(error);
    }
    pending += size;
    const result = inputQueue.then(async () => {
      const bytes = await work(encode);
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
        pending -= size;
      });
  }

  // Reading never waits for drawing. The machine attaches with felis's eager
  // offer, which sends every change as it happens, several to a drawn frame,
  // and sends no fewer to a window that reads slowly: one that waited would
  // show an ever older screen.
  async function read(): Promise<void> {
    await started;
    while (!closed) {
      if (unread >= unreadLimit) {
        await changed;
        continue;
      }
      const bytes = await channel.recv();
      if (closed) return;
      if (bytes === undefined) ended = () => work(() => worker.finish());
      else {
        arrived.push(bytes);
        unread += bytes.length;
      }
      change();
      if (ended) return;
    }
  }

  const done = (async () => {
    try {
      await started;
      void read().catch((error) => {
        ended = () => Promise.reject(error);
        change();
      });
      while (!closed) {
        if (arrived.length === 0) {
          if (ended) {
            await ended();
            break;
          }
          await changed;
          continue;
        }
        const bytes = joined(arrived, unread);
        arrived = [];
        unread = 0;
        change();
        const { update } = await work(() => worker.feed(bytes));
        if (closed) break;
        options.update(update);
      }
    } catch (error) {
      fail(error);
    } finally {
      close();
    }
    return failure;
  })();

  return { input, scroll, theme, close, done, idle: () => inputQueue };
}

function joined(pieces: Uint8Array[], length: number): Uint8Array {
  const [only] = pieces;
  if (only && pieces.length === 1) return only;
  const whole = new Uint8Array(length);
  let at = 0;
  for (const piece of pieces) {
    whole.set(piece, at);
    at += piece.length;
  }
  return whole;
}
