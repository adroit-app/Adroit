// The asking end of a frame's port to Adroit's window.

import type { Asked, Headers, Told } from "./channel.ts";

/** An answer as its head arrived; its body follows. */
export interface Answer {
  status: number;
  headers: Headers;
  body: ReadableStream<Uint8Array<ArrayBuffer>>;
  /** Resolves once the body ended, broke or was given up. */
  ended: Promise<void>;
}

type Request = Omit<Extract<Asked, { kind: "request" }>, "kind" | "id">;
type Heard = (told: Told) => void;

/** One port to the window, over which several things are asked at once. */
export class Channel {
  readonly #port: MessagePort;
  readonly #heard = new Map<number, Heard>();
  #last = 0;
  #over = false;

  constructor(port: MessagePort, others: Heard = () => {}) {
    this.#port = port;
    port.onmessage = ({ data }: MessageEvent<Told>) => {
      if ("id" in data) this.#heard.get(data.id)?.(data);
      else if (data.kind === "over") {
        this.#over = true;
        this.end("the page is gone");
      } else others(data);
    };
  }

  /** Whether the window answers nothing more. */
  get over(): boolean {
    return this.#over;
  }

  tell(asked: Asked): void {
    this.#port.postMessage(asked);
  }

  /** Hears what is told of a new number, until `forget`. */
  hear(heard: Heard): number {
    const id = ++this.#last;
    this.#heard.set(id, heard);
    return id;
  }

  forget(id: number): void {
    this.#heard.delete(id);
  }

  /** Gives up everything asked and not answered whole. */
  end(reason: string): void {
    for (const [id, heard] of [...this.#heard]) heard({ kind: "failed", id, reason });
  }

  ask(request: Request, signal?: AbortSignal): Promise<Answer> {
    if (this.#over) return Promise.reject(new TypeError("the page is gone"));
    return new Promise((resolve, reject) => {
      let body: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>> | undefined;
      let end: () => void = () => {};
      const ended = new Promise<void>((resolve) => {
        end = resolve;
      });
      const stop = () => {
        end();
        this.forget(id);
        this.tell({ kind: "stop", id });
      };
      const id = this.hear((told) => {
        if (told.kind === "head") {
          resolve({
            status: told.status,
            headers: told.headers,
            body: new ReadableStream({
              start(controller) {
                body = controller;
              },
              cancel: stop,
            }),
            ended,
          });
        } else if (told.kind === "data") body?.enqueue(told.bytes);
        else if (told.kind === "end") {
          this.forget(id);
          body?.close();
          end();
        } else if (told.kind === "failed") {
          this.forget(id);
          const error = new TypeError(told.reason);
          if (body) body.error(error);
          else reject(error);
          end();
        }
      });
      signal?.addEventListener("abort", () => {
        stop();
        if (body) body.error(signal.reason);
        else reject(signal.reason);
      });
      this.tell({ kind: "request", id, ...request });
    });
  }
}
