/** Delivering the first prompt belongs to starting a session, not opening a view. */
export class InitialPrompts {
  readonly #pending = new Map<string, { text: string; key: string; sending: boolean }>();
  constructor(readonly key: () => string = () => crypto.randomUUID()) {}

  add(id: string, text: string): void {
    if (text !== "") this.#pending.set(id, { text, key: this.key(), sending: false });
  }

  async flush(
    ready: readonly string[],
    send: (id: string, text: string, key: string) => Promise<void>,
    failed: (error: unknown) => void = () => {},
  ): Promise<void> {
    await Promise.all(
      ready.map(async (id) => {
        const pending = this.#pending.get(id);
        if (!pending || pending.sending) return;
        pending.sending = true;
        try {
          await send(id, pending.text, pending.key);
          if (this.#pending.get(id) === pending) this.#pending.delete(id);
        } catch (error) {
          pending.sending = false;
          failed(error);
        }
      }),
    );
  }
}
