import type { AttachedImage } from "@adroit-app/chat-core";
import { CarriedImages } from "./carried-images.ts";
import { type Choice, showContextMenu } from "./context-menu.ts";
import { element, type OpenWhere } from "./dom.ts";
import type { DraftScreen } from "./draft.ts";
import { dropSide as dropDirection } from "./drop-side.ts";
import { type IconName, icon } from "./icons.ts";
import { keepScroll } from "./kept-scroll.ts";
import { type Action, keysIn } from "./keys.ts";
import {
  activePane,
  activeTab,
  closeTab,
  createLayout,
  cycleTab,
  type Direction,
  describedBy,
  edgePane,
  equalize,
  everyPane,
  exchangeFocused,
  focusPane,
  type Layout,
  type LayoutNode,
  leavePane,
  mergeTabs,
  movePane,
  movePaneToEdge,
  moveTab,
  neighbour,
  onlyPane,
  openInPlace,
  openResource,
  type PaneNode,
  panes,
  paneToTab,
  parseLayout,
  pruneLayout,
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
import { pointerDrag } from "./pointer-drag.ts";
import type { SessionScreen } from "./session-screen.ts";
import type { Session } from "./sessions.ts";
import type { Crumb, Keep, Shell } from "./shell.ts";
import { bindSideSwipe } from "./side-swipe.ts";
import { NARROW_QUERY } from "./sides.ts";
import { resizeRatio, splitTracks } from "./split-geometry.ts";
import { tabArrows, tabPage, wheelAcross } from "./tab-scroll.ts";
import type { TerminalScreen } from "./terminal-screen.ts";
import { type WinbarStrip, winbarStrip } from "./winbar.ts";
import type { MenuEntry } from "./window-menu.ts";

export interface ContentView {
  close(): void;
  focus?(): void;
  /** Whether it is in sight; and whether its details are, which may stand beside another view. */
  active?(on: boolean, described?: boolean): void;
  session?: SessionScreen;
  terminal?: TerminalScreen;
  draft?: DraftScreen;
  /** Whether it holds what the user wrote and closing it would lose. */
  unsent?(): boolean;
  displayed?(through: number): Promise<void>;
  /** Whether what it shows of `session` reads another folder than the one it works in now. */
  outdated?(session: Session): boolean;
  /** The images of a prompt not sent yet, which a view opened anew in its pane takes over. */
  images?: { attached(): readonly AttachedImage[]; attach(files: File[]): Promise<void> };
  /** Told the resource of its pane when another session opened the same one. */
  opened?(resource: Resource): void;
  /** Told its machine is linked again, by a view that stays where others are mounted anew. */
  relinked?(): void;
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
  abort: AbortController;
  strip: WinbarStrip;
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
    signal: AbortSignal,
  ): Promise<ContentView | undefined>;
  selected(resource: Resource | undefined, view: ContentView | undefined): void;
  changed?(layout: Layout): void;
  /** Whether it asks before `gone` stop being shown anywhere, running `close` if the user agrees. */
  closing?(gone: readonly Resource[], close: () => void): boolean;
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
  const narrow = matchMedia(NARROW_QUERY);
  const inputEvents = new AbortController();
  let touchNavigation = false;
  document.addEventListener(
    "pointerdown",
    (event) => {
      touchNavigation = event.pointerType === "touch";
    },
    { capture: true, signal: inputEvents.signal },
  );
  document.addEventListener(
    "keydown",
    () => {
      touchNavigation = false;
    },
    { capture: true, signal: inputEvents.signal },
  );
  const mounts = new Map<string, Mounted>();
  const carried = new CarriedImages();
  const previousPanes = new Map<string, string>();
  const nodes = new Map<string, HTMLElement>();
  /** Where each tab shown so far is drawn: its panes stay there while another is shown. */
  const panels = new Map<string, HTMLElement>();
  const tabButtons = new Map<string, HTMLButtonElement>();
  // The open tab last brought into view; scrolling the row by hand stays put until another opens.
  let scrolledTo: string | null = null;
  const tabs = element("div", {
    className: "content-tabs",
    role: "tablist",
    ariaLabel: "Open tabs",
  });
  const arrow = (direction: -1 | 1) => {
    const label = direction < 0 ? "Scroll tabs back" : "Scroll tabs forward";
    const button = element(
      "button",
      {
        type: "button",
        className: `content-tabs-arrow ${direction < 0 ? "back" : "forward"}`,
        ariaLabel: label,
        title: label,
        tabIndex: -1,
        hidden: true,
      },
      icon(direction < 0 ? "chevron-left" : "chevron-right", 14),
    );
    button.addEventListener("click", () =>
      tabs.scrollBy({ left: direction * tabPage(tabs.clientWidth), behavior: "smooth" }),
    );
    return button;
  };
  const back = arrow(-1);
  const forward = arrow(1);
  const arrows = () => {
    const shown = tabArrows(tabs);
    back.hidden = !shown.back;
    forward.hidden = !shown.forward;
  };
  const reveal = () =>
    tabs
      .querySelector<HTMLElement>('[aria-selected="true"]')
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  // Measured in the frame that lays the tabs out anyway, not once more before it.
  let settling: { reveals: boolean } | undefined;
  const settleTabs = (reveals: boolean) => {
    if (settling) {
      settling.reveals ||= reveals;
      return;
    }
    settling = { reveals };
    requestAnimationFrame(() => {
      if (settling?.reveals) reveal();
      settling = undefined;
      arrows();
    });
  };
  tabs.addEventListener("scroll", arrows, { passive: true });
  tabs.addEventListener(
    "wheel",
    (event) => {
      const across = wheelAcross(event);
      if (across === undefined || tabs.scrollWidth <= tabs.clientWidth) return;
      event.preventDefault();
      tabs.scrollLeft += across;
    },
    { passive: false },
  );
  // A row laid out after its tabs were drawn, or narrowed since, would leave the selected one out of sight.
  new ResizeObserver(() => {
    reveal();
    arrows();
  }).observe(tabs);
  const controls = element("div", { className: "content-controls" });
  const panePicker = element("select", {
    className: "content-pane-picker",
    ariaLabel: "Visible pane",
    hidden: true,
  });
  let pickerOptions = "";
  panePicker.addEventListener("change", () => focus(panePicker.value));
  const tree = element("div", { className: "content-tree" });
  const parking = element("div", { className: "content-parking", hidden: true });
  /** Where each view taken out to the parking was scrolled to, to scroll it back once shown. */
  const scrolled = new Map<HTMLElement, ReturnType<typeof keepScroll>>();
  const root = element(
    "div",
    { className: "content-layout" },
    element(
      "div",
      { className: "content-header" },
      element("div", { className: "content-tab-strip" }, tabs, back, forward),
      controls,
    ),
    panePicker,
    tree,
  );
  root.append(parking);
  bindSideSwipe(
    tree,
    narrow,
    (step) => {
      const next = layout.tabs[layout.tabs.findIndex((tab) => tab.id === layout.active) + step];
      if (next) update(selectTab(layout, next.id), true);
    },
    inputEvents.signal,
  );
  const empty = element(
    "div",
    { className: "center-content note-page" },
    "Open a session or terminal from the tree.",
  );

  const selected = () => {
    const pane = activePane(layout);
    const mounted = pane && mounts.get(pane.id);
    const visible = activeTab(layout);
    const visibleIds = new Set(
      narrow.matches
        ? pane
          ? [pane.id]
          : []
        : visible
          ? panes(visible.root).map((pane) => pane.id)
          : [],
    );
    const owners = new Map<string, Mounted>();
    for (const one of mounts.values()) {
      if (visibleIds.has(one.pane.id))
        owners.set(
          resourceKey(one.pane.resource),
          owners.get(resourceKey(one.pane.resource)) ?? one,
        );
    }
    if (mounted) owners.set(resourceKey(mounted.pane.resource), mounted);
    const by = pane && describedBy(pane.resource);
    const describing =
      (pane?.behind && mounts.get(pane.behind.id)) ??
      (by &&
        (owners.get(resourceKey(by)) ??
          [...mounts.values()].find(
            (one) => resourceKey(one.pane.resource) === resourceKey(by),
          ))) ??
      mounted;
    for (const one of mounts.values()) {
      const focused = shown && one === mounted;
      one.element.classList.toggle("focused", focused);
      const active =
        shown && visibleIds.has(one.pane.id) && owners.get(resourceKey(one.pane.resource)) === one;
      one.view?.active?.(active, active || (shown && one === describing));
    }
    if (mounted && describing && shown) {
      if (describing.details.parentElement !== frame.details)
        frame.details.replaceChildren(describing.details);
      frame.crumbs(mounted.crumbs);
      frame.describes(describing.describes);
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
      if (touchNavigation && narrow.matches) mounted?.center.focus({ preventScroll: true });
      else if (mounted?.view?.focus) mounted.view.focus();
      else mounted?.center.focus();
      // A view with nothing to write in, as a stopped session's, takes no
      // focus; left where it was, the keys would go on from the pane before.
      if (mounted && !mounted.element.contains(document.activeElement))
        mounted.center.focus({ preventScroll: true });
    }
    blurHidden(tree);
  };
  /** Closes every pane showing what `keep` turns down; only a focus one held moves on. */
  const prune = (keep: (resource: Resource) => boolean) => {
    const active = activePane(layout);
    const focus = document.activeElement;
    const held =
      focus === null || focus === document.body
        ? active !== undefined && !keep(active.resource)
        : [...mounts.values()].some(
            (one) => !keep(one.pane.resource) && one.element.contains(focus),
          );
    const pruned = pruneLayout(layout, keep);
    if (pruned !== layout) update(pruned, held);
  };
  /** Closes what `change` takes out of the layout, unless `parts.closing` asks first. */
  const closes = (change: (layout: Layout) => Layout, focus = true) => {
    const shownIn = (one: Layout) =>
      new Map(
        one.tabs
          .flatMap((tab) => panes(tab.root))
          .map(({ resource }) => [resourceKey(resource), resource]),
      );
    const next = change(layout);
    const left = shownIn(next);
    const gone = [...shownIn(layout)].flatMap(([key, resource]) =>
      left.has(key) ? [] : [resource],
    );
    // The layout may have changed by the time the user agrees.
    if (!parts.closing?.(gone, () => update(change(layout), focus))) update(next, focus);
    // The address may already be that of what was to be shown.
    else render();
  };
  const focus = (id: string) => {
    const next = focusPane(layout, id);
    if (next !== layout) update(next);
  };

  function mounted(pane: PaneNode): Mounted {
    const center = element("div", { className: "content-pane-body" });
    center.tabIndex = -1;
    const details = element("div", { className: "content-pane-details" });
    const strip = winbarStrip({
      label: parts.label(pane.resource),
      window: (): MenuEntry[] =>
        narrow.matches
          ? []
          : [
              {
                label: "Split right",
                keys: keysIn("pane.split_right", "content"),
                run: () => split("columns"),
              },
              {
                label: "Split below",
                keys: keysIn("pane.split_down", "content"),
                run: () => split("rows"),
              },
              {
                label: "Keep only this window",
                keys: keysIn("pane.close_others", "content"),
                run: () => rearrange("close_others"),
              },
            ],
      close: () => closes((layout) => leavePane(layout, pane.id)),
      settled: () => center.focus(),
    });
    const name = strip.name;
    const el = element("section", { className: "content-pane" }, strip.element, center);
    el.dataset.paneId = pane.id;
    pointerDrag(name, () => {
      if (narrow.matches) return;
      const under = (x: number, y: number) => {
        const at = document.elementFromPoint(x, y);
        const tab = at?.closest<HTMLElement>(".content-tab");
        if (tab && tabs.contains(tab)) return { tab };
        const pane = at?.closest<HTMLElement>(".content-pane");
        if (pane?.dataset.paneId && root.contains(pane))
          return { pane, side: dropDirection(pane.getBoundingClientRect(), x, y) };
        return {};
      };
      return {
        over(x, y) {
          clearDrop();
          if (narrow.matches) return;
          const { tab, pane: target, side } = under(x, y);
          tab?.classList.add("drop-target");
          if (target && side) target.dataset.dropSide = side;
        },
        drop(x, y) {
          if (narrow.matches) return;
          const { tab, pane: target, side } = under(x, y);
          const into = layout.tabs.find((one) => one.id === tab?.dataset.tabId);
          if (into)
            update(movePane(layout, pane.id, into.focused, "right", crypto.randomUUID()), true);
          else if (target?.dataset.paneId && side)
            update(
              movePane(layout, pane.id, target.dataset.paneId, side, crypto.randomUUID()),
              true,
            );
        },
        end: clearDrop,
      };
    });
    const one: Mounted = {
      abort: new AbortController(),
      pane,
      element: el,
      center,
      details,
      strip,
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
          if (shown && details.parentElement === frame.details) frame.describes(on);
        },
        contentVisible() {
          return (
            shown &&
            el.closest(".content-panel.shown") !== null &&
            frame.contentVisible() &&
            el.getClientRects().length > 0
          );
        },
        winbar: (bar) => strip.set(bar),
      },
    };
    el.addEventListener("pointerdown", () => focus(pane.id), { capture: true });
    el.addEventListener("focusin", () => focus(pane.id));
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
          one.abort.signal,
        )
        .then((view) => {
          if (mounts.get(pane.id) !== one) {
            view?.close();
            return;
          }
          one.view = view ?? undefined;
          if (view?.images)
            carried
              .handOver(carriedKey(pane), view.images.attach)
              .catch((error) => console.debug("A view ended before it took images over", error));
          selected();
        })
        .catch((error: unknown) => {
          if (mounts.get(pane.id) === one)
            center.replaceChildren(element("p", { className: "problem" }, String(error)));
        });
    });
    return one;
  }

  function closeToReopen(id: string, one: Mounted): void {
    // One still opening leaves what it is to take over to the next.
    if (one.view?.images) carried.hold(carriedKey(one.pane), one.view.images.attached());
    mounts.delete(id);
    one.abort.abort();
    one.view?.close();
    one.element.remove();
  }

  function clearDrop(): void {
    for (const pane of root.querySelectorAll<HTMLElement>("[data-drop-side]"))
      delete pane.dataset.dropSide;
    for (const tab of tabs.querySelectorAll(".drop-target")) tab.classList.remove("drop-target");
  }
  function place(parent: HTMLElement, child: HTMLElement, before: Element | null = null): void {
    if (child.parentElement === parent && (before === child || child.nextElementSibling === before))
      return;
    if (child.isConnected && parent.isConnected && "moveBefore" in parent)
      parent.moveBefore(child, before);
    else parent.insertBefore(child, before);
  }

  /** Places a pane or a split, remembering where the views in it are scrolled to if it is moved. */
  function moveInto(parent: HTMLElement, child: HTMLElement, before: Element | null): void {
    const placed = child.parentElement === parent && child.nextElementSibling === before;
    if (!placed && child.isConnected && !("moveBefore" in parent))
      // One parked, or moved already in this drawing, has it kept.
      for (const { element } of mounts.values())
        if (child.contains(element) && !scrolled.has(element))
          scrolled.set(element, keepScroll(element));
    place(parent, child, before);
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
      one.strip.labelled(parts.label(node.resource));
      one.strip.name.title = narrow.matches ? "" : "Drag pane beside another view or onto a tab";
      moveInto(parent, one.element, before);
      // Drawn for its details, also when the layout is read back with it.
      if (node.behind && !mounts.has(node.behind.id)) {
        const { element } = mounted(node.behind);
        element.className = "content-kept-pane";
        place(parking, element);
      }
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
        if (narrow.matches) return;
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
            if (narrow.matches) return;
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
        if (narrow.matches) return;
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
    moveInto(parent, el, before);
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
    const all = everyPane(layout);
    const wanted = new Set(all.map((pane) => pane.id));
    const choices = active ? panes(active.root) : [];
    const focused = choices.find((pane) => pane.id === active?.focused) ?? choices[0];
    const displayed = (tab: Layout["tabs"][number]): LayoutNode => {
      if (!narrow.matches) return tab.root;
      const all = panes(tab.root);
      return all.find((pane) => pane.id === tab.focused) ?? all[0] ?? tab.root;
    };
    panePicker.hidden = !narrow.matches || choices.length < 2;
    const options = choices.map((pane, index) => [
      pane.id,
      `${index + 1}: ${parts.label(pane.resource)}`,
    ]);
    const signature = JSON.stringify(options);
    if (signature !== pickerOptions) {
      pickerOptions = signature;
      panePicker.replaceChildren(
        ...options.map(([value, label]) => element("option", { value: value ?? "" }, label ?? "")),
      );
    }
    panePicker.value = focused?.id ?? "";
    for (const [id, one] of mounts)
      if (
        !wanted.has(id) ||
        all.some(
          (pane) => pane.id === id && resourceKey(pane.resource) !== resourceKey(one.pane.resource),
        )
      ) {
        mounts.delete(id);
        carried.drop(carriedKey(one.pane));
        one.abort.abort();
        one.view?.close();
        one.element.remove();
      }
    for (const pane of all) {
      const one = mounts.get(pane.id);
      if (!one || one.pane === pane) continue;
      const before = describedBy(one.pane.resource);
      const now = describedBy(pane.resource);
      one.pane = pane;
      if ((before && resourceKey(before)) !== (now && resourceKey(now)))
        one.view?.opened?.(pane.resource);
    }
    // A tab not shown yet is mounted once it is, and one that took in a pane never drawn, again then.
    const drawn = layout.tabs.filter(
      (tab) =>
        tab === active ||
        (panels.has(tab.id) && panes(displayed(tab)).every((pane) => mounts.has(pane.id))),
    );
    const placed = new Set(drawn.flatMap((tab) => panes(displayed(tab))).map((pane) => pane.id));
    for (const one of mounts.values()) {
      const on = placed.has(one.pane.id);
      // Read before removing the sizing class, which can already clamp a scroll.
      if (!on && one.element.parentElement !== parking && one.element.isConnected)
        scrolled.set(one.element, keepScroll(one.element));
      one.element.classList.toggle("content-pane", on);
      one.element.classList.toggle("content-kept-pane", !on);
      if (!on && one.element.parentElement !== parking) {
        place(parking, one.element);
      }
    }
    for (const [id, button] of tabButtons)
      if (!layout.tabs.some((tab) => tab.id === id)) {
        button.remove();
        tabButtons.delete(id);
      }
    layout.tabs.forEach((tab, index) => {
      let button = tabButtons.get(tab.id);
      if (!button) {
        const close = element(
          "span",
          { className: "content-tab-close", title: "Close tab", ariaHidden: "true" },
          icon("x", 12),
        );
        // A press on it is a click, never the start of dragging the tab.
        close.addEventListener("pointerdown", (event) => event.stopPropagation());
        close.addEventListener("click", (event) => {
          event.stopPropagation();
          closes((layout) => closeTab(layout, tab.id));
        });
        button = element(
          "button",
          { type: "button", role: "tab", className: "content-tab" },
          element("span", { className: "content-tab-label" }),
          close,
        );
        button.dataset.tabId = tab.id;
        button.addEventListener("click", () => update(selectTab(layout, tab.id), true));
        button.addEventListener("keydown", (event) => {
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            update(cycleTab(layout, event.key === "ArrowLeft" ? -1 : 1));
            tabs.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
          }
        });
        const dragged = button;
        pointerDrag(dragged, () => {
          dragged.classList.add("dragging");
          const under = (x: number, y: number) =>
            document.elementFromPoint(x, y)?.closest<HTMLElement>(".content-tab") ?? undefined;
          return {
            over(x, y) {
              clearDrop();
              const at = under(x, y);
              if (at !== dragged && at && tabs.contains(at)) at.classList.add("drop-target");
            },
            drop(x, y) {
              const to = layout.tabs.findIndex((one) => one.id === under(x, y)?.dataset.tabId);
              if (to >= 0) update(moveTab(layout, tab.id, to));
            },
            end() {
              dragged.classList.remove("dragging");
              clearDrop();
            },
          };
        });
        tabButtons.set(tab.id, button);
      }
      const pane = panes(tab.root).find((pane) => pane.id === tab.focused);
      const count = panes(tab.root).length;
      const title = `${index + 1}  ${pane ? parts.label(pane.resource) : "Empty"}${count > 1 ? ` (${count})` : ""}`;
      const label = button.querySelector(".content-tab-label");
      if (label && label.textContent !== title) label.textContent = title;
      button.ariaSelected = String(tab.id === layout.active);
      button.tabIndex = tab.id === layout.active ? 0 : -1;
      const before = tabs.children[index] ?? null;
      if (before !== button) place(tabs, button, before);
    });
    // The row scrolls without a scrollbar, so a tab brings itself into view as it opens.
    settleTabs(layout.active !== scrolledTo);
    scrolledTo = layout.active;
    const used = new Set<string>();
    for (const tab of drawn) {
      let panel = panels.get(tab.id);
      if (!panel) {
        panel = element("div", { className: "content-panel" });
        panels.set(tab.id, panel);
      }
      if (panel.parentElement !== tree) tree.append(panel);
      drawNode(displayed(tab), panel, used);
      panel.classList.toggle("shown", tab === active);
      // Nothing here can be reached as it is. Said outright, it stays the same when a modal
      // dialog makes the page inert, so the conversations out of sight are not styled again.
      panel.inert = tab !== active;
    }
    for (const [id, el] of nodes)
      if (!used.has(id)) {
        el.remove();
        nodes.delete(id);
      }
    for (const [id, panel] of panels)
      if (!drawn.some((tab) => tab.id === id)) {
        panel.remove();
        panels.delete(id);
      }
    if (active) empty.remove();
    else tree.append(empty);
    for (const [view, restore] of scrolled)
      if (view.parentElement !== parking) {
        scrolled.delete(view);
        if (view.isConnected)
          void restore(() => view.isConnected && view.parentElement !== parking);
      }
    for (const control of controls.querySelectorAll<HTMLButtonElement | HTMLSelectElement>(
      "button, select",
    ))
      control.disabled = !active;
    selected();
  }

  const split = (axis: "rows" | "columns") => {
    if (narrow.matches) return;
    const pane = activePane(layout);
    if (pane)
      update(
        splitPane(layout, pane.id, axis, { split: crypto.randomUUID(), pane: crypto.randomUUID() }),
        true,
      );
  };
  const action = (label: string, drawn: IconName, run: () => void) => {
    const button = element(
      "button",
      { type: "button", className: "content-action", ariaLabel: label, title: label },
      icon(drawn, 14),
    );
    button.addEventListener("click", run);
    controls.append(button);
  };
  action("Split right", "layout-columns", () => split("columns"));
  action("Split below", "layout-rows", () => split("rows"));
  const toTab = () => {
    if (narrow.matches) return;
    const pane = activePane(layout);
    if (pane) update(paneToTab(layout, pane.id, crypto.randomUUID()), true);
  };
  action("Move pane to tab", "arrow-up-right", toTab);
  const mergePrevious = () => {
    if (narrow.matches) return;
    const active = activeTab(layout);
    const target = layout.previous ?? layout.tabs.find((tab) => tab !== active)?.id;
    if (active && target) update(mergeTabs(layout, active.id, target, crypto.randomUUID()), true);
  };
  action("Merge previous tab", "arrow-bar-to-right", mergePrevious);

  const arrange = element(
    "button",
    {
      type: "button",
      className: "content-action content-arrange",
      ariaLabel: "Arrange panes",
      title: "Arrange panes",
      ariaHasPopup: "menu",
    },
    icon("layout-dashboard", 14),
  );
  arrange.addEventListener("click", () => {
    if (narrow.matches) return;
    const at = arrange.getBoundingClientRect();
    const choice = (label: string, action: string, apart = false): Choice => ({
      label,
      keys: keysIn(`pane.${action}` as Action, "content"),
      apart,
      run: () => rearrange(action),
    });
    showContextMenu(at.right, at.bottom + 4, [
      { label: "Split right", run: () => split("columns") },
      { label: "Split below", run: () => split("rows") },
      { label: "Move pane to tab", run: toTab },
      { label: "Merge previous tab", run: mergePrevious },
      choice("Exchange panes", "exchange", true),
      choice("Rotate panes", "rotate"),
      choice("Keep only this pane", "close_others"),
      choice("Equal sizes", "equalize"),
      choice("Move to left edge", "move_left", true),
      choice("Move to right edge", "move_right"),
      choice("Move to top edge", "move_up"),
      choice("Move to bottom edge", "move_down"),
    ]);
  });
  controls.append(arrange);
  function rearrange(action: string): void {
    if (narrow.matches) return;
    const pane = activePane(layout);
    if (!pane) return;
    if (action === "exchange") update(exchangeFocused(layout), true);
    else if (action === "rotate") update(rotatePanes(layout), true);
    else if (action === "close_others") closes((layout) => onlyPane(layout, pane.id));
    else if (action === "equalize") update(equalize(layout));
    else if (["move_left", "move_right", "move_up", "move_down"].includes(action))
      update(
        movePaneToEdge(
          layout,
          pane.id,
          action.slice("move_".length) as Direction,
          crypto.randomUUID(),
        ),
        true,
      );
  }

  const resized = () => {
    // A menu from the other layout can offer operations that are no longer available.
    showContextMenu(0, 0, []);
    const kept = [...mounts.values()]
      .filter((one) => one.element.isConnected && one.element.parentElement !== parking)
      .map((one) => ({ element: one.element, restore: keepScroll(one.element) }));
    render();
    for (const one of kept)
      void one.restore(() => one.element.isConnected && one.element.parentElement !== parking);
  };
  narrow.addEventListener("change", resized);

  return {
    /** What the pane selected shows, while the content is in sight. */
    get current(): Resource | undefined {
      return shown ? activePane(layout)?.resource : undefined;
    },
    /** The view the pane selected holds, once drawn, while the content is in sight. */
    get view(): ContentView | undefined {
      const pane = shown ? activePane(layout) : undefined;
      return pane && mounts.get(pane.id)?.view;
    },
    get layout() {
      return layout;
    },
    /** Opens `resource` in a tab of its own, or in place of the focused pane's view. */
    open(resource: Resource, where: OpenWhere = "tab", focus = true) {
      shown = true;
      const pane = activePane(layout);
      const replaces = where === "here" && !(pane && mounts.get(pane.id)?.view?.unsent?.());
      const next = { tab: crypto.randomUUID(), pane: crypto.randomUUID() };
      // Going back to the session a file took the place of closes the file.
      closes((layout) => (replaces ? openInPlace : openResource)(layout, resource, next), focus);
    },
    /** Puts the focus in the pane selected, while the content is in sight. */
    focus() {
      if (shown) update(layout, true);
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
      inputEvents.abort();
      narrow.removeEventListener("change", resized);
      shown = false;
      for (const one of mounts.values()) {
        one.abort.abort();
        one.view?.close();
        one.element.remove();
      }
      mounts.clear();
      nodes.clear();
      panels.clear();
      tree.replaceChildren();
    },
    replace(next: Layout) {
      update(next);
    },
    retarget(center: HTMLElement, resource: Resource) {
      const one = [...mounts.values()].find((one) => one.center === center);
      if (!one) return;
      const next = replaceResource(layout, one.pane.id, resource);
      const pane = everyPane(next).find((pane) => pane.id === one.pane.id);
      if (!pane) return;
      // Rebinding keeps the live chat element and its unsent input in place.
      one.pane = pane;
      update(next);
    },
    /** Shows `resource` in the pane `center` belongs to, in a view of its own; `focus` puts a focus the pane had there. */
    become(center: HTMLElement, resource: Resource, focus = false) {
      const one = [...mounts.values()].find((one) => one.center === center);
      if (one)
        update(
          replaceResource(layout, one.pane.id, resource),
          focus && activePane(layout)?.id === one.pane.id,
        );
    },
    /** Shows what the view `center` belongs to took the place of, or else opens `resource`. */
    back(center: HTMLElement, resource: Resource) {
      const pane = [...mounts.values()].find((one) => one.center === center)?.pane;
      if (pane?.behind) closes((layout) => leavePane(layout, pane.id));
      else this.open(resource);
    },
    refresh() {
      render();
    },
    /** Mounts again whatever shows `machine`, as its link came or went. */
    remount(machine: string) {
      for (const [id, one] of mounts) {
        if (one.pane.resource.machine !== machine) continue;
        if (one.view?.relinked) one.view.relinked();
        else closeToReopen(id, one);
      }
      render();
    },
    retry(id: string) {
      const one = mounts.get(id);
      if (!one) return;
      closeToReopen(id, one);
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
      if (pane) closes((layout) => leavePane(layout, pane.id));
    },
    prune,
    /** What every pane of every tab shows, drawn yet or not. */
    resources(): Resource[] {
      return layout.tabs.flatMap((tab) => panes(tab.root)).map(({ resource }) => resource);
    },
    /** Closes every pane showing `resource`, which is over. */
    ended(resource: Resource) {
      const key = resourceKey(resource);
      prune((one) => resourceKey(one) !== key);
    },
    equalize() {
      if (narrow.matches) return;
      update(equalize(layout));
    },
    /** Closes the tab shown; what it shows keeps running. */
    closeTab() {
      const { active } = layout;
      if (active !== null) closes((layout) => closeTab(layout, active));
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
    /** Grows the focused pane by `step` along `axis`; a negative step shrinks it. */
    resize(axis: "rows" | "columns", step: number) {
      if (narrow.matches) return;
      update(resizeFocused(layout, axis, step));
    },
    rearrange,
    navigate(action: string) {
      if (!shown) return false;
      const current = activePane(layout);
      if (action === "pane.first" || action === "pane.last") return false;
      const tab = activeTab(layout);
      const all = tab
        ? panes(tab.root)
            .map((pane) => mounts.get(pane.id))
            .filter((one): one is Mounted => one !== undefined)
        : [];
      const index = all.findIndex((one) => one.pane.id === current?.id);
      if (index < 0) return false;
      const direction = action.slice("pane.".length);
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
      const step = action === "pane.prev" ? -1 : 1;
      const next = all[index + step];
      if (!next) return false;
      update(focusPane(layout, next.pane.id), true);
      return true;
    },
    /** Selects the pane `action` comes to first from the tree or the details. */
    enter(action: string) {
      const tab = shown ? activeTab(layout) : undefined;
      if (!tab) return;
      const all = panes(tab.root);
      const previous = previousPanes.get(tab.id);
      const id =
        action === "pane.right"
          ? edgePane(layout, "left", previous)
          : action === "pane.left"
            ? edgePane(layout, "right", previous)
            : action === "pane.next"
              ? all[0]?.id
              : action === "pane.prev"
                ? all.at(-1)?.id
                : undefined;
      if (id !== undefined) focus(id);
    },
    close() {
      this.disconnect();
      root.remove();
    },
  };
}

/** A pane can come to show another session while its view is closed, which is not to get the images. */
function carriedKey(pane: PaneNode): string {
  return JSON.stringify([pane.id, resourceKey(pane.resource)]);
}

/** Takes the focus from a tab in `tree` no longer shown, whichever shadow root has it. */
function blurHidden(tree: HTMLElement): void {
  let active = document.activeElement;
  const panel = active?.closest(".content-panel");
  if (!panel || !tree.contains(panel) || panel.classList.contains("shown")) return;
  while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
  if (active instanceof HTMLElement) active.blur();
}

function findSplit(
  node: LayoutNode | undefined,
  id: string,
): Extract<LayoutNode, { kind: "split" }> | undefined {
  if (!node || node.kind === "pane") return;
  return node.id === id ? node : (findSplit(node.first, id) ?? findSplit(node.second, id));
}
