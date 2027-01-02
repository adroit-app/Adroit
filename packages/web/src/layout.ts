// Resource references have no mounted view or process lifetime attached to them.
export type Resource =
  | { readonly kind: "session"; readonly machine: string; readonly id: string }
  | { readonly kind: "draft"; readonly machine: string; readonly id: string }
  /** A terminal, of an editor when it was opened from a session for a file. */
  | ({ readonly kind: "terminal"; readonly machine: string; readonly id: string } & OpenedFrom)
  | ({ readonly kind: "file"; readonly machine: string; readonly path: string } & OpenedFrom)
  /** A file in Adroit's own editor. */
  | ({ readonly kind: "edit"; readonly machine: string; readonly path: string } & OpenedFrom)
  | PageResource;
/** A web page, at the address `machine` knows it by; it stays the same one as it goes elsewhere. */
export type PageResource = {
  readonly kind: "page";
  readonly machine: string;
  readonly id: string;
  readonly url: string;
  readonly title?: string;
} & OpenedFrom;
/** The session a file was opened from, whose details stay beside it. */
interface OpenedFrom {
  readonly from?: string;
  /** Where that session is, when not where the view is: an editor runs on the app's computer. */
  readonly fromMachine?: string;
}
export interface PaneNode {
  readonly kind: "pane";
  readonly id: string;
  readonly resource: Resource;
  /** The session whose place a file opened from it took, kept with its view and details. */
  readonly behind?: PaneNode;
}
export interface SplitNode {
  readonly kind: "split";
  readonly id: string;
  readonly axis: "rows" | "columns";
  readonly ratio: number;
  readonly first: LayoutNode;
  readonly second: LayoutNode;
}
export type LayoutNode = PaneNode | SplitNode;
export interface LayoutTab {
  readonly id: string;
  readonly root: LayoutNode;
  readonly focused: string;
}
export interface Layout {
  readonly version: 1;
  readonly tabs: readonly LayoutTab[];
  readonly active: string | null;
  readonly previous: string | null;
}

export function createLayout(): Layout {
  return { version: 1, tabs: [], active: null, previous: null };
}
export function panes(node: LayoutNode): PaneNode[] {
  return node.kind === "pane" ? [node] : [...panes(node.first), ...panes(node.second)];
}
/** Every pane of the layout, with those kept behind another. */
export function everyPane(layout: Layout): PaneNode[] {
  return layout.tabs
    .flatMap((tab) => panes(tab.root))
    .flatMap((pane) => (pane.behind ? [pane, pane.behind] : [pane]));
}
export function activeTab(layout: Layout): LayoutTab | undefined {
  return layout.tabs.find((tab) => tab.id === layout.active);
}
export function activePane(layout: Layout): PaneNode | undefined {
  const tab = activeTab(layout);
  return tab && panes(tab.root).find((pane) => pane.id === tab.focused);
}
export function resourceKey(resource: Resource): string {
  return JSON.stringify([
    resource.machine,
    resource.kind,
    "path" in resource ? resource.path : resource.id,
  ]);
}

/** The session whose details stand beside `resource`, when they are not its own. */
export function describedBy(resource: Resource): Resource | undefined {
  return "from" in resource && resource.from !== undefined
    ? { kind: "session", machine: resource.fromMachine ?? resource.machine, id: resource.from }
    : undefined;
}

/** `resource` as opened from `session`, or from none. */
export function openedFrom(resource: Resource, session: Resource | undefined): Resource {
  if (resource.kind === "session" || resource.kind === "draft") return resource;
  const { from: _, fromMachine: __, ...own } = resource;
  if (session?.kind !== "session") return own;
  return {
    ...own,
    from: session.id,
    ...(session.machine === resource.machine ? {} : { fromMachine: session.machine }),
  };
}

/** `pane` with `behind` kept behind it, if that is the session describing what it shows. */
function holding({ behind: _, ...pane }: PaneNode, behind: PaneNode | undefined): PaneNode {
  const from = describedBy(pane.resource);
  return behind && from && resourceKey(behind.resource) === resourceKey(from)
    ? { ...pane, behind }
    : pane;
}

/** Rebinds one mounted pane when a conversation gets a new execution. */
export function replaceResource(layout: Layout, id: string, resource: Resource): Layout {
  let changed = false;
  const around = everyPane(layout).find((pane) => pane.behind?.id === id);
  const tabs = layout.tabs.map((tab) => {
    const root = mapNode(tab.root, around?.id ?? id, (node) => {
      if (node.kind !== "pane") return node;
      changed = true;
      if (!around?.behind) return holding({ ...node, resource }, node.behind);
      const from =
        resource.kind === "session" ? openedFrom(node.resource, resource) : node.resource;
      return { ...node, resource: from, behind: { ...around.behind, resource } };
    });
    return root === tab.root ? tab : { ...tab, root };
  });
  return changed ? { ...layout, tabs } : layout;
}

/** Every pane showing a session that moved to another environment now shows it there. */
export function moveSession(layout: Layout, from: string, to: string, id: string): Layout {
  const movedPane = (pane: PaneNode): PaneNode => {
    const { resource, behind } = pane;
    if (resource.kind === "session" && resource.machine === from && resource.id === id)
      return { ...pane, resource: { ...resource, machine: to } };
    const moved = behind && movedPane(behind);
    return moved === behind ? pane : { ...pane, behind: moved };
  };
  const move = (node: LayoutNode): LayoutNode => {
    if (node.kind === "pane") return movedPane(node);
    const first = move(node.first);
    const second = move(node.second);
    return first === node.first && second === node.second ? node : { ...node, first, second };
  };
  let changed = false;
  const tabs = layout.tabs.map((tab) => {
    const root = move(tab.root);
    if (root === tab.root) return tab;
    changed = true;
    return { ...tab, root };
  });
  return changed ? { ...layout, tabs } : layout;
}

function ids(node: LayoutNode): string[] {
  return node.kind === "pane"
    ? [node.id, ...(node.behind ? [node.behind.id] : [])]
    : [node.id, ...ids(node.first), ...ids(node.second)];
}
function fresh(layout: Layout, ...next: string[]): void {
  const used = new Set(layout.tabs.flatMap((tab) => [tab.id, ...ids(tab.root)]));
  for (const id of next) {
    if (id.length === 0 || used.has(id)) throw new Error("layout ids must be nonempty and unique");
    used.add(id);
  }
}

export function focusPane(layout: Layout, id: string): Layout {
  const tab = layout.tabs.find((tab) => panes(tab.root).some((pane) => pane.id === id));
  if (!tab || (tab.id === layout.active && tab.focused === id)) return layout;
  return {
    ...layout,
    active: tab.id,
    previous: tab.id === layout.active ? layout.previous : layout.active,
    tabs: layout.tabs.map((one) => (one.id === tab.id ? { ...one, focused: id } : one)),
  };
}

/** The pane showing `resource`, the active tab's and each tab's focused one first. */
function paneShowing(layout: Layout, resource: Resource): PaneNode | undefined {
  const active = activeTab(layout);
  const ordered = [...(active ? [active] : []), ...layout.tabs.filter((tab) => tab !== active)];
  for (const tab of ordered) {
    const listed = panes(tab.root).filter(
      (pane) => resourceKey(pane.resource) === resourceKey(resource),
    );
    const found = listed.find((pane) => pane.id === tab.focused) ?? listed[0];
    if (found) return found;
  }
}

/** Puts `now` where the pane `id` is, with the focus that one had in its tab. */
function putPane(layout: Layout, id: string, now: PaneNode): Layout {
  return {
    ...layout,
    tabs: layout.tabs.map((tab) => {
      const root = mapNode(tab.root, id, () => now);
      if (root === tab.root) return tab;
      return { ...tab, root, focused: tab.focused === id ? now.id : tab.focused };
    }),
  };
}

/** The pane keeping `resource` behind it. */
function paneBefore(layout: Layout, resource: Resource): PaneNode | undefined {
  return layout.tabs
    .flatMap((tab) => panes(tab.root))
    .find((pane) => pane.behind && resourceKey(pane.behind.resource) === resourceKey(resource));
}

/**
 * Shows `resource` in the focused pane, or where it is already shown. A file
 * that takes the place of the session it is opened from keeps that behind it.
 */
export function openInPlace(
  layout: Layout,
  resource: Resource,
  next: { tab: string; pane: string },
): Layout {
  const pane = activePane(layout);
  if (!pane || paneShowing(layout, resource) || paneBefore(layout, resource))
    return openResource(layout, resource, next);
  const opened = holding({ kind: "pane", id: next.pane, resource }, pane);
  if (!opened.behind) return replaceResource(layout, pane.id, resource);
  fresh(layout, next.pane);
  return putPane(layout, pane.id, opened);
}

export function openResource(
  layout: Layout,
  resource: Resource,
  next: { tab: string; pane: string },
  force = false,
): Layout {
  const shown = force ? undefined : paneShowing(layout, resource);
  // The same file may be opened from another session than before; opened from none, it keeps its own.
  if (shown)
    return focusPane(
      describedBy(resource) ? replaceResource(layout, shown.id, resource) : layout,
      shown.id,
    );
  const before = force ? undefined : paneBefore(layout, resource);
  if (before) return leavePane(focusPane(layout, before.id), before.id);
  fresh(layout, next.tab, next.pane);
  const pane: PaneNode = { kind: "pane", id: next.pane, resource };
  const tab: LayoutTab = { id: next.tab, root: pane, focused: pane.id };
  const tabs = [...layout.tabs];
  tabs.splice(layout.tabs.findIndex((one) => one.id === layout.active) + 1, 0, tab);
  return { ...layout, tabs, active: tab.id, previous: layout.active };
}

function mapNode(
  node: LayoutNode,
  id: string,
  change: (node: LayoutNode) => LayoutNode,
): LayoutNode {
  if (node.id === id) return change(node);
  if (node.kind === "pane") return node;
  const first = mapNode(node.first, id, change);
  const second = mapNode(node.second, id, change);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

export function splitPane(
  layout: Layout,
  id: string,
  axis: SplitNode["axis"],
  next: { split: string; pane: string },
  resource?: Resource,
): Layout {
  const tab = layout.tabs.find((tab) => panes(tab.root).some((pane) => pane.id === id));
  if (!tab) return layout;
  fresh(layout, next.split, next.pane);
  const root = mapNode(tab.root, id, (node) => {
    if (node.kind !== "pane") return node;
    return {
      kind: "split",
      id: next.split,
      axis,
      ratio: 0.5,
      first: node,
      second: { kind: "pane", id: next.pane, resource: resource ?? node.resource },
    };
  });
  return focusPane(
    { ...layout, tabs: layout.tabs.map((one) => (one === tab ? { ...one, root } : one)) },
    next.pane,
  );
}

export function resizeSplit(layout: Layout, id: string, ratio: number): Layout {
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) return layout;
  let changed = false;
  const tabs = layout.tabs.map((tab) => {
    const root = mapNode(tab.root, id, (node) =>
      node.kind === "split" && node.ratio !== ratio ? { ...node, ratio } : node,
    );
    if (root === tab.root) return tab;
    changed = true;
    return { ...tab, root };
  });
  return changed ? { ...layout, tabs } : layout;
}

/** Grows the focused window by `step` of the nearest split of `axis` around it; a negative step shrinks it. */
export function resizeFocused(layout: Layout, axis: SplitNode["axis"], step: number): Layout {
  const tab = activeTab(layout);
  if (!tab || !Number.isFinite(step)) return layout;
  let around: { split: SplitNode; first: boolean } | undefined;
  const find = (node: LayoutNode): boolean => {
    if (node.kind === "pane") return node.id === tab.focused;
    const first = find(node.first);
    if (!first && !find(node.second)) return false;
    if (around === undefined && node.axis === axis) around = { split: node, first };
    return true;
  };
  find(tab.root);
  if (around === undefined) return layout;
  const now = around.split.ratio;
  const moved = now + (around.first ? step : -step);
  // Rounded so that steps there and back meet, and never closing either side;
  // a window dragged past a bound is not moved back the other way.
  const bounded = Math.min(0.9, Math.max(0.1, Math.round(moved * 100) / 100));
  const ratio = moved > now ? Math.max(now, bounded) : Math.min(now, bounded);
  return ratio === now ? layout : resizeSplit(layout, around.split.id, ratio);
}

function withoutPane(node: LayoutNode, id: string): { node: LayoutNode | null; neighbor?: string } {
  if (node.kind === "pane") return { node: node.id === id ? null : node };
  const first = withoutPane(node.first, id);
  const second = withoutPane(node.second, id);
  if (!first.node) return { node: second.node, neighbor: panes(node.second)[0]?.id };
  if (!second.node) return { node: first.node, neighbor: panes(node.first).at(-1)?.id };
  return {
    node:
      first.node === node.first && second.node === node.second
        ? node
        : { ...node, first: first.node, second: second.node },
    neighbor: first.neighbor ?? second.neighbor,
  };
}

export function closePane(layout: Layout, id: string): Layout {
  const tab = layout.tabs.find((tab) => panes(tab.root).some((pane) => pane.id === id));
  if (!tab) return layout;
  const removed = withoutPane(tab.root, id);
  if (!removed.node) {
    const tabs = layout.tabs.filter((one) => one !== tab);
    if (tabs.length === 0) return createLayout();
    const active =
      layout.active !== tab.id
        ? layout.active
        : (tabs.find((one) => one.id === layout.previous)?.id ??
          tabs[Math.min(layout.tabs.indexOf(tab), tabs.length - 1)]?.id ??
          null);
    const previous =
      layout.previous !== active && tabs.some((one) => one.id === layout.previous)
        ? layout.previous
        : null;
    return { ...layout, tabs, active, previous };
  }
  const root = removed.node;
  const focused =
    tab.focused === id ? (removed.neighbor ?? panes(root)[0]?.id ?? tab.focused) : tab.focused;
  return {
    ...layout,
    tabs: layout.tabs.map((one) => (one === tab ? { ...one, root, focused } : one)),
  };
}

/** Closes the pane `id`, or shows what it keeps behind it again. */
export function leavePane(layout: Layout, id: string): Layout {
  const behind = everyPane(layout).find((pane) => pane.id === id)?.behind;
  return behind ? putPane(layout, id, behind) : closePane(layout, id);
}

export function selectTab(layout: Layout, id: string): Layout {
  const tab = layout.tabs.find((tab) => tab.id === id);
  return tab ? focusPane(layout, tab.focused) : layout;
}

export function cycleTab(layout: Layout, offset: number): Layout {
  const count = layout.tabs.length;
  if (!count || !Number.isSafeInteger(offset)) return layout;
  const index = layout.tabs.findIndex((tab) => tab.id === layout.active);
  const tab = layout.tabs[(((index + offset) % count) + count) % count];
  return tab ? selectTab(layout, tab.id) : layout;
}

export function closeTab(layout: Layout, id: string): Layout {
  const tab = layout.tabs.find((tab) => tab.id === id);
  if (!tab) return layout;
  return panes(tab.root).reduce((next, pane) => closePane(next, pane.id), layout);
}

export function moveTab(layout: Layout, id: string, index: number): Layout {
  const from = layout.tabs.findIndex((tab) => tab.id === id);
  if (from < 0 || !Number.isSafeInteger(index)) return layout;
  const to = Math.max(0, Math.min(layout.tabs.length - 1, index));
  if (from === to) return layout;
  const tabs = [...layout.tabs];
  const moved = tabs.splice(from, 1)[0];
  if (!moved) return layout;
  tabs.splice(to, 0, moved);
  return { ...layout, tabs };
}

export function paneToTab(layout: Layout, id: string, tabId: string): Layout {
  const source = layout.tabs.find((tab) => panes(tab.root).some((pane) => pane.id === id));
  if (!source || source.root.kind === "pane") return layout;
  fresh(layout, tabId);
  const pane = panes(source.root).find((pane) => pane.id === id);
  if (!pane) return layout;
  const removed = closePane(layout, id);
  const tabs = [...removed.tabs];
  tabs.splice(tabs.findIndex((tab) => tab.id === source.id) + 1, 0, {
    id: tabId,
    root: pane,
    focused: id,
  });
  return { ...removed, tabs, active: tabId, previous: layout.active };
}

export function mergeTabs(
  layout: Layout,
  sourceId: string,
  targetId: string,
  splitId: string,
): Layout {
  if (sourceId === targetId) return layout;
  const source = layout.tabs.find((tab) => tab.id === sourceId);
  const target = layout.tabs.find((tab) => tab.id === targetId);
  if (!source || !target) return layout;
  fresh(layout, splitId);
  const root: SplitNode = {
    kind: "split",
    id: splitId,
    axis: "columns",
    ratio: 0.5,
    first: target.root,
    second: source.root,
  };
  const tabs = layout.tabs
    .filter((tab) => tab !== source)
    .map((tab) => (tab === target ? { ...tab, root, focused: source.focused } : tab));
  return {
    ...layout,
    tabs,
    active: targetId,
    previous:
      [layout.active, layout.previous].find(
        (id) => id !== targetId && tabs.some((tab) => tab.id === id),
      ) ?? null,
  };
}

export type Direction = "left" | "right" | "up" | "down";
function axisOf(direction: Direction): SplitNode["axis"] {
  return direction === "left" || direction === "right" ? "columns" : "rows";
}
function before(direction: Direction): boolean {
  return direction === "left" || direction === "up";
}
export function splitParts(node: LayoutNode, axis: SplitNode["axis"]): LayoutNode[] {
  return node.kind === "split" && node.axis === axis
    ? [...splitParts(node.first, axis), ...splitParts(node.second, axis)]
    : [node];
}
function replacePanes(node: LayoutNode, replacements: ReadonlyMap<string, PaneNode>): LayoutNode {
  if (node.kind === "pane") return replacements.get(node.id) ?? node;
  const first = replacePanes(node.first, replacements);
  const second = replacePanes(node.second, replacements);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}
export function exchangePanes(layout: Layout, firstId: string, secondId: string): Layout {
  const all = layout.tabs.flatMap((tab) => panes(tab.root));
  const first = all.find((pane) => pane.id === firstId);
  const second = all.find((pane) => pane.id === secondId);
  if (!first || !second || first === second) return layout;
  const replacements = new Map([
    [firstId, second],
    [secondId, first],
  ]);
  return {
    ...layout,
    tabs: layout.tabs.map((tab) => ({
      ...tab,
      root: replacePanes(tab.root, replacements),
      focused: replacements.get(tab.focused)?.id ?? tab.focused,
    })),
  };
}

function group(
  node: LayoutNode,
  id: string,
): { root: SplitNode; parts: LayoutNode[]; at: number } | undefined {
  if (node.kind === "pane") return;
  const parts = splitParts(node, node.axis);
  const at = parts.findIndex((part) => part.kind === "pane" && part.id === id);
  if (at >= 0) return { root: node, parts, at };
  for (const part of parts) {
    const found = group(part, id);
    if (found) return found;
  }
}
export function exchangeFocused(layout: Layout): Layout {
  const tab = activeTab(layout);
  const siblings = tab && group(tab.root, tab.focused);
  if (!siblings) return layout;
  const other = siblings.parts[siblings.at + 1] ?? siblings.parts[siblings.at - 1];
  return other?.kind === "pane" ? exchangePanes(layout, tab.focused, other.id) : layout;
}
export function rotatePanes(layout: Layout): Layout {
  const tab = activeTab(layout);
  if (!tab) return layout;
  const siblings = group(tab.root, tab.focused);
  if (!siblings?.parts.every((part) => part.kind === "pane")) return layout;
  const parts = siblings.parts as PaneNode[];
  const replacements = new Map(
    parts.map((pane, index) => [
      pane.id,
      parts[(index + parts.length - 1) % parts.length] as PaneNode,
    ]),
  );
  const root = replacePanes(tab.root, replacements);
  return { ...layout, tabs: layout.tabs.map((one) => (one === tab ? { ...one, root } : one)) };
}
export function onlyPane(layout: Layout, id: string): Layout {
  const tab = layout.tabs.find((one) => panes(one.root).some((pane) => pane.id === id));
  const pane = tab && panes(tab.root).find((one) => one.id === id);
  if (!tab || !pane) return layout;
  return focusPane(
    {
      ...layout,
      tabs: layout.tabs.map((one) => (one === tab ? { ...one, root: pane, focused: id } : one)),
    },
    id,
  );
}
export function movePane(
  layout: Layout,
  id: string,
  beside: string,
  side: Direction,
  splitId: string,
): Layout {
  const pane = layout.tabs.flatMap((tab) => panes(tab.root)).find((one) => one.id === id);
  const target = layout.tabs.find((tab) => panes(tab.root).some((one) => one.id === beside));
  if (!pane || !target || id === beside) return layout;
  fresh(layout, splitId);
  const removed = closePane(layout, id);
  const root = mapNode(
    (removed.tabs.find((tab) => tab.id === target.id) as LayoutTab).root,
    beside,
    (node): SplitNode => ({
      kind: "split",
      id: splitId,
      axis: axisOf(side),
      ratio: 0.5,
      first: before(side) ? pane : node,
      second: before(side) ? node : pane,
    }),
  );
  return focusPane(
    {
      ...removed,
      tabs: removed.tabs.map((one) => (one.id === target.id ? { ...one, root } : one)),
    },
    id,
  );
}
export function movePaneToEdge(
  layout: Layout,
  id: string,
  side: Direction,
  splitId: string,
): Layout {
  const tab = layout.tabs.find((one) => panes(one.root).some((pane) => pane.id === id));
  if (!tab || tab.root.kind === "pane") return layout;
  fresh(layout, splitId);
  const pane = panes(tab.root).find((one) => one.id === id) as PaneNode;
  const rest = withoutPane(tab.root, id).node as LayoutNode;
  const axis = axisOf(side);
  const share = 1 / (splitParts(rest, axis).length + 1);
  const root: SplitNode = {
    kind: "split",
    id: splitId,
    axis,
    ratio: before(side) ? share : 1 - share,
    first: before(side) ? pane : rest,
    second: before(side) ? rest : pane,
  };
  return focusPane(
    { ...layout, tabs: layout.tabs.map((one) => (one === tab ? { ...one, root } : one)) },
    id,
  );
}
export function equalize(layout: Layout): Layout {
  function balanced(node: LayoutNode): LayoutNode {
    if (node.kind === "pane") return node;
    const first = splitParts(node.first, node.axis).length;
    const second = splitParts(node.second, node.axis).length;
    return {
      ...node,
      ratio: first / (first + second),
      first: balanced(node.first),
      second: balanced(node.second),
    };
  }
  const active = activeTab(layout);
  return !active
    ? layout
    : {
        ...layout,
        tabs: layout.tabs.map((tab) =>
          tab === active ? { ...tab, root: balanced(tab.root) } : tab,
        ),
      };
}

export function neighbour(
  layout: Layout,
  id: string,
  direction: Direction,
  previous?: string,
): string | undefined {
  const tab = layout.tabs.find((one) => panes(one.root).some((pane) => pane.id === id));
  if (!tab) return;
  const rects = paneRects(tab.root);
  const from = rects.find((rect) => rect.id === id);
  if (!from) return;
  const choices = rects.flatMap((rect) => {
    if (rect.id === id) return [];
    const horizontal = direction === "left" || direction === "right";
    const touches =
      direction === "left"
        ? near(rect.right, from.left)
        : direction === "right"
          ? near(rect.left, from.right)
          : direction === "up"
            ? near(rect.bottom, from.top)
            : near(rect.top, from.bottom);
    const shared = horizontal
      ? Math.min(rect.bottom, from.bottom) - Math.max(rect.top, from.top)
      : Math.min(rect.right, from.right) - Math.max(rect.left, from.left);
    return touches && shared > 1e-9 ? [{ id: rect.id, shared }] : [];
  });
  return (
    choices.find((choice) => choice.id === previous)?.id ??
    choices.sort((a, b) => b.shared - a.shared)[0]?.id
  );
}

/**
 * The pane of the tab shown that lies along its `side` edge: the focused one
 * if it does, else `previous`, else the one with the most of the edge.
 */
export function edgePane(
  layout: Layout,
  side: "left" | "right",
  previous?: string,
): string | undefined {
  const tab = activeTab(layout);
  if (!tab) return;
  const along = paneRects(tab.root)
    .filter((rect) => (side === "left" ? near(rect.left, 0) : near(rect.right, 1)))
    .sort((a, b) => b.bottom - b.top - (a.bottom - a.top));
  return (
    along.find((rect) => rect.id === tab.focused) ??
    along.find((rect) => rect.id === previous) ??
    along[0]
  )?.id;
}

interface PaneRect {
  id: string;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Where each pane under `root` lies, in shares of the whole. */
function paneRects(root: LayoutNode): PaneRect[] {
  const rects: PaneRect[] = [];
  function visit(node: LayoutNode, left: number, top: number, right: number, bottom: number): void {
    if (node.kind === "pane") {
      rects.push({ id: node.id, left, top, right, bottom });
      return;
    }
    const x = left + (right - left) * node.ratio;
    const y = top + (bottom - top) * node.ratio;
    visit(
      node.first,
      left,
      top,
      node.axis === "columns" ? x : right,
      node.axis === "rows" ? y : bottom,
    );
    visit(
      node.second,
      node.axis === "columns" ? x : left,
      node.axis === "rows" ? y : top,
      right,
      bottom,
    );
  }
  visit(root, 0, 0, 1, 1);
  return rects;
}

function near(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-9;
}

export function pruneLayout(layout: Layout, keep: (resource: Resource) => boolean): Layout {
  return layout.tabs
    .flatMap((tab) => panes(tab.root))
    .reduce((next, pane) => {
      const { behind, ...alone } = pane;
      const kept = behind && !keep(behind.resource) ? putPane(next, pane.id, alone) : next;
      return keep(pane.resource) ? kept : leavePane(kept, pane.id);
    }, layout);
}

export function serializeLayout(layout: Layout): string {
  return JSON.stringify(layout);
}

/** Invalid stored state never opens an unintended resource. */
export function parseLayout(text: string | null): Layout {
  try {
    const value: unknown = JSON.parse(text ?? "null");
    const used = new Set<string>();
    const object = (one: unknown): one is Record<string, unknown> =>
      one !== null && typeof one === "object" && !Array.isArray(one);
    const nonempty = (one: unknown): one is string => typeof one === "string" && one.length > 0;
    const id = (one: unknown): boolean => {
      if (!nonempty(one) || used.has(one)) return false;
      used.add(one);
      return true;
    };
    const resource = (one: unknown): boolean =>
      object(one) &&
      nonempty(one.machine) &&
      (one.from === undefined || nonempty(one.from)) &&
      (one.fromMachine === undefined || nonempty(one.fromMachine)) &&
      (one.kind === "page"
        ? typeof one.url === "string" &&
          /^https?:/.test(one.url) &&
          (one.title === undefined || typeof one.title === "string") &&
          nonempty(one.id)
        : one.kind === "file" || one.kind === "edit"
          ? nonempty(one.path)
          : (one.kind === "session" || one.kind === "terminal" || one.kind === "draft") &&
            nonempty(one.id));
    const behind = (one: unknown): boolean =>
      object(one) &&
      one.kind === "pane" &&
      id(one.id) &&
      one.behind === undefined &&
      resource(one.resource) &&
      object(one.resource) &&
      one.resource.kind === "session";
    // Bound recursion before walking untrusted local storage.
    const node = (one: unknown, depth: number): boolean => {
      if (depth > 128 || !object(one) || !id(one.id)) return false;
      if (one.kind === "pane")
        return resource(one.resource) && (one.behind === undefined || behind(one.behind));
      return (
        one.kind === "split" &&
        (one.axis === "rows" || one.axis === "columns") &&
        typeof one.ratio === "number" &&
        Number.isFinite(one.ratio) &&
        one.ratio > 0 &&
        one.ratio < 1 &&
        node(one.first, depth + 1) &&
        node(one.second, depth + 1)
      );
    };
    if (!object(value) || value.version !== 1 || !Array.isArray(value.tabs)) return createLayout();
    for (const tab of value.tabs) {
      if (
        !object(tab) ||
        !id(tab.id) ||
        !node(tab.root, 0) ||
        !nonempty(tab.focused) ||
        !panes(tab.root as unknown as LayoutNode).some((pane) => pane.id === tab.focused)
      )
        return createLayout();
    }
    const tabs = value.tabs as LayoutTab[];
    if (
      (tabs.length === 0 ? value.active !== null : !tabs.some((tab) => tab.id === value.active)) ||
      (value.previous !== null &&
        (value.previous === value.active || !tabs.some((tab) => tab.id === value.previous)))
    )
      return createLayout();
    return {
      version: 1,
      tabs,
      active: value.active as string | null,
      previous: value.previous as string | null,
    };
  } catch {
    return createLayout();
  }
}
