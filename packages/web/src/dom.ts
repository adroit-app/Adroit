// Making the page's elements.

/** A `tag` element with `properties`, holding `children`. */
export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  properties: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: Array<Node | string>
): HTMLElementTagNameMap[K] {
  const made = Object.assign(document.createElement(tag), properties);
  made.append(...children);
  return made;
}

/**
 * Makes `children` what `parent` holds, in that order. One already in place
 * is not taken out, which would lay it out anew and lose its focus.
 */
export function holdOnly(parent: Element, children: readonly Element[]): void {
  const kept = new Set(children);
  for (const child of [...parent.children]) if (!kept.has(child)) child.remove();
  children.forEach((child, index) => {
    const at = parent.children[index] ?? null;
    if (at !== child) parent.insertBefore(child, at);
  });
}

/** Whether something opens in place of the focused pane's view, or in a tab of its own. */
export type OpenWhere = "here" | "tab";

/** Where a click or a key press asks for something to open. */
export function askedWhere(event: MouseEvent | KeyboardEvent): OpenWhere {
  return event.shiftKey ? "tab" : "here";
}

/** Keeps a press with Shift on what `pressed` matches in `within` from selecting text up to it. */
export function shiftSelectsNothing(within: HTMLElement, pressed: string): void {
  within.addEventListener("mousedown", (event) => {
    if (event.shiftKey && event.target instanceof Element && event.target.closest(pressed))
      event.preventDefault();
  });
}

/** Clicks `target` as a click with Shift held does. */
export function shiftClick(target: HTMLElement): void {
  target.dispatchEvent(
    new MouseEvent("click", { bubbles: true, cancelable: true, shiftKey: true }),
  );
}
