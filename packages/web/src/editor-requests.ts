// What the page asks of one editor, asked in order: each request once the
// one before it is answered, so what is read of the editor follows what was
// typed before it.

/** Asks the editor provider, in its terms. */
export type AskEditor = (request: Record<string, unknown>) => Promise<unknown>;

export class EditorRequests {
  readonly #ask: AskEditor;
  readonly #id: string;
  #last: Promise<unknown> = Promise.resolve();

  constructor(ask: AskEditor, id: string) {
    this.#ask = ask;
    this.#id = id;
  }

  /** Asks `request` after what was asked before; a refusal is only logged. */
  send(request: Record<string, unknown>): Promise<void> {
    return this.#then(async () => {
      try {
        await this.#asked(request);
      } catch (error) {
        console.warn("The editor did not take", request.op, error);
      }
    });
  }

  /** What the editor holds, after what was asked before. */
  text(): Promise<string> {
    return this.#then(() => this.#text("text"));
  }

  /**
   * What the editor holds, which it then holds no more, in one step that no
   * other request comes between; blank text is left where it is and answered
   * as nothing.
   */
  take(): Promise<string> {
    return this.#then(async () => {
      const text = await this.#text("text");
      if (!text.trim()) return "";
      await this.#asked({ op: "set", text: "" });
      return text;
    });
  }

  /** Ends the editor, answering what it held. */
  close(): Promise<string> {
    return this.#then(() => this.#text("close"));
  }

  async #text(op: "text" | "close"): Promise<string> {
    const { text } = (await this.#asked({ op })) as { text: string };
    return text;
  }

  #asked(request: Record<string, unknown>): Promise<unknown> {
    return this.#ask({ ...request, editor: this.#id });
  }

  #then<T>(next: () => Promise<T>): Promise<T> {
    const done = this.#last.then(next);
    this.#last = done.catch(() => {});
    return done;
  }
}
