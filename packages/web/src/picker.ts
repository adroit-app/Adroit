// What the picker offers, and which of it what is typed finds, the best first.

import type { CloneOffer, RepositoryChoices } from "./folders.ts";
import type { Action } from "./keys.ts";
import { resourceKey } from "./layout.ts";
import { type Folded, folded, type Matched, matchWords, type Target, wordsOf } from "./match.ts";
import { isLocal, pageName, typedPage } from "./page-address.ts";
import type { Session } from "./sessions.ts";
import { homePath, isPath, startsIn } from "./start-folders.ts";
import { terminalName } from "./terminals.ts";
import type { Listed } from "./tree-programs.ts";
import { baseName, sessionName } from "./tree-rows.ts";

/** An environment whose work is offered. */
export interface PickerPlace {
  key: string;
  name: string;
  sessions: readonly Session[];
  /** Its terminals and editors, as the tree lists them. */
  programs: readonly Listed[];
  /** Its folders beside those its sessions work in. */
  folders: readonly string[];
  /** Its user's home folder, once it told it. */
  home: string | null;
}

/** The files of the repository the window shows work in. */
export interface PickerFiles {
  place: string;
  root: string;
  paths: readonly string[];
}

export interface PickerAction {
  action: Action;
  does: string;
  keys?: string;
}

export interface PickerSources {
  /** The environment the window is on first. */
  places: readonly PickerPlace[];
  files?: PickerFiles;
  actions: readonly PickerAction[];
  /** What the window showed, by its resource's key, the latest first. */
  visited: readonly string[];
  /** The key of what it shows now. */
  shown?: string;
}

interface Said {
  key: string;
  title: string;
  /** What is said of it beside its name and place, such as its agent. */
  facts: readonly string[];
  /** Where it is, as it is shown. */
  path: string;
  /** The folder a terminal opens in for it; none where it has none. */
  cwd: string | null;
  /** The key of its environment. */
  place: string;
  waiting: boolean;
}

export type PickerThing = Said &
  (
    | { kind: "session"; id: string }
    | { kind: "program"; program: Listed }
    | { kind: "folder" }
    | { kind: "file"; file: string }
    | { kind: "scratch"; keys?: string }
    | { kind: "action"; action: Action; keys?: string }
    | { kind: "clone"; target: string }
    | { kind: "query"; query: string }
    | { kind: "page"; url: string }
  );

export type PickerRow = PickerThing & { matched: Pick<Matched, "name" | "path"> };

/** Something offered, with what finds and ranks it. */
export interface PickerItem {
  thing: PickerThing;
  target: Target;
  /** How many other things the window showed since; Infinity where it did not. */
  since: number;
  /** When it was started or last worked in. */
  time: number;
  shown: boolean;
  session?: Session;
}

const NOWHERE = { name: [], path: [] } as const;
/** How much worse a file ranks than what matches as well: a repository has a file for most words. */
const FILE_COST = 1.5;

/** The actions that need no place of their own to be chosen from a list. */
export function pickable(action: Action): boolean {
  return !(
    /^(cursor|picker|chat|session\.scratch)/.test(action) ||
    /^(tab\.\d|details\.tab_\d)$/.test(action) ||
    action === "prompt.leave"
  );
}

export function stateOf(session: Session): string {
  if (session.running)
    return session.waiting || (session.state === "idle" && session.ending === "asked")
      ? "waiting"
      : (session.state ?? "idle");
  if (session.released) return "released";
  return !session.state || ["starting", "working", "waiting", "idle"].includes(session.state)
    ? "stopped"
    : session.state;
}

/** What an action does, up to where its sentence goes into detail. */
function brief(does: string): string {
  return does.split(/[,;:]/)[0] ?? does;
}

/** The file `program` edits, if it is an editor. */
function fileOf(program: Listed): string | undefined {
  return program.editing?.path ?? ("path" in program.resource ? program.resource.path : undefined);
}

/** What shows the file at `path`: its preview and Adroit's own editor. */
function fileResources(machine: string, path: string): string[] {
  return (["edit", "file"] as const).map((kind) => resourceKey({ kind, machine, path }));
}

function history({ visited, shown }: Pick<PickerSources, "visited" | "shown">) {
  const since = new Map(visited.map((key, at) => [key, at]));
  return (resources: readonly string[]): Pick<PickerItem, "since" | "shown"> => ({
    since: Math.min(...resources.map((one) => since.get(one) ?? Infinity)),
    shown: shown !== undefined && resources.includes(shown),
  });
}

/** Everything offered but the files. */
export function pickerItems(sources: PickerSources): PickerItem[] {
  const { places } = sources;
  const seen = history(sources);
  const several = places.length > 1;
  const items: PickerItem[] = [];
  const add = (
    thing: PickerThing,
    also: readonly string[],
    more: { resources?: readonly string[]; time?: number; session?: Session } = {},
  ) => {
    items.push({
      thing,
      target: target(thing, also),
      ...seen(more.resources ?? []),
      time: more.time ?? 0,
      ...(more.session ? { session: more.session } : {}),
    });
  };
  places.forEach((place, at) => {
    const where = several ? [place.name] : [];
    for (const session of place.sessions) {
      const waiting = stateOf(session) === "waiting";
      add(
        {
          kind: "session",
          key: `session:${session.id}`,
          id: session.id,
          title: sessionName(session),
          facts: [...(session.code ? [session.code] : []), session.agent, ...where],
          path: homePath(session.cwd, place.home),
          cwd: session.cwd,
          place: place.key,
          waiting,
        },
        [session.code ?? "", session.id, session.agent, ...where],
        {
          resources: [resourceKey({ kind: "session", machine: place.key, id: session.id })],
          time: session.started,
          session,
        },
      );
    }
    for (const program of place.programs) {
      if (!program.running) continue;
      const file = fileOf(program);
      const running = program.editor ?? program.program;
      const facts = [...(running ? [running] : []), ...where];
      add(
        {
          kind: "program",
          key: `program:${resourceKey(program.resource)}`,
          program,
          title: program.editor === undefined ? terminalName(program) : (program.title ?? ""),
          facts,
          path: homePath(file ?? program.cwd ?? "", place.home),
          cwd: program.cwd,
          place: place.key,
          waiting: false,
        },
        facts,
        {
          resources: [
            resourceKey(program.resource),
            ...(file === undefined ? [] : fileResources(place.key, file)),
          ],
        },
      );
    }
    items.push(...folderItems(place, at === 0, where));
  });
  const here = places[0]?.key ?? "";
  const nowhere = { facts: [], path: "", place: here, waiting: false };
  const scratch = sources.actions.find((one) => one.action === "session.scratch");
  add(
    {
      ...nowhere,
      kind: "scratch",
      key: "scratch",
      title: "New scratch session",
      facts: ["Without a project"],
      cwd: "",
      ...(scratch?.keys === undefined ? {} : { keys: scratch.keys }),
    },
    [],
  );
  for (const { action, does, keys } of sources.actions) {
    if (!pickable(action)) continue;
    add(
      {
        ...nowhere,
        kind: "action",
        key: `action:${action}`,
        action,
        title: brief(does),
        facts: [action],
        cwd: null,
        ...(keys === undefined ? {} : { keys }),
      },
      [action, ...action.split(/[._]/)],
    );
  }
  return items;
}

/** The folders of `place`: those its sessions work in, by when they last did, and its others. */
export function folderItems(
  place: Pick<PickerPlace, "key" | "home" | "folders"> & {
    sessions: ReadonlyArray<
      Pick<Session, "cwd" | "workspace" | "worktree" | "started" | "scratch">
    >;
  },
  current = true,
  where: readonly string[] = [],
): PickerItem[] {
  const times = new Map<string, number>();
  for (const { cwd, workspace, worktree, started, scratch } of place.sessions) {
    if (scratch !== undefined) continue;
    for (const folder of [cwd, workspace, worktree])
      if (folder) times.set(folder, Math.max(started, times.get(folder) ?? 0));
  }
  return [...new Set([...times.keys(), ...place.folders])].filter(Boolean).map((folder) => {
    const thing = folderThing(place, folder, current, where);
    return {
      thing,
      target: target(thing, where),
      since: Infinity,
      time: times.get(folder) ?? 0,
      shown: false,
    };
  });
}

function target(thing: PickerThing, also: readonly string[]): Target {
  return {
    name: folded(thing.title),
    path: folded(thing.path),
    also: also.filter(Boolean).map(folded),
  };
}

function folderThing(
  place: Pick<PickerPlace, "key" | "home">,
  folder: string,
  current: boolean,
  facts: readonly string[],
): PickerThing {
  return {
    kind: "folder",
    key: current ? `folder:${folder}` : `folder:${folder}@${place.key}`,
    title: baseName(folder),
    facts,
    path: homePath(folder, place.home),
    cwd: folder,
    place: place.key,
    waiting: false,
  };
}

/** The files offered, which are many: made once for each list of them. */
export function fileItems(
  files: PickerFiles,
  sources: Pick<PickerSources, "visited" | "shown">,
): PickerItem[] {
  const seen = history(sources);
  const none: readonly Folded[] = [];
  return files.paths.map((path) => {
    const file = `${files.root.replace(/\/$/, "")}/${path}`;
    const title = path.slice(path.lastIndexOf("/") + 1);
    return {
      thing: {
        kind: "file",
        key: `file:${file}`,
        file,
        title,
        facts: [],
        path,
        cwd: file.slice(0, file.lastIndexOf("/")) || "/",
        place: files.place,
        waiting: false,
      },
      target: { name: folded(title), path: folded(path), also: none },
      ...seen(fileResources(files.place, file)),
      time: 0,
    };
  });
}

/** What the field holds: words over everything, sessions by state, actions alone, or a path. */
export type PickerQuery =
  | { kind: "words"; words: string[] }
  | { kind: "states"; words: string[]; states: string[] }
  | { kind: "actions"; words: string[] }
  | { kind: "path"; path: string };

export function pickerQuery(typed: string): PickerQuery {
  if (isPath(typed)) return { kind: "path", path: typed.trim() };
  if (typed.trimStart().startsWith(">"))
    return { kind: "actions", words: wordsOf(typed.trimStart().slice(1)) };
  const words = wordsOf(typed);
  const states = words.filter((word) => word.startsWith("@")).map((word) => word.slice(1));
  return states.length > 0
    ? { kind: "states", states, words: words.filter((word) => !word.startsWith("@")) }
    : { kind: "words", words };
}

/** Whether `typed` is the address of what a machine serves itself, which names nothing else. */
function servedPage(typed: string): boolean {
  return isLocal(typedPage(typed) ?? "");
}

/** Whether the repositories of extensions are looked through for `typed`. */
export function repositoryQuery(typed: string): boolean {
  return pickerQuery(typed).kind === "words" && !servedPage(typed);
}

/** Whether `typed` names something its extension alone knows, such as `github:owner/`. */
export function addressed(typed: string): boolean {
  return !servedPage(typed) && /^\s*[a-z][\w.-]*:/i.test(typed);
}

/** The pages `typed` can lead to: one of the web, or one each of `places` may serve to itself. */
export function pageRows(typed: string, places: readonly PickerPlace[]): PickerRow[] {
  const url = typedPage(typed);
  if (url === undefined) return [];
  const local = isLocal(url);
  return (local ? places : places.slice(0, 1)).map((one) => ({
    kind: "page",
    key: `page:${url}@${one.key}`,
    url,
    title: `Open ${pageName(url)}`,
    facts: [local ? `Served on ${one.name}` : "Web page"],
    path: "",
    cwd: null,
    place: one.key,
    waiting: false,
    matched: NOWHERE,
  }));
}

export interface PickerFound {
  rows: PickerRow[];
  /** The row to stand on first: with nothing typed, what the window showed last before this. */
  start: number;
}

/** What `query` finds among `items`, the best first. */
export function pickerRows(
  items: readonly PickerItem[],
  query: PickerQuery,
  offered?: RepositoryChoices,
): PickerFound {
  if (query.kind === "path") return { rows: [], start: 0 };
  const { words } = query;
  if (query.kind === "words" && offered?.handled && words.length > 0)
    return { rows: offeredRows(offered), start: 0 };
  const edited = new Set(
    items.flatMap(({ thing }) => {
      const path = thing.kind === "program" ? fileOf(thing.program) : undefined;
      return path === undefined ? [] : [JSON.stringify([thing.place, path])];
    }),
  );
  const found: { item: PickerItem; matched: Matched; cost: number }[] = [];
  for (const item of items) {
    if (!within(item, query)) continue;
    const { thing } = item;
    // One open in an editor is offered as that.
    if (thing.kind === "file" && edited.has(JSON.stringify([thing.place, thing.file]))) continue;
    const matched = matchWords(words, item.target);
    if (matched)
      found.push({
        item,
        matched,
        cost: matched.cost + (thing.kind === "file" ? FILE_COST : 0),
      });
  }
  const recent = (a: PickerItem, b: PickerItem) =>
    (a.since === b.since ? 0 : a.since - b.since) || b.time - a.time;
  const unasked = words.length === 0;
  found.sort((a, b) =>
    unasked
      ? standing(a.item) - standing(b.item) || recent(a.item, b.item)
      : a.cost - b.cost ||
        recent(a.item, b.item) ||
        a.item.target.name.text.length - b.item.target.name.text.length,
  );
  const last = unasked
    ? found.findIndex(({ item }) => item.since < Infinity && !item.shown && !item.thing.waiting)
    : -1;
  const rows = found.map(({ item, matched }) => ({ ...item.thing, matched }));
  return {
    rows: query.kind === "words" && offered ? [...rows, ...offeredRows(offered)] : rows,
    start: Math.max(0, last),
  };
}

function within(item: PickerItem, query: Exclude<PickerQuery, { kind: "path" }>): boolean {
  const { thing, session } = item;
  if (query.kind === "actions") return thing.kind === "action" || thing.kind === "scratch";
  if (query.kind === "states") {
    if (!session) return false;
    const state = stateOf(session);
    return query.states.every((one) => (one === "running" ? session.running : one === state));
  }
  // With nothing typed, only what is known by the user is offered, not all there is.
  return (
    query.words.length > 0 ||
    (thing.kind !== "action" && (thing.kind !== "file" || item.since < Infinity))
  );
}

/** With nothing typed: what waits, what was shown, other work, and then where to start. */
function standing({ thing, since, shown }: PickerItem): number {
  if (shown) return 2;
  if (thing.waiting) return 0;
  if (since < Infinity) return 1;
  return thing.kind === "scratch" ? 4 : thing.kind === "folder" ? 5 : 3;
}

function offeredRows({ choices }: RepositoryChoices): PickerRow[] {
  const nowhere = { path: "", cwd: null, place: "", waiting: false, matched: NOWHERE };
  return choices.map((choice) =>
    choice.kind === "query"
      ? {
          ...nowhere,
          kind: "query",
          key: `query:${choice.query}`,
          query: choice.query,
          title: choice.title,
          facts: [choice.query],
        }
      : cloneRow(choice, choice.description),
  );
}

function cloneRow({ target, path }: CloneOffer, description?: string): PickerRow {
  return {
    kind: "clone",
    key: `clone:${target}`,
    target,
    title: `Clone ${path}`,
    facts: [description || "Clone with ghq in a terminal"],
    path: "",
    cwd: null,
    place: "",
    waiting: false,
    matched: NOWHERE,
  };
}

/** What a folder holds, as the machine listed it for a path being typed. */
export interface PickerListed {
  folder: string;
  entries: readonly { name: string; directory: boolean }[];
}

/**
 * What the path `typed` leads to on `place`: the folder it ends in, what in
 * `listed` it begins to name, and the known folders under it.
 */
export function pathRows(
  items: readonly PickerItem[],
  typed: string,
  place: Pick<PickerPlace, "key" | "home">,
  listed?: PickerListed,
): PickerRow[] {
  const rows = new Map<string, PickerRow>();
  const add = (thing: PickerThing) => {
    if (!rows.has(thing.key)) rows.set(thing.key, { ...thing, matched: NOWHERE });
  };
  const wanted = startsIn(typed, place.home).toLowerCase();
  if (listed) {
    const base = listed.folder === "/" ? "" : listed.folder;
    const whole = typed.endsWith("/") || typed === "~";
    const prefix = whole ? "" : wanted.slice(wanted.lastIndexOf("/") + 1);
    if (whole) add(folderThing(place, listed.folder, true, []));
    const named = listed.entries.filter(
      ({ name }) =>
        name.toLowerCase().startsWith(prefix) && (prefix.startsWith(".") || !name.startsWith(".")),
    );
    named.sort(
      (a, b) =>
        Number(b.name.toLowerCase() === prefix) - Number(a.name.toLowerCase() === prefix) ||
        Number(b.directory) - Number(a.directory),
    );
    for (const { name, directory } of named) {
      const path = `${base}/${name}`;
      if (directory) add(folderThing(place, path, true, []));
      else
        add({
          kind: "file",
          key: `file:${path}`,
          file: path,
          title: name,
          facts: [],
          path: homePath(path, place.home),
          cwd: listed.folder,
          place: place.key,
          waiting: false,
        });
    }
  }
  for (const { thing } of items)
    if (
      thing.kind === "folder" &&
      thing.place === place.key &&
      thing.cwd?.toLowerCase().startsWith(wanted)
    )
      add(thing);
  return [...rows.values()];
}
