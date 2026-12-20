// The keys help: every binding, area by area, the area the focus is in
// first, as Adroit's keys help lists them.

import { type Area, type Bound, boundKeys } from "./keys.ts";
import { PLACES, type Place, placeHint, placeTitle } from "./keys-model.ts";

export interface HelpRow {
  action: Bound["action"];
  does: string;
  /** Every key sequence that runs the action here, in the order bound. */
  keys: string[];
  /** The last key of a run of numbered actions told in this one row, from `keys`. */
  through?: string;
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
      {
        place,
        title: placeTitle(place),
        hint: placeHint(place),
        here: place === here,
        rows: folded(rows),
      },
    ];
  });
}

// Actions numbered from 1 to 9, and what the nine do together.
const NUMBERED = [
  { prefix: "tab.", does: "Show tab 1 to 9" },
  { prefix: "details.tab_", does: "Show the details' tab 1 to 9" },
];

/** `rows` with each whole run of numbered actions, bound to the digits after the same keys, in one row. */
function folded(rows: readonly HelpRow[]): HelpRow[] {
  return NUMBERED.reduce<HelpRow[]>(
    (kept, { prefix, does }) => {
      const run = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) =>
        kept.find((row) => row.action === `${prefix}${n}`),
      );
      const first = run[0];
      const before = first?.keys[0]?.slice(0, -1);
      const whole = run.every(
        (row, at) => row?.keys.length === 1 && row.keys[0] === `${before}${at + 1}` && !row.changed,
      );
      if (first === undefined || !whole) return kept;
      return kept.flatMap((row) => {
        if (row === first) return [{ ...row, does, through: `${before}9` }];
        return run.includes(row) ? [] : [row];
      });
    },
    [...rows],
  );
}

export interface HelpTopic {
  title?: string;
  rows: HelpRow[];
}

// What the actions named so act on; every other one acts on the window.
const TOPICS: Readonly<Record<string, string>> = {
  session: "Sessions and terminals",
  terminal: "Sessions and terminals",
  program: "Sessions and terminals",
  tab: "Tabs",
  pane: "Panes",
};

/** The rows of `group` by what they act on where it holds everywhere, and in one part elsewhere. */
export function helpTopics(group: HelpGroup): HelpTopic[] {
  if (group.place !== "global") return [{ rows: group.rows }];
  const topicOf = (row: HelpRow) => TOPICS[row.action.split(".")[0] ?? ""] ?? "Window";
  return ["Window", ...new Set(Object.values(TOPICS))].flatMap((title) => {
    const rows = group.rows.filter((row) => topicOf(row) === title);
    return rows.length === 0 ? [] : [{ title, rows }];
  });
}
