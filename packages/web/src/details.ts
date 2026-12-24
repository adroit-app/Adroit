// The details panel: what the content shows, seen from the side, one tab at a
// time, over a foot shown under every tab. Each component is made the first
// time its tab is chosen and kept after; one folded or out of sight is hidden.

import "./details-parts.css";
import { element } from "./dom.ts";
import { icon } from "./icons.ts";
import { isAction, keysIn } from "./keys.ts";
import { componentInfo, folds, type PanelLayout, type PanelTab, type Placed } from "./panel.ts";
import { lines } from "./panel-layout.ts";

export interface DetailView {
  element: HTMLElement;
  show(): void;
  hide(): void;
}

export interface Details {
  element: HTMLElement;
  /** Shows the tab at `at`. */
  choose(at: number): void;
  chosen(): number;
}

/** The bar of a panel's tabs: each its icon, and its name while chosen or when it has no icon. */
export function panelTabButton(tab: PanelTab): HTMLButtonElement {
  return element(
    "button",
    {
      type: "button",
      className: `panel-tab${tab.icon === null ? " no-icon" : ""}`,
      role: "tab",
      title: tab.title,
      ariaLabel: tab.title,
    },
    ...(tab.icon === null ? [] : [icon(tab.icon, 13)]),
    element("span", { className: "panel-tab-label" }, tab.title),
  );
}

/**
 * The parts of an area, a tab's body or the foot, in lines: each drawn by
 * `part`, those beside one another on a line of their own.
 */
export function areaLines<T extends { beside: boolean }>(
  placed: readonly T[],
  part: (placed: T, at: number) => HTMLElement,
): HTMLElement[] {
  return lines(placed).map((line) => {
    const [only] = line;
    if (line.length === 1 && only !== undefined) return part(only.placed, only.at);
    const row = element(
      "div",
      { className: "details-line beside" },
      ...line.map((one) => part(one.placed, one.at)),
    );
    row.style.setProperty("--beside", String(line.length));
    return row;
  });
}

// The key that shows the tab at `at`, when a single one does and so fits on the tab.
function tabKey(at: number): string | undefined {
  const action = `details.tab_${at + 1}`;
  const keys = isAction(action) ? keysIn(action, "details") : undefined;
  return keys?.length === 1 ? keys : undefined;
}

interface Part {
  element: HTMLElement;
  /** Shows the component while its area is in sight and it is not folded. */
  sight(on: boolean): void;
}

/** A section of the panel around `view`, with a heading that folds it when `headed`. */
export function detailPart(
  placed: Placed,
  headed: boolean,
  view?: DetailView,
): { element: HTMLElement; body: HTMLElement; sight(on: boolean): void } {
  const info = componentInfo(placed.component);
  const body = element("div", { className: "details-part-body" });
  if (view) body.append(view.element);
  const section = element("section", {
    className: `details-part${info.fills ? " fills" : ""}${headed ? " headed" : ""}`,
  });
  section.dataset.component = placed.component;
  let folded = headed && placed.folded;
  let inSight = false;
  const draw = () => {
    section.classList.toggle("folded", folded);
    body.hidden = folded;
    if (inSight && !folded) view?.show();
    else view?.hide();
  };
  if (headed) {
    const count = element("span", { className: "details-part-count" });
    const tally = element("span", { className: "details-part-tally", hidden: true });
    const chevron = element(
      "span",
      { className: "details-part-chevron" },
      icon("chevron-down", 12),
    );
    const head = element(
      "button",
      { type: "button", className: "details-part-head" },
      chevron,
      element("span", { className: "details-part-title" }, info.title),
      count,
      tally,
    );
    head.addEventListener("click", () => {
      folded = !folded;
      head.setAttribute("aria-expanded", String(!folded));
      draw();
    });
    head.setAttribute("aria-expanded", String(!folded));
    // A list says how many it holds in its own title, which the heading
    // stands in for.
    const counted = () => {
      const held = body.querySelector<HTMLElement>("[data-count]")?.dataset;
      const told = held?.count;
      const said = body.querySelector(".details-list-title")?.textContent ?? "";
      count.textContent = told ?? /\((\d+)\)$/.exec(said)?.[1] ?? "";
      const lines = [
        ["added", "+", held?.added],
        ["removed", "−", held?.removed],
      ].filter(([, , many]) => many !== undefined && many !== "0");
      tally.hidden = lines.length === 0;
      tally.replaceChildren(
        ...lines.map(([how, sign, many]) => element("span", { className: how }, `${sign}${many}`)),
      );
    };
    counted();
    if (typeof MutationObserver !== "undefined")
      new MutationObserver(counted).observe(body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributeFilter: ["data-count", "data-added", "data-removed"],
      });
    section.append(head);
  }
  section.append(body);
  section.classList.toggle("folded", folded);
  body.hidden = folded;
  return {
    element: section,
    body,
    sight(on) {
      inSight = on;
      draw();
    },
  };
}

function area(
  className: string,
  placed: readonly Placed[],
  make: (placed: Placed) => DetailView,
): { element: HTMLElement; parts: Part[] } {
  const parts: Part[] = [];
  const several = placed.length > 1;
  const drawn = areaLines(placed, (one) => {
    const part = detailPart(one, folds(one.component) && (several || one.folded), make(one));
    parts.push(part);
    return part.element;
  });
  const body = element("div", { className }, ...drawn);
  if (placed.length === 0 && className === "details-scroll")
    body.append(element("p", { className: "details-empty" }, "This tab shows nothing."));
  return { element: body, parts };
}

/** Draws `layout`; `make` gives the view of what is placed in the tab of an id, or in the foot. */
export function details(
  layout: PanelLayout,
  make: (placed: Placed, slot: number | "foot") => DetailView,
  chosen = 0,
): Details {
  const made = new Map<number, ReturnType<typeof area>>();
  const buttons: HTMLButtonElement[] = [];
  const content = element("div", { className: "details-content" });
  const bar = element("div", { className: "panel-tabs", role: "tablist" });
  for (const [at, tab] of layout.tabs.entries()) {
    const button = panelTabButton(tab);
    button.addEventListener("click", () => choose(at));
    buttons.push(button);
    bar.append(button);
  }
  const nameKeys = () => {
    for (const [at, button] of buttons.entries()) {
      const keys = tabKey(at);
      if (keys === undefined) delete button.dataset.keys;
      else button.dataset.keys = keys;
    }
  };
  nameKeys();
  const foot =
    layout.foot.length === 0
      ? undefined
      : area("details-panel-foot", layout.foot, (one) => make(one, "foot"));
  let shownAt = 0;
  const choose = (at: number) => {
    shownAt = at;
    for (const [index, tab] of layout.tabs.entries()) {
      const on = index === at;
      buttons[index]?.classList.toggle("active", on);
      buttons[index]?.setAttribute("aria-selected", String(on));
      let shown = made.get(index);
      if (on && shown === undefined) {
        shown = area("details-scroll", tab.components, (one) => make(one, tab.id));
        made.set(index, shown);
        content.append(shown.element);
      }
      if (shown === undefined) continue;
      shown.element.hidden = !on;
      for (const part of shown.parts) part.sight(on);
    }
  };
  const panel = element("div", { className: "details-panel" });
  // The bindings may have been changed since the panel was drawn.
  panel.addEventListener("focusin", nameKeys);
  if (layout.tabs.length > 1) panel.append(bar);
  panel.append(content);
  if (foot) {
    panel.append(foot.element);
    for (const part of foot.parts) part.sight(true);
  }
  choose(Math.min(chosen, layout.tabs.length - 1));
  return { element: panel, choose, chosen: () => shownAt };
}
