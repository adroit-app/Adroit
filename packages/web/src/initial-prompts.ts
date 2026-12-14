import type { ContentBlock } from "@adroit-app/chat-core";

/** Delivering the first prompt belongs to starting a session, not opening a view. */
export class InitialPrompts {
  readonly #pending = new Map<string, { prompt: ContentBlock[]; key: string; sending: boolean }>();
  constructor(readonly key: () => string = () => crypto.randomUUID()) {}

  add(id: string, prompt: ContentBlock[]): void {
    if (prompt.length > 0) this.#pending.set(id, { prompt, key: this.key(), sending: false });
  }

  async flush(
    ready: readonly string[],
    send: (id: string, prompt: ContentBlock[], key: string) => Promise<void>,
    failed: (error: unknown) => void = () => {},
  ): Promise<void> {
    await Promise.all(
      ready.map(async (id) => {
        const pending = this.#pending.get(id);
        if (!pending || pending.sending) return;
        pending.sending = true;
        try {
          await send(id, pending.prompt, pending.key);
          if (this.#pending.get(id) === pending) this.#pending.delete(id);
        } catch (error) {
          pending.sending = false;
          failed(error);
        }
      }),
    );
  }
}
