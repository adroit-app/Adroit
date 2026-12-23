import { heading } from "./row-swipe.ts";

/**
 * Whether the last press chose what to read by touch, which leaves the keyboard
 * closed. A press in a prompt or a terminal, a mouse or a key still enters it,
 * but not a finger that moved on to swipe or scroll.
 */
export function choosingByTouch(
  sidebar: HTMLElement,
  narrow: { readonly matches: boolean },
  signal?: AbortSignal,
): () => boolean {
  let choosing = false;
  let pressed: { x: number; y: number } | undefined;
  const options = { capture: true, ...(signal ? { signal } : {}) };
  document.addEventListener(
    "pointerdown",
    (event) => {
      const within = event.composedPath();
      pressed = event.pointerType === "touch" ? { x: event.clientX, y: event.clientY } : undefined;
      choosing =
        event.pointerType === "touch" &&
        (within.includes(sidebar) ||
          (narrow.matches &&
            !within.some(
              (node) =>
                node instanceof HTMLElement && node.matches("adroit-chat, .terminal-screen"),
            )));
    },
    options,
  );
  document.addEventListener(
    "pointermove",
    (event) => {
      if (!pressed || !narrow.matches || event.pointerType !== "touch") return;
      if (heading(event.clientX - pressed.x, event.clientY - pressed.y)) choosing = true;
    },
    options,
  );
  document.addEventListener(
    "keydown",
    () => {
      choosing = false;
    },
    options,
  );
  return () => choosing;
}
