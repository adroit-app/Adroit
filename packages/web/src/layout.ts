// Resource references have no mounted view or process lifetime attached to them.
export type Resource =
  | { readonly kind: "session" | "terminal" | "draft"; readonly machine: string; readonly id: string }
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
  return JSON.stringify([resource.machine, resource.kind, resource.kind === "file" ? resource.path : resource.id]);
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
  return { ...layout, active: tab.id,
    previous: tab.id === layout.active ? layout.previous : layout.active,
    tabs: layout.tabs.map((one) => one.id === tab.id ? { ...one, focused: id } : one) };
}

export function openResource(layout: Layout, resource: Resource,
  next: { tab: string; pane: string }, force = false): Layout {
  if (!force) {
    const active = activeTab(layout);
    const ordered = [...(active ? [active] : []), ...layout.tabs.filter((tab) => tab !== active)];
    for (const tab of ordered) {
      const listed = panes(tab.root);
      const focused = listed.find((pane) => pane.id === tab.focused);
      const found = focused && resourceKey(focused.resource) === resourceKey(resource) ? focused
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

function mapNode(node: LayoutNode, id: string, change: (node: LayoutNode) => LayoutNode): LayoutNode {
  if (node.id === id) return change(node);
  if (node.kind === "pane") return node;
  const first = mapNode(node.first, id, change);
  const second = mapNode(node.second, id, change);
  return first === node.first && second === node.second ? node : { ...node, first, second };
}

export function splitPane(layout: Layout, id: string, axis: SplitNode["axis"],
  next: { split: string; pane: string }, resource?: Resource): Layout {
  const tab = layout.tabs.find((tab) => panes(tab.root).some((pane) => pane.id === id));
  if (!tab) return layout;
  fresh(layout, next.split, next.pane);
  const root = mapNode(tab.root, id, (node) => {
    if (node.kind !== "pane") return node;
    return { kind: "split", id: next.split, axis, ratio: 0.5, first: node,
      second: { kind: "pane", id: next.pane, resource: resource ?? node.resource } };
  });
  return focusPane({ ...layout, tabs: layout.tabs.map((one) => one === tab ? { ...one, root } : one) }, next.pane);
}

export function resizeSplit(layout: Layout, id: string, ratio: number): Layout {
  if (!Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) return layout;
  let changed = false;
  const tabs = layout.tabs.map((tab) => {
    const root = mapNode(tab.root, id, (node) => node.kind === "split" && node.ratio !== ratio ? { ...node, ratio } : node);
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
  return { node: first.node === node.first && second.node === node.second ? node
    : { ...node, first: first.node, second: second.node }, neighbor: first.neighbor ?? second.neighbor };
}

export function closePane(layout: Layout, id: string): Layout {
  const tab = layout.tabs.find((tab) => panes(tab.root).some((pane) => pane.id === id));
  if (!tab) return layout;
  const removed = withoutPane(tab.root, id);
  if (!removed.node) {
    const tabs = layout.tabs.filter((one) => one !== tab);
    if (tabs.length === 0) return createLayout();
    const active = layout.active !== tab.id ? layout.active
      : tabs.find((one) => one.id === layout.previous)?.id
        ?? tabs[Math.min(layout.tabs.indexOf(tab), tabs.length - 1)]!.id;
    const previous = layout.previous !== active && tabs.some((one) => one.id === layout.previous) ? layout.previous : null;
    return { ...layout, tabs, active, previous };
  }
  const root = removed.node;
  const focused = tab.focused === id ? removed.neighbor ?? panes(root)[0]!.id : tab.focused;
  return { ...layout, tabs: layout.tabs.map((one) => one === tab ? { ...one, root, focused } : one) };
}
