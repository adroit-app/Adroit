import { element } from "./dom.ts";
import type { DraftScreen } from "./draft.ts";
import { dropSide as dropDirection } from "./drop-side.ts";
import {
  activePane,
  activeTab,
  closePane,
  closeTab,
  createLayout,
  cycleTab,
  type Direction,
  equalize,
  exchangeFocused,
  focusPane,
  type Layout,
  type LayoutNode,
  mergeTabs,
  movePane,
  movePaneToEdge,
  moveTab,
  neighbour,
  onlyPane,
  openResource,
  type PaneNode,
  panes,
  paneToTab,
  parseLayout,
  type Resource,
  replaceResource,
  resizeFocused,
  resizeSplit,
  resourceKey,
  rotatePanes,
  selectTab,
  serializeLayout,
  splitPane,
} from "./layout.ts";
import type { SessionScreen } from "./session-screen.ts";
import type { Crumb, Keep, Shell } from "./shell.ts";
import { resizeRatio, splitTracks } from "./split-geometry.ts";
import type { TerminalScreen } from "./terminal-screen.ts";

export interface ContentView {
  close(): void;
  focus?(): void;
  active?(on: boolean): void;
  session?: SessionScreen;
  terminal?: TerminalScreen;
  draft?: DraftScreen;
  displayed?(through: number): Promise<void>;
  waiting?: boolean;
}

interface Mounted {
  pane: PaneNode;
  element: HTMLElement;
  center: HTMLElement;
  details: HTMLElement;
  frame: Shell;
  crumbs: Crumb[];
  describes: boolean;
  view?: ContentView;
}

export interface ContentParts {
  keep?: Keep;
  key: string;
  label(resource: Resource): string;
  mount(
    resource: Resource,
    frame: Shell,
    current: () => boolean,
    focused: () => boolean,
  ): Promise<ContentView | undefined>;
  selected(resource: Resource | undefined, view: ContentView | undefined): void;
  changed?(layout: Layout): void;
}

/** A window's content owns view attachments, never the programs they show. */
export function content(frame: Shell, parts: ContentParts) {
  let layout = createLayout();
  try {
    layout = parseLayout(parts.keep?.getItem(parts.key) ?? null);
  } catch {
    /* Storage may be unavailable. */
  }
  let shown = true;
  const mounts = new Map<string, Mounted>();
  const previousPanes = new Map<string, string>();
  const nodes = new Map<string, HTMLElement>();
  const tabButtons = new Map<string, HTMLButtonElement>();
  // The open tab last brought into view; scrolling the row by hand stays put until another opens.
  let scrolledTo: string | null = null;
  const tabs = element("div", {
    className: "content-tabs",
    role: "tablist",
    ariaLabel: "Open tabs",
  });
  const controls = element("div", { className: "content-controls" });
  const tree = element("div", { className: "content-tree" });
  const parking = element("div", { className: "content-parking", hidden: true });
  const root = element(
    "div",
    { className: "content-layout" },
    element("div", { className: "content-header" }, tabs, controls),
    tree,
  );
  root.append(parking);
  const empty = element(
    "div",
    { className: "center-content note-page" },
    "Open a session or terminal from the tree.",
  );

  const selected = () => {
    const pane = activePane(layout);
    const mounted = pane && mounts.get(pane.id);
    const visible = activeTab(layout);
    const visibleIds = new Set(visible ? panes(visible.root).map((pane) => pane.id) : []);
    const owners = new Map<string, Mounted>();
    for (const one of mounts.values()) {
      if (visibleIds.has(one.pane.id))
        owners.set(
          resourceKey(one.pane.resource),
          owners.get(resourceKey(one.pane.resource)) ?? one,
        );
    }
    if (mounted) owners.set(resourceKey(mounted.pane.resource), mounted);
    for (const one of mounts.values()) {
      const focused = shown && one === mounted;
      one.element.classList.toggle("focused", focused);
      one.view?.active?.(
        shown && visibleIds.has(one.pane.id) && owners.get(resourceKey(one.pane.resource)) === one,
      );
    }
    if (mounted && shown) {
      if (mounted.details.parentElement !== frame.details)
        frame.details.replaceChildren(mounted.details);
      frame.crumbs(mounted.crumbs);
      frame.describes(mounted.describes);
    } else if (shown) {
      frame.describes(false);
    }
    if (shown) parts.selected(pane?.resource, mounted?.view);
  };
  const save = () => {
    try {
      parts.keep?.setItem(parts.key, serializeLayout(layout));
    } catch {
      /* Keep the live layout usable. */
    }
    parts.changed?.(layout);
  };
  const update = (next: Layout, focus = false) => {
    const oldPane = activePane(layout);
    const oldTab = activeTab(layout);
    const newPane = activePane(next);
    if (oldPane && oldTab?.id === next.active && oldPane.id !== newPane?.id)
      previousPanes.set(oldTab.id, oldPane.id);
    layout = next;
    save();
    render();
    if (focus) {
      const pane = activePane(layout);
      const mounted = pane && mounts.get(pane.id);
      if (mounted?.view?.focus) mounted.view.focus();
      else mounted?.center.focus();
    }
  };
  const focus = (id: string) => {
    const next = focusPane(layout, id);
    if (next !== layout) update(next);
  };

  function mounted(pane: PaneNode): Mounted {
    const center = element("div", { className: "content-pane-body" });
    center.tabIndex = -1;
    const details = element("div", { className: "content-pane-details" });
    const name = element("span", { className: "content-pane-name" }, parts.label(pane.resource));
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
    const el = element(
      "section",
      { className: "content-pane" },
      element("header", { className: "content-pane-strip" }, name, close),
      center,
    );
    el.dataset.paneId = pane.id;
    name.draggable = true;
    name.title = "Drag pane beside another view or onto a tab";
    name.addEventListener("dragstart", (event) =>
      event.dataTransfer?.setData("application/x-adroit-pane", pane.id),
    );
    name.addEventListener("dragend", clearDrop);
    el.addEventListener("dragover", (event) => {
      if (!event.dataTransfer?.types.includes("application/x-adroit-pane")) return;
      event.preventDefault();
      event.stopPropagation();
      el.dataset.dropSide = dropSide(el, event);
    });
    el.addEventListener("dragleave", (event) => {
      if (!(event.relatedTarget instanceof Node) || !el.contains(event.relatedTarget))
        delete el.dataset.dropSide;
    });
    el.addEventListener("drop", (event) => {
      if (!event.dataTransfer?.types.includes("application/x-adroit-pane")) return;
      event.preventDefault();
      event.stopPropagation();
      const side = dropSide(el, event);
      clearDrop();
      update(
        movePane(
          layout,
          event.dataTransfer.getData("application/x-adroit-pane"),
          pane.id,
          side,
          crypto.randomUUID(),
        ),
        true,
      );
    });
    const one: Mounted = {
      pane,
      element: el,
      center,
      details,
      crumbs: [],
      describes: false,
      frame: {
        ...frame,
        center,
        details,
        crumbs(value) {
          one.crumbs = value;
          if (activePane(layout)?.id === pane.id && shown) frame.crumbs(value);
        },
        describes(on) {
          one.describes = on;
          if (activePane(layout)?.id === pane.id && shown) frame.describes(on);
        },
        contentVisible() {
          return shown && frame.contentVisible() && el.getClientRects().length > 0;
        },
      },
    };
    el.addEventListener("pointerdown", () => focus(pane.id), { capture: true });
    el.addEventListener("focusin", () => focus(pane.id));
    close.addEventListener("click", () => update(closePane(layout, pane.id), true));
    mounts.set(pane.id, one);
    // Mount after the pane has joined the document, so renderers can measure it.
    queueMicrotask(() => {
      if (mounts.get(pane.id) !== one) return;
      void parts
        .mount(
          pane.resource,
          one.frame,
          () => mounts.get(pane.id) === one,
          () => shown && activePane(layout)?.id === pane.id,
        )
        .then((view) => {
          if (mounts.get(pane.id) !== one) {
            view?.close();
            return;
          }
          one.view = view ?? undefined;
          selected();
        })
        .catch((error: unknown) => {
          if (mounts.get(pane.id) === one)
            center.replaceChildren(element("p", { className: "problem" }, String(error)));
        });
    });
    return one;
  }

  function clearDrop(): void {
    for (const pane of root.querySelectorAll<HTMLElement>("[data-drop-side]"))
      delete pane.dataset.dropSide;
  }
  function dropSide(pane: HTMLElement, event: DragEvent): Direction {
    return dropDirection(pane.getBoundingClientRect(), event.clientX, event.clientY);
  }
  function place(parent: HTMLElement, child: HTMLElement, before: Element | null = null): void {
    if (child.parentElement === parent && (before === child || child.nextElementSibling === before))
      return;
    if (child.isConnected && parent.isConnected && "moveBefore" in parent)
      parent.moveBefore(child, before);
    else parent.insertBefore(child, before);
  }

  function drawNode(
    node: LayoutNode,
    parent: HTMLElement,
    used: Set<string>,
    before: Element | null = null,
  ): HTMLElement {
    used.add(node.id);
    if (node.kind === "pane") {
      const one = mounts.get(node.id) ?? mounted(node);
      const label = one.element.querySelector(".content-pane-name");
      if (label) label.textContent = parts.label(node.resource);
      place(parent, one.element, before);
      return one.element;
    }
    let el = nodes.get(node.id);
    if (!el) {
      el = element("div", { className: "content-split" });
      const bar = element("div", {
        className: "content-separator",
        role: "separator",
        tabIndex: 0,
      });
      bar.addEventListener("pointerdown", (down) => {
        down.preventDefault();
        bar.setPointerCapture(down.pointerId);
        const rect = bar.parentElement?.getBoundingClientRect();
        if (!rect) return;
        const axis = bar.ariaOrientation === "vertical" ? "columns" : "rows";
        const grip = bar.getBoundingClientRect();
        const offset = axis === "columns" ? down.clientX - grip.left : down.clientY - grip.top;
        const drag = new AbortController();
        bar.addEventListener(
          "pointermove",
          (event) => {
            const split = findSplit(activeTab(layout)?.root, node.id);
            if (!split) return;
            const position =
              axis === "columns" ? event.clientX - rect.left : event.clientY - rect.top;
            const ratio = resizeRatio(
              split,
              position - offset,
              axis === "columns" ? rect.width : rect.height,
            );
            update(resizeSplit(layout, node.id, Math.max(0.05, Math.min(0.95, ratio))));
          },
          { signal: drag.signal },
        );
        for (const type of ["pointerup", "pointercancel", "lostpointercapture"])
          bar.addEventListener(type, () => drag.abort(), { once: true, signal: drag.signal });
      });
      bar.addEventListener("keydown", (event) => {
        const split = findSplit(activeTab(layout)?.root, node.id);
        if (!split) return;
        const backward = split.axis === "columns" ? "ArrowLeft" : "ArrowUp";
        const forward = split.axis === "columns" ? "ArrowRight" : "ArrowDown";
        if (event.key !== backward && event.key !== forward) return;
        event.preventDefault();
        update(
          resizeSplit(
            layout,
            node.id,
            Math.max(0.05, Math.min(0.95, split.ratio + (event.key === backward ? -0.05 : 0.05))),
          ),
        );
      });
      el.append(bar);
      nodes.set(node.id, el);
    }
    el.dataset.splitId = node.id;
    el.dataset.axis = node.axis;
    const tracks = splitTracks(node);
    el.style.gridTemplateColumns = node.axis === "columns" ? tracks : "minmax(0, 1fr)";
    el.style.gridTemplateRows = node.axis === "rows" ? tracks : "minmax(0, 1fr)";
    const bar = el.querySelector<HTMLElement>(":scope > .content-separator");
    if (bar) {
      bar.ariaOrientation = node.axis === "columns" ? "vertical" : "horizontal";
      bar.setAttribute("aria-label", "Resize panes");
      bar.setAttribute("aria-valuenow", String(Math.round(node.ratio * 100)));
      bar.setAttribute("aria-valuemin", "5");
      bar.setAttribute("aria-valuemax", "95");
    }
    place(parent, el, before);
    drawNode(node.first, el, used, bar);
    drawNode(node.second, el, used);
    return el;
  }

  function render(): void {
    if (!shown) return;
    root.hidden = false;
    if (root.parentElement !== frame.center) {
      frame.center.replaceChildren();
      place(frame.center, root);
    }
    const active = activeTab(layout);
    for (const id of previousPanes.keys())
      if (!layout.tabs.some((tab) => tab.id === id)) previousPanes.delete(id);
    const all = layout.tabs.flatMap((tab) => panes(tab.root));
    const wanted = new Set(all.map((pane) => pane.id));
    const visible = new Set(active ? panes(active.root).map((pane) => pane.id) : []);
    for (const [id, one] of mounts)
      if (
        !wanted.has(id) ||
        all.some(
          (pane) => pane.id === id && resourceKey(pane.resource) !== resourceKey(one.pane.resource),
        )
      ) {
        mounts.delete(id);
        one.view?.close();
        one.element.remove();
      }
    for (const one of mounts.values()) {
      const on = visible.has(one.pane.id);
      one.element.classList.toggle("content-pane", on);
      one.element.classList.toggle("content-kept-pane", !on);
      if (!on) place(parking, one.element);
    }
    for (const [id, button] of tabButtons)
      if (!layout.tabs.some((tab) => tab.id === id)) {
        button.remove();
        tabButtons.delete(id);
      }
    layout.tabs.forEach((tab, index) => {
      let button = tabButtons.get(tab.id);
      if (!button) {
        button = element("button", { type: "button", role: "tab", className: "content-tab" });
        button.dataset.tabId = tab.id;
        button.addEventListener("click", () => update(selectTab(layout, tab.id), true));
        button.addEventListener("keydown", (event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            update(cycleTab(layout, event.key === "ArrowLeft" ? -1 : 1));
            tabs.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
          }
        });
        button.draggable = true;
        button.addEventListener("dragstart", (event) =>
          event.dataTransfer?.setData("application/x-adroit-tab", tab.id),
        );
        button.addEventListener("dragover", (event) => {
          if (
            event.dataTransfer?.types.some((type) =>
              ["application/x-adroit-tab", "application/x-adroit-pane"].includes(type),
            )
          )
            event.preventDefault();
        });
        button.addEventListener("drop", (event) => {
          const transfer = event.dataTransfer;
          if (
            !transfer?.types.some((type) =>
              ["application/x-adroit-tab", "application/x-adroit-pane"].includes(type),
            )
          )
            return;
          event.preventDefault();
          if (transfer.types.includes("application/x-adroit-pane")) {
            const target = layout.tabs.find((one) => one.id === tab.id);
            if (target)
              update(
                movePane(
                  layout,
                  transfer.getData("application/x-adroit-pane"),
                  target.focused,
                  "right",
                  crypto.randomUUID(),
                ),
                true,
              );
            return;
          }
          update(
            moveTab(
              layout,
              event.dataTransfer?.getData("application/x-adroit-tab") ?? "",
              layout.tabs.findIndex((one) => one.id === tab.id),
            ),
          );
        });
        tabButtons.set(tab.id, button);
      }
      const pane = panes(tab.root).find((pane) => pane.id === tab.focused);
      const count = panes(tab.root).length;
      const title = `${index + 1}  ${pane ? parts.label(pane.resource) : "Empty"}${count > 1 ? ` (${count})` : ""}`;
      if (button.textContent !== title) button.textContent = title;
      button.ariaSelected = String(tab.id === layout.active);
      button.tabIndex = tab.id === layout.active ? 0 : -1;
      const before = tabs.children[index] ?? null;
      if (before !== button) place(tabs, button, before);
    });
    // The row scrolls without a scrollbar, so a tab brings itself into view as it opens.
    if (layout.active !== scrolledTo) {
      scrolledTo = layout.active;
      tabs
        .querySelector<HTMLElement>('[aria-selected="true"]')
        ?.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    const used = new Set<string>();
    if (active) drawNode(active.root, tree, used);
    for (const [id, el] of nodes)
      if (!used.has(id)) {
        el.remove();
        nodes.delete(id);
      }
    if (!active) tree.replaceChildren(empty);
    else empty.remove();
    for (const control of controls.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(
      "button, select",
    ))
      control.disabled = !active;
    selected();
  }

  const split = (axis: "rows" | "columns") => {
    const pane = activePane(layout);
    if (pane)
      update(
        splitPane(layout, pane.id, axis, { split: crypto.randomUUID(), pane: crypto.randomUUID() }),
        true,
      );
  };
  const action = (label: string, text: string, run: () => void) => {
    const button = element(
      "button",
      { type: "button", className: "content-action", ariaLabel: label, title: label },
      text,
    );
    button.addEventListener("click", run);
    controls.append(button);
  };
  action("Split right", "⊞", () => split("columns"));
  action("Split below", "⊟", () => split("rows"));
  action("Move pane to tab", "↗", () => {
    const pane = activePane(layout);
    if (pane) update(paneToTab(layout, pane.id, crypto.randomUUID()), true);
  });
  action("Merge previous tab", "⇥", () => {
    const active = activeTab(layout);
    const target = layout.previous ?? layout.tabs.find((tab) => tab !== active)?.id;
    if (active && target) update(mergeTabs(layout, active.id, target, crypto.randomUUID()), true);
  });
  action("Close tab", "×", () => {
    if (layout.active) update(closeTab(layout, layout.active), true);
  });

  const arrange = element("select", { className: "content-arrange", ariaLabel: "Arrange panes" });
  for (const [value, title] of [
    ["", "Arrange panes"],
    ["exchange", "Exchange panes"],
    ["rotate", "Rotate panes"],
    ["only", "Keep only this pane"],
    ["equalize", "Equal sizes"],
    ["edge-left", "Move to left edge"],
    ["edge-right", "Move to right edge"],
    ["edge-up", "Move to top edge"],
    ["edge-down", "Move to bottom edge"],
  ] as const)
    arrange.append(element("option", { value }, title));
  arrange.addEventListener("change", () => {
    const action = arrange.value;
    arrange.value = "";
    rearrange(action);
  });
  controls.append(arrange);
  function rearrange(action: string): void {
    const pane = activePane(layout);
    if (!pane) return;
    if (action === "exchange") update(exchangeFocused(layout), true);
    else if (action === "rotate") update(rotatePanes(layout), true);
    else if (action === "only") update(onlyPane(layout, pane.id), true);
    else if (action === "equalize") update(equalize(layout));
    else if (["edge-left", "edge-right", "edge-up", "edge-down"].includes(action))
      update(
        movePaneToEdge(layout, pane.id, action.slice(5) as Direction, crypto.randomUUID()),
        true,
      );
  }

  return {
    get layout() {
      return layout;
    },
    open(resource: Resource, force = false) {
      shown = true;
      update(
        openResource(
          layout,
          resource,
          { tab: crypto.randomUUID(), pane: crypto.randomUUID() },
          force,
        ),
        true,
      );
    },
    show() {
      shown = true;
      render();
    },
    hide() {
      shown = false;
      root.hidden = true;
      place(document.body, root);
      for (const one of mounts.values()) one.view?.active?.(false);
    },
    disconnect() {
      shown = false;
      for (const one of mounts.values()) {
        one.view?.close();
        one.element.remove();
      }
      mounts.clear();
      nodes.clear();
      tree.replaceChildren();
    },
    replace(next: Layout) {
      update(next);
    },
    retarget(center: HTMLElement, resource: Resource) {
      const one = [...mounts.values()].find((one) => one.center === center);
      if (!one) return;
      const next = replaceResource(layout, one.pane.id, resource);
      const pane = next.tabs
        .flatMap((tab) => panes(tab.root))
        .find((pane) => pane.id === one.pane.id);
      if (!pane) return;
      // Rebinding keeps the live chat element and its unsent input in place.
      one.pane = pane;
      update(next);
    },
    refresh() {
      render();
    },
    /** Mounts again whatever shows `machine`, as its link came or went. */
    remount(machine: string) {
      for (const [id, one] of mounts) {
        if (one.pane.resource.machine !== machine) continue;
        mounts.delete(id);
        one.view?.close();
        one.element.remove();
      }
      render();
    },
    retry(id: string) {
      const one = mounts.get(id);
      if (!one) return;
      mounts.delete(id);
      one.view?.close();
      one.element.remove();
      render();
    },
    each(visit: (resource: Resource, view: ContentView, paneId: string) => void) {
      for (const one of mounts.values())
        if (one.view) visit(one.pane.resource, one.view, one.pane.id);
    },
    split,
    cycle(step: number) {
      update(cycleTab(layout, step), true);
    },
    select(index: number) {
      const tab = layout.tabs[index];
      if (tab) update(selectTab(layout, tab.id), true);
    },
    closePane() {
      const pane = activePane(layout);
      if (pane) update(closePane(layout, pane.id), true);
    },
    equalize() {
      update(equalize(layout));
    },
    /** Closes the tab shown; what it shows keeps running. */
    closeTab() {
      if (layout.active !== null) update(closeTab(layout, layout.active), true);
    },
    /** Shows the tab shown before the one shown now. */
    lastTab() {
      if (layout.previous !== null) update(selectTab(layout, layout.previous), true);
    },
    /** Moves the tab shown `step` places along the tabs. */
    moveTab(step: number) {
      const at = layout.tabs.findIndex((tab) => tab.id === layout.active);
      if (at >= 0 && layout.active !== null) update(moveTab(layout, layout.active, at + step));
    },
    /** Grows the focused window by `step` along `axis`; a negative step shrinks it. */
    resize(axis: "rows" | "columns", step: number) {
      update(resizeFocused(layout, axis, step));
    },
    rearrange,
    navigate(action: string) {
      if (!shown) return false;
      const current = activePane(layout);
      if (action === "window.top" || action === "window.bottom") return false;
      const tab = activeTab(layout);
      const all = tab
        ? panes(tab.root)
            .map((pane) => mounts.get(pane.id))
            .filter((one): one is Mounted => one !== undefined)
        : [];
      const index = all.findIndex((one) => one.pane.id === current?.id);
      if (index < 0) return false;
      const direction = action.slice("window.".length);
      if (["left", "right", "up", "down"].includes(direction) && current && tab) {
        const next = neighbour(
          layout,
          current.id,
          direction as Direction,
          previousPanes.get(tab.id),
        );
        if (!next) return false;
        update(focusPane(layout, next), true);
        return true;
      }
      const step = action === "window.prev" ? -1 : 1;
      const next = all[index + step];
      if (!next) return false;
      update(focusPane(layout, next.pane.id), true);
      return true;
    },
    focus() {
      const pane = activePane(layout);
      const one = pane && mounts.get(pane.id);
      one?.view?.focus?.();
    },
    close() {
      this.disconnect();
      root.remove();
    },
  };
}

function findSplit(
  node: LayoutNode | undefined,
  id: string,
): Extract<LayoutNode, { kind: "split" }> | undefined {
  if (!node || node.kind === "pane") return;
  return node.id === id ? node : (findSplit(node.first, id) ?? findSplit(node.second, id));
}
