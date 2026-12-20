// Editing a details panel's layout: its tabs, and the components placed in a
// tab or in the foot. Each edit gives a new layout and leaves its argument
// as it was.

import type { IconName } from "./icons.ts";
import type { PanelComponent, PanelLayout, PanelTab, Placed } from "./panel.ts";
import { metersOf, place, shownMeters } from "./panel.ts";

/** A tab, by its place, or the foot. */
export type Slot = number | "foot";

/** What is dragged: a component from the list, or one placed. */
export type Drag = { component: PanelComponent } | { slot: Slot; at: number };

/** Where a drag would put it: before what is at `at`, beside the one before it or under it. */
export interface Target {
  slot: Slot;
  at: number;
  beside: boolean;
}

export function slotComponents(layout: PanelLayout, slot: Slot): readonly Placed[] | undefined {
  return slot === "foot" ? layout.foot : layout.tabs[slot]?.components;
}

function withSlot(
  layout: PanelLayout,
  slot: Slot,
  change: (list: Placed[]) => Placed[],
): PanelLayout {
  if (slot === "foot") return { ...layout, foot: change([...layout.foot]) };
  const tab = layout.tabs[slot];
  if (tab === undefined) return layout;
  const tabs = [...layout.tabs];
  tabs[slot] = { ...tab, components: change([...tab.components]) };
  return { ...layout, tabs };
}

/** `list` with the item at `at` moved `by` places along, stopping at either end. */
function shifted<T>(list: readonly T[], at: number, by: number): T[] {
  const out = [...list];
  const to = Math.max(0, Math.min(out.length - 1, at + by));
  const [moving] = out.splice(at, 1);
  if (moving === undefined) return [...list];
  out.splice(to, 0, moving);
  return out;
}

/** `list` without what is at `at`, which it gives; one beside it then starts its line. */
function take(list: Placed[], at: number): Placed | undefined {
  const [taken] = list.splice(at, 1);
  const next = list[at];
  if (taken !== undefined && !taken.beside && next !== undefined)
    list[at] = { ...next, beside: false };
  return taken;
}

let lastId = -1;

export function addTab(layout: PanelLayout, title = "New tab"): PanelLayout {
  // Not the next after the highest: a tab removed just before would give its
  // id to this one, which a window yet to take the layout up would mistake for it.
  const id = Math.max(Date.now(), lastId + 1, ...layout.tabs.map((tab) => tab.id + 1));
  lastId = id;
  return { ...layout, tabs: [...layout.tabs, { id, title, icon: null, components: [] }] };
}

/** `layout` without the tab at `at`, unless it is the only one. */
export function removeTab(layout: PanelLayout, at: number): PanelLayout {
  if (layout.tabs.length <= 1 || layout.tabs[at] === undefined) return layout;
  return { ...layout, tabs: layout.tabs.filter((_, index) => index !== at) };
}

export function moveTab(layout: PanelLayout, at: number, by: number): PanelLayout {
  if (layout.tabs[at] === undefined) return layout;
  return { ...layout, tabs: shifted(layout.tabs, at, by) };
}

export function changeTab(
  layout: PanelLayout,
  at: number,
  change: { title?: string; icon?: IconName | null },
): PanelLayout {
  const tab = layout.tabs[at];
  if (tab === undefined) return layout;
  const tabs: PanelTab[] = [...layout.tabs];
  tabs[at] = { ...tab, ...change };
  return { ...layout, tabs };
}

export function removeComponent(layout: PanelLayout, slot: Slot, at: number): PanelLayout {
  return withSlot(layout, slot, (list) => {
    take(list, at);
    return list;
  });
}

export function shiftComponent(
  layout: PanelLayout,
  slot: Slot,
  at: number,
  by: number,
): PanelLayout {
  const list = slotComponents(layout, slot);
  if (list?.[at] === undefined) return layout;
  return withSlot(layout, slot, (all) => {
    const out = shifted(all, at, by);
    return out.map((one, index) => (index === 0 ? { ...one, beside: false } : one));
  });
}

/** The one at `at` beside the one before it, or on a line of its own; the first is always the latter. */
export function setBeside(layout: PanelLayout, slot: Slot, at: number, on: boolean): PanelLayout {
  const one = slotComponents(layout, slot)?.[at];
  if (one === undefined || one.beside === (on && at > 0)) return layout;
  return withSlot(layout, slot, (list) => {
    list[at] = { ...one, beside: on && at > 0 };
    return list;
  });
}

export function setFolded(layout: PanelLayout, slot: Slot, at: number, on: boolean): PanelLayout {
  const one = slotComponents(layout, slot)?.[at];
  if (one === undefined) return layout;
  return withSlot(layout, slot, (list) => {
    list[at] = { ...one, folded: on };
    return list;
  });
}

/** `layout` with the meter `id` of the one at `at` drawn or not; the last one drawn stays. */
export function setShown(
  layout: PanelLayout,
  slot: Slot,
  at: number,
  id: string,
  on: boolean,
): PanelLayout {
  const one = slotComponents(layout, slot)?.[at];
  if (one === undefined) return layout;
  const was = shownMeters(one);
  const shows = metersOf(one.component)
    .map((meter) => meter.id)
    .filter((meter) => (meter === id ? on : was.includes(meter)));
  if (shows.length === 0) return layout;
  return withSlot(layout, slot, (list) => {
    list[at] = { ...one, shows };
    return list;
  });
}

export interface Place {
  slot: Slot;
  at: number;
}

/** Everywhere `component` is placed, the tabs in order and then the foot. */
export function placesOf(layout: PanelLayout, component: PanelComponent): Place[] {
  return [...layout.tabs.keys(), "foot" as const].flatMap((slot) => {
    const at = slotComponents(layout, slot)?.findIndex((one) => one.component === component) ?? -1;
    return at < 0 ? [] : [{ slot, at }];
  });
}

/**
 * Which of `places` to go to: the one after `chosen` when that is among them,
 * else the one on the tab shown, else the first.
 */
export function placeAfter(
  places: readonly Place[],
  chosen: Place | undefined,
  tab: number,
): Place | undefined {
  const at = places.findIndex((one) => one.slot === chosen?.slot && one.at === chosen.at);
  if (at >= 0) return places[(at + 1) % places.length];
  return places.find((one) => one.slot === tab) ?? places[0];
}

/**
 * `layout` with what `drag` holds put where `target` says, and where it now
 * is. A component from the list is placed there besides wherever else it is,
 * and one placed is moved with how it shows. Neither puts a component twice
 * in one tab: the one already there is moved, or gives way.
 */
export function dropped(
  layout: PanelLayout,
  drag: Drag,
  target: Target,
): { layout: PanelLayout; chosen: Place } {
  const aimed = slotComponents(layout, target.slot);
  const holding = (component: PanelComponent) => {
    const at = aimed?.findIndex((one) => one.component === component) ?? -1;
    return at < 0 ? undefined : { slot: target.slot, at };
  };
  const from = "component" in drag ? holding(drag.component) : drag;
  if (aimed === undefined) return { layout, chosen: from ?? target };
  if (from?.slot === target.slot && target.beside && target.at === from.at + 1)
    return { layout, chosen: from };
  const moving =
    from === undefined
      ? "component" in drag
        ? place(drag.component)
        : undefined
      : slotComponents(layout, from.slot)?.[from.at];
  if (moving === undefined) return { layout, chosen: from ?? target };
  const leaving = [from, holding(moving.component)].filter((one) => one !== undefined);
  let taken = layout;
  let at = Math.min(target.at, aimed.length);
  for (const [index, one] of leaving.entries()) {
    if (leaving.findIndex((each) => each.slot === one.slot) !== index) continue;
    taken = withSlot(taken, one.slot, (list) => {
      take(list, one.at);
      return list;
    });
    if (one.slot === target.slot && one.at < at) at--;
  }
  const put = withSlot(taken, target.slot, (list) => {
    list.splice(at, 0, { ...moving, beside: false });
    return list;
  });
  return {
    layout: setBeside(put, target.slot, at, target.beside),
    chosen: { slot: target.slot, at },
  };
}

/** `list` in lines: each component with those beside it, by their places in `list`. */
export function lines<T extends { beside: boolean }>(
  list: readonly T[],
): { placed: T; at: number }[][] {
  const out: { placed: T; at: number }[][] = [];
  for (const [at, placed] of list.entries()) {
    const last = out[out.length - 1];
    if (placed.beside && last !== undefined) last.push({ placed, at });
    else out.push([{ placed, at }]);
  }
  return out;
}

/**
 * Where a component dragged over the one at `at` of `slot`, drawn in `box`,
 * would go with the pointer at (`x`, `y`): on its right side, beside it;
 * otherwise above or below it, by the half the pointer is in.
 */
export function zoneAt(
  box: { left: number; top: number; width: number; height: number },
  x: number,
  y: number,
  slot: Slot,
  at: number,
): Target {
  if (x > box.left + box.width * 0.7) return { slot, at: at + 1, beside: true };
  return y < box.top + box.height / 2
    ? { slot, at, beside: false }
    : { slot, at: at + 1, beside: false };
}
