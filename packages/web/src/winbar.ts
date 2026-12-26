// A window's bar, as Vim's winbar: how its view stands, its name, written in
// place to rename it, what the view is in for a while, the window's menu, and
// closing it.

import { showContextMenu } from "./context-menu.ts";
import { element } from "./dom.ts";
import type { Winbar, WinbarHandle } from "./shell.ts";
import { type MenuEntry, windowMenu } from "./window-menu.ts";

export interface WinbarParts {
  /** The name drawn until a view says one. */
  label: string;
  /** What the menu offers of the window, after what it offers of the view. */
  window(): MenuEntry[];
  /** Closes the window; no close button without it. */
  close?(): void;
  /** Where the focus goes once a name is written or put aside. */
  settled?(): void;
}

export interface WinbarStrip {
  element: HTMLElement;
  /** The part a window is dragged by. */
  name: HTMLElement;
  /** What the view says the bar holds. */
  set(bar: Winbar): WinbarHandle;
  /** Whether a view said what the bar holds. */
  readonly said: boolean;
  /** Draws `label` as the name, while no view said one. */
  labelled(label: string): void;
}

export function winbarStrip(parts: WinbarParts): WinbarStrip {
  let bar: Winbar | undefined;
  let editing = false;
  const mark = element("span", { className: "content-pane-mark" });
  const name = element("span", { className: "content-pane-name" }, parts.label);
  const editor = element("input", {
    type: "text",
    className: "content-pane-rename",
    ariaLabel: "Name",
    spellcheck: false,
    autocomplete: "off",
    hidden: true,
  });
  const extra = element("span", { className: "content-pane-extra" });
  const more = element(
    "button",
    {
      type: "button",
      className: "content-pane-menu",
      ariaLabel: "Window menu",
      title: "Window menu",
      ariaHasPopup: "menu",
    },
    "⋯",
  );
  const strip = element(
    "header",
    { className: "content-pane-strip" },
    mark,
    name,
    editor,
    extra,
    more,
  );
  if (parts.close) {
    const close = element(
      "button",
      {
        type: "button",
        className: "content-pane-close",
        ariaLabel: "Close pane",
        title: "Close pane",
      },
      "×",
    );
    close.addEventListener("click", () => parts.close?.());
    strip.append(close);
  }

  const endRename = () => {
    editing = false;
    editor.hidden = true;
    name.hidden = false;
  };
  const rename = () => {
    if (bar?.rename === undefined) return;
    editing = true;
    editor.value = bar.name;
    editor.hidden = false;
    name.hidden = true;
    editor.focus();
    editor.select();
  };
  name.addEventListener("dblclick", rename);
  editor.addEventListener("blur", endRename);
  editor.addEventListener("keydown", (event) => {
    if (event.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      endRename();
      parts.settled?.();
    } else if (event.key === "Enter") {
      event.preventDefault();
      const typed = editor.value;
      const was = bar?.name;
      endRename();
      parts.settled?.();
      if (typed !== was) bar?.rename?.(typed);
    } else return;
    event.stopPropagation();
  });
  more.addEventListener("click", () => {
    const at = more.getBoundingClientRect();
    showContextMenu(at.right, at.bottom + 2, windowMenu(bar?.menu?.() ?? [], parts.window()));
  });

  const refreshMenu = () => {
    more.hidden = bar?.menu === undefined && parts.window().length === 0;
  };
  refreshMenu();
  return {
    element: strip,
    name,
    get said() {
      return bar !== undefined;
    },
    set(next) {
      bar = next;
      refreshMenu();
      mark.replaceChildren(...(next.mark ? [next.mark] : []));
      if (!editing) name.textContent = next.name;
      const extras = next.extra ?? [];
      // Put in again, a button being pressed would lose its press and its focus.
      if (
        extras.length !== extra.children.length ||
        extras.some((one, at) => one !== extra.children[at])
      )
        extra.replaceChildren(...extras);
      return { rename };
    },
    labelled(label) {
      refreshMenu();
      if (bar === undefined) name.textContent = label;
    },
  };
}
