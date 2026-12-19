// Answering a confirmation from the keyboard: the first letter of what it
// offers to do says yes, Escape says no, and each button names its key.

import { element } from "./dom.ts";

type Pressed = Pick<
  KeyboardEvent,
  "key" | "ctrlKey" | "metaKey" | "altKey" | "repeat" | "isComposing"
>;

/** The key that says yes to a confirmation whose button reads `label`. */
export function yesKey(label: string): string {
  return label.slice(0, 1).toLowerCase();
}

/** What `pressed` answers where `yes` says yes, if it answers at all. */
export function answerOf(pressed: Pressed, yes: string): "yes" | "no" | undefined {
  if (pressed.isComposing || pressed.ctrlKey || pressed.metaKey || pressed.altKey) return undefined;
  if (pressed.key === "Escape") return "no";
  // A key still held from before the question was asked does not answer it.
  return !pressed.repeat && pressed.key.toLowerCase() === yes ? "yes" : undefined;
}

/**
 * Names the keys of `yes` and `no` on the buttons, and clicks them for the
 * keys pressed in `where` until `signal` aborts.
 */
export function answerByKeys(
  where: HTMLElement | Document,
  yes: HTMLButtonElement,
  no: HTMLButtonElement,
  signal?: AbortSignal,
): void {
  const key = yesKey(yes.textContent ?? "");
  name(yes, key, key);
  name(no, "Escape", "Esc");
  const hear = (event: Event) => {
    if (!(event instanceof KeyboardEvent)) return;
    const answer = answerOf(event, key);
    if (answer === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    (answer === "yes" ? yes : no).click();
  };
  where.addEventListener("keydown", hear, { capture: true, ...(signal && { signal }) });
}

function name(button: HTMLButtonElement, key: string, shown: string): void {
  button.setAttribute("aria-keyshortcuts", key);
  const mark = element("kbd", { className: "answer-key" }, shown);
  mark.ariaHidden = "true";
  button.append(mark);
}
