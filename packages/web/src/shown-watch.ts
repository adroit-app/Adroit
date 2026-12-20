// Follows something a machine is asked about again and again: closely while it
// is shown, now and then otherwise, so that its place appears once it has any.

const SHOWN_MS = 1000;
const ASIDE_MS = 15_000;

export abstract class ShownWatch<T> {
  readonly #seen = new Set<() => void>();
  #on = false;
  #close = 0;
  #reading = false;
  #again = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(public told: T) {}

  /** Reads it as it is now; `close`, while it is shown. */
  protected abstract tell(close: boolean): Promise<T>;

  /** Calls `seen` each time what is told changes; returns a function that stops it. */
  subscribe(seen: () => void): () => void {
    this.#seen.add(seen);
    return () => this.#seen.delete(seen);
  }

  follow(on: boolean): void {
    if (on === this.#on) return;
    this.#on = on;
    clearTimeout(this.#timer);
    if (on) void this.read();
  }

  /** Follows closely until the function it returns is called. */
  closely(): () => void {
    this.#close++;
    void this.read();
    let held = true;
    return () => {
      if (held) this.#close--;
      held = false;
    };
  }

  async read(): Promise<void> {
    if (!this.#on) return;
    if (this.#reading) {
      this.#again = true;
      return;
    }
    this.#reading = true;
    clearTimeout(this.#timer);
    const told = await this.tell(this.#close > 0);
    this.#reading = false;
    if (!this.#on) return;
    if (JSON.stringify(told) !== JSON.stringify(this.told)) {
      this.told = told;
      for (const seen of this.#seen) seen();
    }
    if (this.#again) {
      this.#again = false;
      await this.read();
      return;
    }
    this.#timer = setTimeout(() => void this.read(), this.#close > 0 ? SHOWN_MS : ASIDE_MS);
  }
}

export function problemOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
