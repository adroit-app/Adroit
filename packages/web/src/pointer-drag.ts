// Dragging by the pointer, not by HTML drag and drop: the desktop app's
// webviews never deliver dragover or drop for a drag that starts in the page.

type Point = { x: number; y: number };

const SLOP = 4;

/** Whether a press has moved far enough from where it began to be a drag. */
export function began(from: Point, to: Point): boolean {
  return Math.hypot(to.x - from.x, to.y - from.y) > SLOP;
}

export interface Dragging {
  /** The pointer moved, the drag under way, to `x`, `y`. */
  over(x: number, y: number): void;
  /** The pointer was let go at `x`, `y`. */
  drop(x: number, y: number): void;
  /** The drag ended, dropped or not. */
  end(): void;
}

/**
 * Makes `handle` draggable by a mouse or a pen: `start` is asked, once a
 * press has moved a few pixels, for what the drag does. A touch is left to
 * scroll what it is on. The click that ends a drag, or follows one called
 * off with Escape, is swallowed.
 */
export function pointerDrag(handle: HTMLElement, start: () => Dragging | undefined): void {
  handle.addEventListener("pointerdown", (down) => {
    if (down.button !== 0 || down.pointerType === "touch") return;
    const from = { x: down.clientX, y: down.clientY };
    const mine = (event: PointerEvent) => event.pointerId === down.pointerId;
    let dragging: Dragging | undefined;
    let called = false;
    const press = new AbortController();
    const stop = () => {
      if (!dragging || called) return;
      called = true;
      dragging.end();
      document.body.classList.remove("pointer-dragging");
    };
    const finish = () => {
      press.abort();
      if (!dragging) return;
      stop();
      if (handle.hasPointerCapture(down.pointerId)) handle.releasePointerCapture(down.pointerId);
      const swallow = new AbortController();
      handle.addEventListener(
        "click",
        (click) => {
          click.preventDefault();
          click.stopImmediatePropagation();
        },
        { capture: true, once: true, signal: swallow.signal },
      );
      // A drag let go outside the handle ends with no click on it.
      setTimeout(() => swallow.abort(), 0);
    };
    window.addEventListener(
      "pointermove",
      (move) => {
        if (!mine(move) || called) return;
        if (!dragging) {
          if (!began(from, { x: move.clientX, y: move.clientY })) return;
          dragging = start();
          if (!dragging) {
            press.abort();
            return;
          }
          handle.setPointerCapture(down.pointerId);
          document.body.classList.add("pointer-dragging");
        }
        dragging.over(move.clientX, move.clientY);
      },
      { signal: press.signal },
    );
    window.addEventListener(
      "pointerup",
      (up) => {
        if (!mine(up)) return;
        if (!called) dragging?.drop(up.clientX, up.clientY);
        finish();
      },
      { signal: press.signal },
    );
    window.addEventListener(
      "pointercancel",
      (cancel) => {
        if (mine(cancel)) finish();
      },
      { signal: press.signal },
    );
    window.addEventListener(
      "keydown",
      (key) => {
        if (key.key !== "Escape" || !dragging || called) return;
        key.preventDefault();
        // The press goes on until let go; only then is its click swallowed.
        stop();
      },
      { signal: press.signal },
    );
  });
}
