// The keys help: every binding, area by area, the area the focus is in
// first, as Adroit's keys help lists them.

import { type Area, type Bound, boundKeys } from "./keys.ts";
import { PLACES, type Place, placeHint, placeTitle } from "./keys-model.ts";

export interface HelpRow {
  action: Bound["action"];
  does: string;
  /** Every key sequence that runs the action here, in the order bound. */
  keys: string[];
  changed?: true;
}

export interface HelpGroup {
  place: Place;
  title: string;
  hint: string;
  /** Whether the focus is in this area. */
  here: boolean;
  rows: HelpRow[];
}

/** `bindings` by area, `here` first, then everywhere, then the other areas; empty areas left out. */
export function helpGroups(
  bindings: readonly Bound[] = boundKeys(),
  here: Area | undefined = undefined,
): HelpGroup[] {
  const order = [
    ...(here === undefined ? [] : [here]),
    ...PLACES.filter((place) => place !== here),
  ];
  return order.flatMap((place) => {
    const rows: HelpRow[] = [];
    for (const one of bindings) {
      if (one.area !== place) continue;
      let row = rows.find((kept) => kept.action === one.action);
      if (row) row.keys.push(one.keys);
      else {
        row = { action: one.action, does: one.does, keys: [one.keys] };
        rows.push(row);
      }
      if (one.changed) row.changed = true;
    }
    if (rows.length === 0) return [];
    return [
      { place, title: placeTitle(place), hint: placeHint(place), here: place === here, rows },
    ];
  });
}
