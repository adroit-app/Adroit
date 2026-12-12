// A context menu where the pointer pressed: its choices are buttons, moved
// between with the arrow keys, and it closes on a choice, Escape, or a
// press anywhere else.

import { element } from "./dom.ts";
import { shownKey } from "./shell.ts";

export interface Choice {
  label: string;
  run(): void;
  /** Whether the choice begins a group drawn apart from the one before. */
  apart?: boolean;
  /** The keys that do the same, named beside it. */
  keys?: string;
}

let shown: (() => void) | undefined;

/** Shows `choices` at `x`, `y` in the window, in place of any menu shown. */
export function showContextMenu(x: number, y: number, choices: readonly Choice[]): void {
  shown?.();
  if (choices.length === 0) return;
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const items = choices.map((choice) =>
    element(
      "button",
      {
        className: `context-item${choice.apart ? " apart" : ""}${choice.keys ? " keyed" : ""}`,
        type: "button",
        role: "menuitem",
      },
      ...(choice.keys
        ? [
            element("span", {}, choice.label),
            element(
              "kbd",
              { className: "context-key" },
              choice.keys.split(" ").map(shownKey).join(" "),
            ),
          ]
        : [choice.label]),
    ),
  );
  const menu = element("div", { className: "context-menu", role: "menu" }, ...items);
  const outside = (event: PointerEvent) => {
    if (!(event.target instanceof Node && menu.contains(event.target))) close();
  };
  const close = () => {
    shown = undefined;
    menu.remove();
    removeEventListener("pointerdown", outside, true);
    removeEventListener("blur", close);
  };
  items.forEach((item, at) => {
    item.addEventListener("click", () => {
      close();
      before?.focus({ preventScroll: true });
      choices[at]?.run();
    });
  });
  menu.addEventListener("keydown", (event) => {
    const at = items.findIndex((item) => item === document.activeElement);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined) items[(at + step + items.length) % items.length]?.focus();
    else if (event.key === "Home") items[0]?.focus();
    else if (event.key === "End") items.at(-1)?.focus();
    else if (event.key === "Escape") {
      close();
      before?.focus({ preventScroll: true });
    } else return;
    event.preventDefault();
    event.stopPropagation();
  });
  document.body.append(menu);
  // Kept inside the window, flipped back from the edge it would cross.
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(0, x + width > innerWidth ? x - width : x)}px`;
  menu.style.top = `${Math.max(0, y + height > innerHeight ? y - height : y)}px`;
  addEventListener("pointerdown", outside, true);
  addEventListener("blur", close);
  items[0]?.focus();
  shown = close;
}
