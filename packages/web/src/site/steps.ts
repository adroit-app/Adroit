// The steps back and forward of a web page's tab. Its frame is made afresh for
// each step, so what the page tells is all there is to know them by.

/** How a page came to an address. */
export type How =
  /** As a document of its own. */
  | "loads"
  /** As a step its script added. */
  | "pushes"
  /** In place of the address before. */
  | "replaces"
  /** To one before or after, or to another part of the document. */
  | "steps";

export class Steps {
  readonly #urls: string[] = [];
  #at = -1;
  /** Whether the document asked for is yet to tell where it is. */
  #asked = false;
  /** Whether the page at the step loaded to its end. */
  #whole = false;

  get now(): string | undefined {
    return this.#urls[this.#at];
  }

  /** The window asks for `url`. */
  ask(url: string): void {
    if (this.#asked) this.#urls[this.#at] = url;
    else if (url !== this.now) this.#push(url);
    this.#begun();
  }

  step(by: -1 | 0 | 1): string | undefined {
    const url = this.#urls[this.#at + by];
    if (url === undefined) return undefined;
    this.#at += by;
    this.#begun();
    return url;
  }

  /** The page tells that it is at `url`. */
  came(url: string, how: How, loading: boolean): void {
    const goes = () => {
      // Led on before it was there, a page is no place to come back to, or it would lead on again.
      if (this.#asked || how === "replaces" || (how === "loads" && !this.#whole))
        this.#urls[this.#at] = url;
      else if (how === "steps" && url === this.#urls[this.#at - 1]) this.#at--;
      else if (how === "steps" && url === this.#urls[this.#at + 1]) this.#at++;
      else this.#push(url);
      if (how === "loads") this.#whole = false;
    };
    if (this.#asked || url !== this.now) goes();
    this.#asked = false;
    if (!loading) this.#whole = true;
  }

  #begun(): void {
    this.#asked = true;
    this.#whole = false;
  }

  #push(url: string): void {
    this.#urls.splice(this.#at + 1, Number.POSITIVE_INFINITY, url);
    this.#at++;
  }
}

/** Whether the document this runs in was come to by a step back or forward. */
export const stepped = (): boolean =>
  performance
    .getEntriesByType("navigation")
    .some((one) => "type" in one && one.type === "back_forward");
