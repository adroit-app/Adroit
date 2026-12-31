// The bindings as Settings edits them: a keys.toml's changes over Adroit's
// own, told action by action or area by area, and changed without touching
// what is in force until the file is kept.

import {
  ACTIONS,
  type Action,
  AREA_NAMES,
  type Area,
  does,
  type KeyFile,
  ownBindings,
  sequence,
} from "./keys.ts";

/** Where bindings hold: everywhere, or an area. */
export type Place = "global" | Area;

export const PLACES: readonly Place[] = ["global", ...AREA_NAMES];

export const EMPTY: KeyFile = { global: {}, areas: {} };

type Changes = Readonly<Record<string, Action | "none">>;

function changesIn(file: KeyFile, place: Place): Changes {
  return (place === "global" ? file.global : file.areas[place]) ?? {};
}

function withChanges(file: KeyFile, place: Place, changes: Changes): KeyFile {
  return place === "global"
    ? { ...file, global: changes }
    : { ...file, areas: { ...file.areas, [place]: changes } };
}

function effective(file: KeyFile, place: Place): Changes {
  return { ...ownBindings(place), ...changesIn(file, place) };
}

/** The action Adroit binds `keys` to in `place`. */
export function defaultOf(place: Place, keys: string): Action | undefined {
  const own = ownBindings(place);
  return Object.hasOwn(own, keys) ? own[keys] : undefined;
}

function runs(file: KeyFile, place: Place, keys: string): Action | undefined {
  const bound = effective(file, place);
  const action = Object.hasOwn(bound, keys) ? bound[keys] : undefined;
  return action === "none" ? undefined : action;
}

/** `keys` typed by hand as a binding matches them; empty when none are. */
export function normalKeys(typed: string): string {
  const keys = typed.trim().split(/\s+/).filter(Boolean).join(" ");
  return keys === "" ? "" : sequence(keys);
}

const MODIFIER_NAMES = new Set(["Mod", "Cmd", "Ctrl", "Alt", "Shift"]);
const NAMED_KEYS = new Set([
  "Enter",
  "Escape",
  "Tab",
  "Backspace",
  "Delete",
  "Insert",
  "Space",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
]);

function chordParts(chord: string): { mods: string[]; key: string } {
  // `+` is a key of its own, as in `Mod++`.
  if (chord.length > 1 && chord.endsWith("++"))
    return { mods: chord.slice(0, -2).split("+"), key: "+" };
  const at = chord.lastIndexOf("+");
  return at <= 0
    ? { mods: [], key: chord }
    : { mods: chord.slice(0, at).split("+"), key: chord.slice(at + 1) };
}

function knownChord(chord: string): boolean {
  const { mods, key } = chordParts(chord);
  if (!mods.every((mod) => MODIFIER_NAMES.has(mod)) || new Set(mods).size !== mods.length)
    return false;
  return [...key].length === 1 || NAMED_KEYS.has(key) || /^F([1-9]|1[0-9]|2[0-4])$/.test(key);
}

/** What is wrong with `keys` as a binding, if anything. */
export function keyProblem(keys: string): string | undefined {
  const unknown = keys.split(" ").find((chord) => !knownChord(chord));
  return unknown === undefined ? undefined : `${unknown} is not a key Adroit knows`;
}

/**
 * Whether `keys` begin with a key held with no Ctrl, Alt or Command, other
 * than a function key: bound everywhere, such keys are taken from the tree
 * and the terminals, where they move and type.
 */
export function typesText(keys: string): boolean {
  const { mods, key } = chordParts(keys.split(" ")[0] ?? "");
  return mods.every((mod) => mod === "Shift") && !/^F\d+$/.test(key);
}

/** Keys bound to an action, and where. */
export interface Bound {
  keys: string;
  places: Place[];
}

/** One action and the keys that run it. */
export interface ActionKeys {
  action: Action;
  does: string;
  /** Where it works: where Adroit or the file binds it, or everywhere when neither does. */
  places: Place[];
  keys: Bound[];
  /** Whether its keys are other than Adroit's own. */
  changed: boolean;
}

export interface Section {
  title: string;
  actions: ActionKeys[];
}

// A name ending in `.` takes every action it begins; any other only itself,
// before any heading's prefix.
const SECTIONS: readonly (readonly [string, readonly string[]])[] = [
  ["Sessions", ["session.", "terminal.", "program.", "editor.", "picker."]],
  ["Tree", ["cursor.", "tree.filter", "tree.view"]],
  ["Files", ["file.", "directory."]],
  ["Tabs", ["tab."]],
  [
    "Application",
    [
      "settings.",
      "about.",
      "keys.",
      "zoom.",
      "server.",
      "terminal_host.",
      "tree.toggle",
      "details.toggle",
    ],
  ],
  ["Panes", ["pane."]],
  ["Prompt", ["prompt.", "chat."]],
  ["Details", ["details."]],
];

function sectionOf(action: Action): number {
  const named = SECTIONS.findIndex(([, names]) => names.includes(action));
  if (named >= 0) return named;
  const prefixed = SECTIONS.findIndex(([, names]) =>
    names.some((name) => name.endsWith(".") && action.startsWith(name)),
  );
  return prefixed >= 0 ? prefixed : SECTIONS.length - 1;
}

type Listed = { place: Place; keys: string; action: Action }[];

function listedAll(file: KeyFile | undefined): Listed {
  return PLACES.flatMap((place) =>
    Object.entries(file === undefined ? ownBindings(place) : effective(file, place)).flatMap(
      ([keys, action]) => (action === "none" ? [] : [{ place, keys, action }]),
    ),
  );
}

function actionKeys(action: Action, now: Listed, shipped: Listed): ActionKeys {
  const bound = now.filter((one) => one.action === action);
  const own = shipped.filter((one) => one.action === action);
  const places = PLACES.filter((place) => [...bound, ...own].some((one) => one.place === place));
  const keys: Bound[] = [];
  for (const one of bound) {
    const same = keys.find((it) => it.keys === one.keys);
    if (same) same.places.push(one.place);
    else keys.push({ keys: one.keys, places: [one.place] });
  }
  const told = (listed: Listed) =>
    listed
      .map((one) => `${one.place}\n${one.keys}`)
      .sort()
      .join("\0");
  return {
    action,
    does: does(action),
    places: places.length === 0 ? ["global"] : places,
    keys,
    changed: told(bound) !== told(own),
  };
}

/** Every action, heading by heading, with the keys `file` leaves bound to it. */
export function sections(file: KeyFile): Section[] {
  const now = listedAll(file);
  const shipped = listedAll(undefined);
  const out: Section[] = SECTIONS.map(([title]) => ({ title, actions: [] }));
  for (const action of ACTIONS)
    out[sectionOf(action)]?.actions.push(actionKeys(action, now, shipped));
  return out;
}

/** Whether `bound` runs the action of `item` in every place it works in. */
export function everywhere(item: ActionKeys, bound: Bound): boolean {
  return (
    bound.places.includes("global") || item.places.every((place) => bound.places.includes(place))
  );
}

/** A binding in force in a place, and what Adroit binds its keys to there. */
export interface Listing {
  keys: string;
  action: Action;
  was?: Action;
}

/** What each key does in `place`, Adroit's and the file's. */
export function listedIn(file: KeyFile, place: Place): Listing[] {
  return Object.entries(effective(file, place)).flatMap(([keys, action]) => {
    if (action === "none") return [];
    const was = defaultOf(place, keys);
    return [was === undefined ? { keys, action } : { keys, action, was }];
  });
}

/** Adroit's keys the file took away in `place`, with what they did. */
export function removedIn(file: KeyFile, place: Place): { keys: string; action: Action }[] {
  return Object.entries(changesIn(file, place)).flatMap(([keys, action]) => {
    const was = action === "none" ? defaultOf(place, keys) : undefined;
    return was === undefined ? [] : [{ keys, action: was }];
  });
}

function bind(file: KeyFile, place: Place, keys: string, action: Action | "none"): KeyFile {
  return withChanges(file, place, { ...changesIn(file, place), [keys]: action });
}

/** `file` without its own binding of `keys` in `place`, Adroit's in force again. */
export function resetIn(file: KeyFile, place: Place, keys: string): KeyFile {
  const changes = changesIn(file, place);
  if (!Object.hasOwn(changes, keys)) return file;
  const { [keys]: _, ...rest } = changes;
  return withChanges(file, place, rest);
}

/** `file` with `keys` running nothing in `place`. */
export function unbind(file: KeyFile, place: Place, keys: string): KeyFile {
  return defaultOf(place, keys) === undefined
    ? resetIn(file, place, keys)
    : bind(file, place, keys, "none");
}

/**
 * `file` with the binding of `was` in `place`, or a new one, made `keys`
 * running `action`; a binding Adroit makes anyway is left to it.
 */
export function rebind(
  file: KeyFile,
  place: Place,
  was: string | undefined,
  keys: string,
  action: Action,
): KeyFile {
  const cleared = was !== undefined && was !== keys ? unbind(file, place, was) : file;
  return defaultOf(place, keys) === action
    ? resetIn(cleared, place, keys)
    : bind(cleared, place, keys, action);
}

/** `file` with `keys` running `action` in each of `places`. */
export function addFor(
  file: KeyFile,
  action: Action,
  keys: string,
  places: readonly Place[],
): KeyFile {
  return places.reduce((out, place) => rebind(out, place, undefined, keys, action), file);
}

/** `file` with `keys` no longer running `action` in any of `places`. */
export function removeFor(
  file: KeyFile,
  action: Action,
  keys: string,
  places: readonly Place[],
): KeyFile {
  return places.reduce(
    (out, place) => (runs(out, place, keys) === action ? unbind(out, place, keys) : out),
    file,
  );
}

/** `file` with `old` taken from `action` and `now` given to it. */
export function replaceFor(file: KeyFile, action: Action, old: Bound, now: Bound): KeyFile {
  return addFor(removeFor(file, action, old.keys, old.places), action, now.keys, now.places);
}

/** `file` with `action` run by Adroit's own keys again. */
export function resetAction(file: KeyFile, action: Action): KeyFile {
  let out = file;
  for (const place of PLACES) {
    for (const [keys, bound] of Object.entries(changesIn(out, place)))
      if (bound === action || defaultOf(place, keys) === action) out = resetIn(out, place, keys);
  }
  return out;
}

const TITLES: Readonly<Record<Place, string>> = {
  global: "Global",
  tree: "Tree",
  content: "Content",
  details: "Details",
  files: "Files",
  prompt: "Prompt",
  editor: "Editor",
  terminal: "Terminal",
};

const HINTS: Readonly<Record<Place, string>> = {
  global:
    "Everywhere, after the area's own bindings; while writing, only keys held with Ctrl or Command, and F1.",
  tree: "The tree of sessions, directories and terminals.",
  content: "What the window shows: a session, a file, Settings.",
  details: "The panel on the right.",
  files: "A directory's files and directories in the details, before the details' bindings.",
  prompt: "A prompt or another text being written.",
  editor: "A file written in Monaco.",
  terminal: "A terminal, before it takes the key.",
};

export function placeTitle(place: Place): string {
  return TITLES[place];
}

export function placeHint(place: Place): string {
  return HINTS[place];
}

function chords(keys: string): string[] {
  return keys.split(" ");
}

/**
 * What else `keys` would run into in `place`: a binding of the same keys,
 * one they begin or that begins them, and a global one of the same keys the
 * place's own wins over; neither `except`, the binding they change, nor keys
 * taken away.
 */
export function clashes(file: KeyFile, place: Place, keys: string, except?: string): string[] {
  const typed = chords(keys);
  const out: string[] = [];
  for (const at of place === "global" ? (["global"] as const) : ([place, "global"] as const)) {
    for (const [bound, action] of Object.entries(effective(file, at))) {
      if (action === "none" || (at === place && bound === except)) continue;
      const theirs = chords(bound);
      const shared = Math.min(theirs.length, typed.length);
      if (!theirs.slice(0, shared).every((chord, i) => chord === typed[i])) continue;
      if (at === place) out.push(`${bound} is ${action}`);
      else if (theirs.length === typed.length)
        out.push(`${bound} is ${action} everywhere; this one wins in ${placeTitle(place)}`);
    }
  }
  return out;
}

/**
 * What else `keys` run into in each of `places`, the place named when there
 * are several, leaving out `action` itself and `old`, the keys they change.
 */
export function clashesFor(
  file: KeyFile,
  action: Action,
  keys: string,
  places: readonly Place[],
  old?: Bound,
): string[] {
  return places.flatMap((place) => {
    const except = old?.places.includes(place) ? old.keys : undefined;
    const named = places.length > 1 ? `${placeTitle(place)}: ` : "";
    return clashes(file, place, keys, except)
      .filter((clash) => !clash.endsWith(` is ${action}`))
      .map((clash) => `${named}${clash}`);
  });
}
