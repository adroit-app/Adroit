// Which of the page's windows tells the user of a machine's sessions: one
// window, the one holding a lock all that watch the machine ask for, and only while none of them is
// focused, so the user is told once however many windows are open.

/** The Web Locks API, as far as this asks of it. */
export interface Locks {
  request(name: string, granted: () => Promise<unknown>): Promise<unknown>;
}

/** Storage every window of the page shares. */
export interface Shared {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const LOCK = "adroit-notifier";
const FOCUSED = "adroit-focused-window";

export class Notifier {
  readonly #shared: Shared;
  readonly #window = crypto.randomUUID();
  #tells = false;

  /** Elects among the windows that watch the machine `machine`. */
  constructor(shared: Shared, locks: Locks | undefined, machine = "") {
    this.#shared = shared;
    if (!locks) {
      this.#tells = true;
      return;
    }
    // Held while the window lives: the next window takes it as this one goes.
    void locks
      .request(`${LOCK}:${machine}`, () => {
        this.#tells = true;
        return new Promise(() => {});
      })
      .catch(() => {
        this.#tells = true;
      });
  }

  focused(): void {
    this.#shared.setItem(FOCUSED, this.#window);
  }

  blurred(): void {
    if (this.#shared.getItem(FOCUSED) === this.#window) this.#shared.removeItem(FOCUSED);
  }

  /** Whether this window tells the user now. */
  get mayTell(): boolean {
    return this.#tells && this.#shared.getItem(FOCUSED) === null;
  }
}
