// The parts of every workspace the user put away from the tree, kept by this
// browser or app so that they stay away once it opens again.

import type { DeviceStorage } from "./device.ts";
import { PARTS, type Part } from "./tree-rows.ts";

const KEY = "adroit.tree-hidden";

/** The parts kept hidden; none when nothing readable is kept. */
export function keptHidden(storage: DeviceStorage): Set<Part> {
  try {
    const kept: unknown = JSON.parse(storage.getItem(KEY) ?? "[]");
    return new Set(Array.isArray(kept) ? PARTS.filter((part) => kept.includes(part)) : []);
  } catch {
    return new Set();
  }
}

export function keepHidden(storage: DeviceStorage, hidden: ReadonlySet<Part>): void {
  storage.setItem(KEY, JSON.stringify([...hidden]));
}
