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
 * Makes `handle` draggable: `start` is asked, once a press has moved a few
 * pixels, for what the drag does. The click that ends a drag is swallowed.
 */
export function pointerDrag(handle: HTMLElement, start: () => Dragging | undefined): void {
  handle.addEventListener("pointerdown", (down) => {
    if (down.button !== 0) return;
    const from = { x: down.clientX, y: down.clientY };
    let dragging: Dragging | undefined;
    const press = new AbortController();
    const finish = () => {
      press.abort();
      if (!dragging) return;
      dragging.end();
      document.body.classList.remove("pointer-dragging");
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
        dragging?.drop(up.clientX, up.clientY);
        finish();
      },
      { signal: press.signal },
    );
    window.addEventListener("pointercancel", finish, { signal: press.signal });
    window.addEventListener(
      "keydown",
      (key) => {
        if (key.key !== "Escape") return;
        key.preventDefault();
        finish();
      },
      { signal: press.signal },
    );
  });
}
