// Adroit Link in the browser, with types: pairing with a machine, linking to
// it over WebSocket, and its streams. The link runs in WebAssembly built from
// crates/link-web (`just wasm`); call `init` or `initSync` once first.

import {
  connect as connectRaw,
  fingerprintOf,
  generateCode,
  generateSecret,
  default as init,
  initSync,
  pair as pairRaw,
  type Link as RawLink,
} from "../wasm/adroit_link_web.js";

export { fingerprintOf, generateCode, generateSecret, init, initSync };

/**
 * A link as a transport holds it: the browser's WebAssembly build, or the
 * desktop shell, which holds it for the page.
 */
export interface Carrier {
  open(name: string): CarriedStream;
  /** Resolves with why the link closed, once it has. */
  closed(): Promise<unknown>;
  /** Closes the link and lets it go. */
  free(): void;
}

/** A stream as a transport holds it. */
export interface CarriedStream {
  send(message: Uint8Array): Promise<unknown>;
  /** The next message, or `undefined` once the other side ended the stream. */
  recv(): Promise<unknown>;
  finish(): void;
  reset(reason: string): void;
  /** Lets the stream go. */
  free(): void;
}

/**
 * Asks the machine at `url` to pair with the key whose secret is `secret`,
 * under `name`, with the `code` the page shows its user to type on the
 * machine. Resolves with the machine's fingerprint.
 */
export async function pair(
  url: string,
  secret: Uint8Array,
  name: string,
  code: string,
  queued?: () => void,
): Promise<string> {
  return (await pairRaw(url, secret, name, code, queued)) as string;
}

/** Links to the machine at `url` whose fingerprint is `server`. */
export async function connect(url: string, secret: Uint8Array, server: string): Promise<Link> {
  return new Link((await connectRaw(url, secret, server)) as RawLink);
}

/** The streams that are a machine's own, whatever environment a window is in. */
const MACHINE_WIDE: ReadonlySet<string> = new Set([
  "server",
  "metrics",
  "pairing",
  "environments",
  "site",
]);

export class Link {
  readonly #raw: Carrier;
  #closed = false;

  constructor(raw: Carrier) {
    this.#raw = raw;
  }

  open(name: string): Stream {
    return new Stream(this.#raw.open(name));
  }

  /**
   * The same link with its streams opened in the environment `id` of the
   * machine, but for those that are the machine's own. Closing it closes
   * nothing: the link it was made from does.
   */
  within(id: string): Link {
    const raw = this.#raw;
    return new Link({
      open: (name) => raw.open(MACHINE_WIDE.has(name) ? name : `@${id}/${name}`),
      closed: () => raw.closed(),
      free: () => {},
    });
  }

  /** Resolves with why the link closed, once it has. */
  async closed(): Promise<string> {
    return (await this.#raw.closed()) as string;
  }

  /**
   * Closes the link and every stream on it; once closed, closing it again
   * does nothing. A link is not closed when the page merely lets it go, as
   * the garbage collector never frees it.
   */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#raw.free();
  }

  /**
   * Sends `request` as JSON on a new stream `name` and resolves with the one
   * answer, as the `sessions` and `pairing` streams take requests.
   */
  async ask<Reply>(name: string, request: unknown): Promise<Reply> {
    const stream = this.open(name);
    try {
      await stream.sendJson(request);
      // Ended at once: the machine holds a stream open until both sides end
      // it, and only so many at a time.
      stream.finish();
      const reply = await stream.recvJson<Reply>();
      if (reply === undefined) {
        throw new Error(`the ${name} stream ended with no answer`);
      }
      return reply;
    } finally {
      stream.close();
    }
  }
}

export class Stream {
  readonly #raw: CarriedStream;
  #closed = false;

  constructor(raw: CarriedStream) {
    this.#raw = raw;
  }

  async send(message: Uint8Array): Promise<void> {
    await this.#raw.send(message);
  }

  /** The next message, or `undefined` once the other side ended the stream. */
  async recv(): Promise<Uint8Array | undefined> {
    return (await this.#raw.recv()) as Uint8Array | undefined;
  }

  async sendJson(message: unknown): Promise<void> {
    await this.send(new TextEncoder().encode(JSON.stringify(message)));
  }

  async recvJson<Message>(): Promise<Message | undefined> {
    const message = await this.recv();
    return message === undefined
      ? undefined
      : (JSON.parse(new TextDecoder().decode(message)) as Message);
  }

  finish(): void {
    this.#raw.finish();
  }

  reset(reason: string): void {
    this.#raw.reset(reason);
  }

  /**
   * Gives the stream up: reset if either side has not ended it, so a send
   * or a receive still waiting fails, and its memory freed, as the garbage
   * collector never frees it. Closing it again does nothing.
   */
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    this.#raw.reset("the stream was closed");
    this.#raw.free();
  }
}
