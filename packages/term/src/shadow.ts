import type { Palette } from "./attach.ts";
import type { CellSize, Update } from "./model.ts";
import type { Job, Reply } from "./worker.ts";
import Worker from "./worker.ts?worker&inline";

/** Each request is acknowledged before more wire is queued for the worker. */
export class Shadow {
  readonly #worker = new Worker();
  #next = 0;
  #closed = false;
  readonly #pending = new Map<
    number,
    { resolve: (reply: Reply) => void; reject: (error: Error) => void }
  >();
  constructor() {
    this.#worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      const pending = this.#pending.get(data.id);
      if (!pending) return;
      this.#pending.delete(data.id);
      if (data.error) pending.reject(new Error(data.error));
      else pending.resolve(data);
    };
    this.#worker.onerror = (error) => this.close(new Error(error.message));
  }
  start(rows: number, cols: number, cellSize?: CellSize, palette?: Palette): Promise<Reply> {
    return this.#call({ op: "start", rows, cols, cellSize, palette });
  }
  async theme(palette: Palette): Promise<{ update: Update; ms: number }> {
    const reply = await this.#call({ op: "theme", palette });
    if (!reply.update) throw new Error("the terminal worker returned no screen update");
    return { update: reply.update, ms: reply.ms };
  }
  async feed(bytes: Uint8Array): Promise<{ update: Update; ms: number }> {
    const owned = new Uint8Array(bytes);
    const reply = await this.#call({ op: "feed", bytes: owned.buffer }, [owned.buffer]);
    if (!reply.update) throw new Error("the terminal worker returned no screen update");
    return { update: reply.update, ms: reply.ms };
  }
  finish(): Promise<Reply> {
    return this.#call({ op: "finish" });
  }
  async input(json: string): Promise<Uint8Array> {
    const reply = await this.#call({ op: "input", json });
    if (!reply.bytes) throw new Error("the terminal worker returned no input frame");
    return new Uint8Array(reply.bytes);
  }
  async scroll(rows: number): Promise<Uint8Array> {
    const reply = await this.#call({ op: "scroll", rows });
    if (!reply.bytes) throw new Error("the terminal worker returned no viewport frame");
    return new Uint8Array(reply.bytes);
  }
  close(error = new Error("the terminal view closed")): void {
    this.#closed = true;
    this.#worker.terminate();
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
  }
  #call(job: Job, transfer: Transferable[] = []): Promise<Reply> {
    if (this.#closed) return Promise.reject(new Error("the terminal view is closed"));
    if (this.#pending.size !== 0)
      return Promise.reject(
        new Error("await the previous terminal worker request before sending more wire"),
      );
    const id = ++this.#next;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      try {
        this.#worker.postMessage({ ...job, id }, transfer);
      } catch (error) {
        this.#pending.delete(id);
        reject(error);
      }
    });
  }
}
