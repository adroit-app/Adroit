/**
 * Whether the last press chose what to read by touch, which leaves the keyboard
 * closed. A press in a prompt or a terminal, a mouse or a key still enters it.
 */
export function choosingByTouch(
  sidebar: HTMLElement,
  narrow: { readonly matches: boolean },
  signal?: AbortSignal,
): () => boolean {
  let choosing = false;
  const options = { capture: true, ...(signal ? { signal } : {}) };
  document.addEventListener(
    "pointerdown",
    (event) => {
      const within = event.composedPath();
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
    "keydown",
    () => {
      choosing = false;
    },
    options,
  );
  return () => choosing;
}
