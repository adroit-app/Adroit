// A view taken out of the page loses where its parts were scrolled to in a
// browser without `moveBefore`, as WebKit is; the page puts it back itself.

/** What of an element the scroll positions are read and written through. */
export interface Scrolled {
  scrollTop: number;
  scrollLeft: number;
  readonly scrollHeight?: number;
  readonly clientHeight?: number;
  readonly scrollWidth?: number;
  readonly clientWidth?: number;
  readonly updateComplete?: Promise<unknown>;
  requestUpdate?(): void;
  dispatchEvent?(event: Event): boolean;
  readonly children: ArrayLike<Scrolled>;
  readonly shadowRoot: { readonly children: ArrayLike<Scrolled> } | null;
}

/** Reads where `root` and everything in it, shadow roots included, are scrolled to; the function returned scrolls them back there. */
export function keepScroll(root: Scrolled): (current?: () => boolean) => void | Promise<void> {
  const kept: Array<[Scrolled, number, number]> = [];
  const renderers: Scrolled[] = [];
  const visit = (at: Scrolled) => {
    if (at.requestUpdate && at.updateComplete) renderers.push(at);
    if (
      at.scrollTop !== 0 ||
      at.scrollLeft !== 0 ||
      (at.scrollHeight ?? 0) > (at.clientHeight ?? 0) ||
      (at.scrollWidth ?? 0) > (at.clientWidth ?? 0)
    )
      kept.push([at, at.scrollTop, at.scrollLeft]);
    for (const child of Array.from(at.children)) visit(child);
    if (at.shadowRoot) for (const child of Array.from(at.shadowRoot.children)) visit(child);
  };
  visit(root);
  return (current = () => true) => {
    const apply = () => {
      if (!current()) return;
      for (const [at, top, left] of kept) {
        at.scrollTop = top;
        at.scrollLeft = left;
        at.dispatchEvent?.(new Event("scroll"));
      }
    };
    // Reconnected renderers may rebuild followers on their next update. Settle
    // that update first so it cannot overwrite the position on the next token.
    for (const renderer of renderers) renderer.requestUpdate?.();
    if (renderers.length)
      return Promise.allSettled(renderers.map((renderer) => renderer.updateComplete)).then(apply);
    apply();
  };
}
