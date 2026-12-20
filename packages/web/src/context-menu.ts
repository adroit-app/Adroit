// A context menu where the pointer pressed: its choices are buttons, moved
// between with the arrow keys, and it closes on a choice, Escape, or a
// press anywhere else.

import { element } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";
import { shownKey } from "./shell.ts";
import { safeViewport } from "./viewport.ts";

export interface Choice {
  label: string;
  icon?: IconName;
  run(): void;
  /** Whether the choice begins a group drawn apart from the one before. */
  apart?: boolean;
  /** The keys that do the same, named beside it. */
  keys?: string;
  /** Marked as the value chosen now, where the menu picks one of several. */
  checked?: boolean;
  /** Offered, but nothing to do now. */
  disabled?: boolean;
  /** Whether it takes something away. */
  danger?: boolean;
}

let shown: (() => void) | undefined;

/**
 * Shows `choices` at `x`, `y` in the window, in place of any menu shown;
 * `above` puts its foot at `y`, for a menu opened from the bottom of a pane.
 */
export function showContextMenu(
  x: number,
  y: number,
  choices: readonly Choice[],
  above = false,
): void {
  shown?.();
  if (choices.length === 0) return;
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const items = choices.map((choice) =>
    element(
      "button",
      {
        className: `context-item${choice.apart ? " apart" : ""}${choice.keys ? " keyed" : ""}${choice.icon ? " pictured" : ""}${choice.danger ? " danger" : ""}`,
        type: "button",
        disabled: choice.disabled === true,
        role: choice.checked === undefined ? "menuitem" : "menuitemradio",
        ...(choice.checked === undefined ? {} : { ariaChecked: String(choice.checked) }),
      },
      ...(choice.icon
        ? [element("span", { className: "context-icon" }, icon(choice.icon, 14))]
        : []),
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
  const usable = items.filter((item) => !item.disabled);
  menu.addEventListener("keydown", (event) => {
    const at = usable.findIndex((item) => item === document.activeElement);
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (step !== undefined) usable[(at + step + usable.length) % usable.length]?.focus();
    else if (event.key === "Home") usable[0]?.focus();
    else if (event.key === "End") usable.at(-1)?.focus();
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
  const bounds = safeViewport();
  const left = x + width > bounds.right ? x - width : x;
  menu.style.left = `${Math.max(bounds.left, Math.min(left, bounds.right - width))}px`;
  const top = above
    ? y - height < bounds.top
      ? y
      : y - height
    : y + height > bounds.bottom
      ? y - height
      : y;
  menu.style.top = `${Math.max(bounds.top, Math.min(top, bounds.bottom - height))}px`;
  addEventListener("pointerdown", outside, true);
  addEventListener("blur", close);
  usable[0]?.focus();
  shown = close;
}
