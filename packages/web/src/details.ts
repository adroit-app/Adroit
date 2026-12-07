// The details panel: what the content shows, seen from the side, one tab at a
// time. Each tab's view is made the first time it is chosen and kept after.

import { element } from "./dom.ts";
import { type IconName, icon } from "./icons.ts";

export interface DetailView {
  element: HTMLElement;
  show(): void;
  hide(): void;
}

export interface DetailTab {
  name: string;
  label: string;
  icon: IconName;
  make(): DetailView;
}

export interface Details {
  element: HTMLElement;
  /** Shows the tab named `name`. */
  choose(name: string): void;
}

export function details(tabs: readonly DetailTab[], chosen = tabs[0]?.name): Details {
  const made = new Map<string, DetailView>();
  const buttons = new Map<string, HTMLButtonElement>();
  const content = element("div", { className: "details-content" });
  const bar = element("div", { className: "panel-tabs", role: "tablist" });
  for (const tab of tabs) {
    const button = element(
      "button",
      {
        type: "button",
        className: "panel-tab",
        role: "tab",
        title: tab.label,
        ariaLabel: tab.label,
      },
      icon(tab.icon, 13),
      element("span", { className: "panel-tab-label" }, tab.label),
    );
    button.addEventListener("click", () => choose(tab.name));
    buttons.set(tab.name, button);
    bar.append(button);
  }
  const choose = (name: string) => {
    for (const tab of tabs) {
      const on = tab.name === name;
      buttons.get(tab.name)?.classList.toggle("active", on);
      buttons.get(tab.name)?.setAttribute("aria-selected", String(on));
      let view = made.get(tab.name);
      if (on && view === undefined) {
        view = tab.make();
        made.set(tab.name, view);
        content.append(view.element);
      }
      if (on) view?.show();
      else view?.hide();
    }
  };
  if (chosen !== undefined) choose(chosen);
  return { element: element("div", { className: "details-panel" }, bar, content), choose };
}
