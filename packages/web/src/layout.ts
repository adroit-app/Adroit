// Resource references have no mounted view or process lifetime attached to them.
export type Resource =
  | {
      readonly kind: "session" | "terminal" | "draft";
      readonly machine: string;
      readonly id: string;
    }
  | { readonly kind: "file"; readonly machine: string; readonly path: string };
export interface PaneNode {
  readonly kind: "pane";
  readonly id: string;
  readonly resource: Resource;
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
    resource.kind === "file" ? resource.path : resource.id,
  ]);
}

function ids(node: LayoutNode): string[] {
  return node.kind === "pane" ? [node.id] : [node.id, ...ids(node.first), ...ids(node.second)];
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

export function openResource(
  layout: Layout,
  resource: Resource,
  next: { tab: string; pane: string },
  force = false,
): Layout {
  if (!force) {
    const active = activeTab(layout);
    const ordered = [...(active ? [active] : []), ...layout.tabs.filter((tab) => tab !== active)];
    for (const tab of ordered) {
      const listed = panes(tab.root);
      const focused = listed.find((pane) => pane.id === tab.focused);
      const found =
        focused && resourceKey(focused.resource) === resourceKey(resource)
          ? focused
          : listed.find((pane) => resourceKey(pane.resource) === resourceKey(resource));
      if (found) return focusPane(layout, found.id);
    }
  }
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

export function exchangePanes(layout: Layout, firstId: string, secondId: string): Layout {
  const all = layout.tabs.flatMap((tab) => panes(tab.root));
  const first = all.find((pane) => pane.id === firstId);
  const second = all.find((pane) => pane.id === secondId);
  if (!first || !second || first === second) return layout;
  return {
    ...layout,
    tabs: layout.tabs.map((tab) => ({
      ...tab,
      root: mapNode(
        mapNode(tab.root, firstId, (node) => ({ ...node, resource: second.resource })),
        secondId,
        (node) => ({ ...node, resource: first.resource }),
      ),
    })),
  };
}

export function equalize(layout: Layout): Layout {
  function balanced(node: LayoutNode): LayoutNode {
    return node.kind === "pane"
      ? node
      : { ...node, ratio: 0.5, first: balanced(node.first), second: balanced(node.second) };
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

export function pruneLayout(layout: Layout, keep: (resource: Resource) => boolean): Layout {
  const removed = layout.tabs
    .flatMap((tab) => panes(tab.root))
    .filter((pane) => !keep(pane.resource));
  return removed.reduce((next, pane) => closePane(next, pane.id), layout);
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
      (one.kind === "file"
        ? nonempty(one.path)
        : (one.kind === "session" || one.kind === "terminal" || one.kind === "draft") &&
          nonempty(one.id));
    // Bound recursion before walking untrusted local storage.
    const node = (one: unknown, depth: number): boolean => {
      if (depth > 128 || !object(one) || !id(one.id)) return false;
      if (one.kind === "pane") return resource(one.resource);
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
