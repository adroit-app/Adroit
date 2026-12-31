// Whether the sidebar shows the work as a tree or the sessions as a list,
// kept by this browser or app so that it opens again as it was.

import type { DeviceStorage } from "./device.ts";

const KEY = "adroit.tree-view";

/** The tree of the work, or the sessions as a list. */
export type TreeView = "tree" | "list";

/** The view kept; the tree when none readable is. */
export function keptView(storage: DeviceStorage): TreeView {
  return storage.getItem(KEY) === "list" ? "list" : "tree";
}

export function keepView(storage: DeviceStorage, view: TreeView): void {
  storage.setItem(KEY, view);
}
