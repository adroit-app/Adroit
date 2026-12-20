// How this browser lays out a session's details panel: its tabs, each named,
// with an icon or none, holding the components it shows, and a foot shown
// under every tab.

import { type IconName, isIconName } from "./icons.ts";
import { extensionTitle, inWords } from "./settings-nav.ts";

export const PANEL_COMPONENTS = [
  "status",
  "tasks",
  "changed",
  "activity",
  "running",
  "prompts",
  "links",
  "images",
  "files",
  "changes",
  "timeline",
  "messages",
  "usage",
  "machine",
] as const;

export type CoreComponent = (typeof PANEL_COMPONENTS)[number];

/** A section an extension adds about a session's worktree, by the extension's id and its own. */
export type SectionComponent = `extension:${string}/${string}`;

export type PanelComponent = CoreComponent | SectionComponent;

const SECTION = /^extension:([^/]+)\/(.+)$/;

/** The extension and the section `component` names; none for one of Adroit's own. */
export function sectionOf(component: string): { extension: string; id: string } | undefined {
  const [, extension, id] = SECTION.exec(component) ?? [];
  return extension === undefined || id === undefined ? undefined : { extension, id };
}

export function sectionComponent(extension: string, id: string): SectionComponent {
  return `extension:${extension}/${id}`;
}

/** The groups the editor lists components under, in its order. */
export const COMPONENT_KINDS = ["Session", "Conversation", "Code", "Between sessions"] as const;

export interface ComponentInfo {
  title: string;
  icon: IconName;
  about: string;
  /** The group the editor lists it in: one of Adroit's own, or an extension's name. */
  kind: string;
  /** Takes the room its tab has left, rather than as much as it holds. */
  fills: boolean;
}

const COMPONENTS: Readonly<Record<CoreComponent, ComponentInfo>> = {
  usage: {
    title: "Usage",
    icon: "chart-bar",
    about: "The session's context and its agent account's usage limits.",
    kind: "Session",
    fills: false,
  },
  machine: {
    title: "Machine",
    icon: "device-desktop",
    about: "Processor and memory usage on the machine running the session.",
    kind: "Session",
    fills: false,
  },
  status: {
    title: "Status",
    icon: "notes",
    about: "What the session does now or waits on you for, its agent, branch and folder.",
    kind: "Session",
    fills: false,
  },
  tasks: {
    title: "Tasks",
    icon: "circle-check",
    about: "How far the session's plan is, in short: what is under way and what comes next.",
    kind: "Session",
    fills: false,
  },
  changed: {
    title: "Changed files",
    icon: "file-diff",
    about: "The files changed over the branch this one goes back to, each opening to its diff.",
    kind: "Code",
    fills: false,
  },
  activity: {
    title: "Activity",
    icon: "bolt",
    about: "The session's subagents, shells and processes: what each does, and stopping it.",
    kind: "Session",
    fills: false,
  },
  running: {
    title: "Running",
    icon: "loader",
    about: "The subagents and shells at work now, in short.",
    kind: "Session",
    fills: false,
  },
  prompts: {
    title: "Prompts",
    icon: "message",
    about: "What you asked and what came of it, leading to each in the conversation.",
    kind: "Conversation",
    fills: false,
  },
  links: {
    title: "Links",
    icon: "link",
    about: "Where the conversation leads: pull requests, issues, pages and what is served.",
    kind: "Conversation",
    fills: false,
  },
  images: {
    title: "Images",
    icon: "photo",
    about: "The images in the conversation, small.",
    kind: "Conversation",
    fills: false,
  },
  files: {
    title: "Files",
    icon: "files",
    about: "The session's folder as a tree, its changed files marked.",
    kind: "Code",
    fills: true,
  },
  changes: {
    title: "Changes",
    icon: "git-commit",
    about: "What the worktree changes, and its history.",
    kind: "Code",
    fills: true,
  },
  timeline: {
    title: "Timeline",
    icon: "list-check",
    about: "The session's task plan and how it was revised.",
    kind: "Session",
    fills: false,
  },
  messages: {
    title: "Messages",
    icon: "arrows-exchange",
    about: "What this session and others said to each other, and what waits for you to pass on.",
    kind: "Between sessions",
    fills: false,
  },
};

/** The sections of Adroit's own extensions, which stand in its layout before a machine is asked. */
const SECTIONS: Readonly<Record<SectionComponent, Omit<ComponentInfo, "kind" | "fills">>> = {
  "extension:adroit.github/branch": {
    title: "This branch",
    icon: "git-pull-request",
    about: "The pull request of the session's branch, and how its checks stand.",
  },
  "extension:adroit.github/pulls": {
    title: "Pull requests",
    icon: "git-pull-request",
    about: "The pull requests open on GitHub.",
  },
  "extension:adroit.github/issues": {
    title: "Issues",
    icon: "circle-dot",
    about: "The issues open on GitHub.",
  },
};

/** What `component` is; `title` is what its extension calls a section Adroit does not know. */
export function componentInfo(component: PanelComponent, title?: string): ComponentInfo {
  if (isCore(component)) return COMPONENTS[component];
  const section = sectionOf(component);
  const extension = extensionTitle(section?.extension ?? component);
  const known = SECTIONS[component];
  return {
    title: known?.title ?? title ?? inWords(section?.id ?? component),
    icon: known?.icon ?? "puzzle",
    about: known?.about ?? `What ${extension} adds about the session's worktree.`,
    kind: extension,
    fills: false,
  };
}

/** A meter a component draws, which a placing may leave out. */
export interface Meter {
  id: string;
  title: string;
  /** Drawn until the user picks otherwise. */
  first: boolean;
}

/** The account's limits with no name of their own here, such as a single model's. */
export const OTHER_LIMITS = "other";

const METERS: Partial<Record<PanelComponent, readonly Meter[]>> = {
  usage: [
    { id: "context", title: "Context", first: true },
    { id: "session", title: "Session limit", first: true },
    { id: "week", title: "Week limit", first: true },
    { id: OTHER_LIMITS, title: "Other limits", first: false },
  ],
  machine: [
    { id: "cpu", title: "CPU", first: true },
    { id: "memory", title: "Memory", first: true },
    { id: "storage", title: "Storage", first: true },
    { id: "gpu", title: "GPU", first: true },
  ],
};

/** The meters `component` may draw; none for one that draws no meters. */
export function metersOf(component: PanelComponent): readonly Meter[] {
  return METERS[component] ?? [];
}

/** The ids of the meters `placed` draws. */
export function shownMeters(placed: Placed): readonly string[] {
  return (
    placed.shows ??
    metersOf(placed.component)
      .filter((one) => one.first)
      .map((one) => one.id)
  );
}

/** Whether `component` can fold to a heading; the status is what a glance needs, so they never do. */
export function folds(component: PanelComponent): boolean {
  return component !== "status";
}

export interface Placed {
  component: PanelComponent;
  /** Stands on the line of the one before it, rather than under it. */
  beside: boolean;
  /** Starts folded to its heading. */
  folded: boolean;
  /** The meters picked, by id; Adroit's own pick while the user made none. */
  shows?: readonly string[];
}

export interface PanelTab {
  /** Its own among the layout's tabs, whatever it is renamed to or wherever it is moved. */
  id: number;
  title: string;
  icon: IconName | null;
  components: Placed[];
}

export interface PanelLayout {
  tabs: PanelTab[];
  foot: Placed[];
}

export function place(component: PanelComponent): Placed {
  return { component, beside: false, folded: false };
}

function isCore(name: string): name is CoreComponent {
  return (PANEL_COMPONENTS as readonly string[]).includes(name);
}

function isComponent(name: unknown): name is PanelComponent {
  return typeof name === "string" && (isCore(name) || sectionOf(name) !== undefined);
}

const section = (id: string) => sectionComponent("adroit.github", id);

const OVERVIEW: readonly PanelComponent[] = [
  "status",
  "timeline",
  "changed",
  section("branch"),
  "running",
  "links",
];

/** What adroit.github adds about a worktree, as Adroit places it. */
const GITHUB = ["branch", "pulls", "issues"].map(section);

/** The tabs Adroit comes with that hold several components; every other holds the one it is named for. */
const SEVERAL: Readonly<Record<string, readonly PanelComponent[]>> = {
  overview: OVERVIEW,
  chat: ["prompts", "links", "images"],
  github: GITHUB,
};

/** The tabs Adroit comes with. */
const TABS: readonly { name: string; title: string; icon: IconName }[] = [
  { name: "overview", title: "Overview", icon: "layout-dashboard" },
  { name: "activity", title: "Activity", icon: "bolt" },
  { name: "chat", title: "Chat", icon: "message" },
  { name: "files", title: "Files", icon: "files" },
  { name: "changes", title: "Changes", icon: "git-commit" },
  { name: "timeline", title: "Timeline", icon: "list-check" },
  { name: "github", title: "GitHub", icon: "brand-github" },
  { name: "messages", title: "Messages", icon: "arrows-exchange" },
];

function shippedTab(
  name: string,
  id: number,
  overview: readonly PanelComponent[] = OVERVIEW,
): PanelTab {
  const tab = TABS.find((one) => one.name === name) ?? TABS[0];
  const components = (
    name === "overview" ? overview : (SEVERAL[name] ?? (isComponent(name) ? [name] : []))
  ).map(place);
  return { id, title: tab?.title ?? name, icon: tab?.icon ?? null, components };
}

export function defaultLayout(): PanelLayout {
  return { tabs: TABS.map((tab, at) => shippedTab(tab.name, at)), foot: meterFoot() };
}

const meterFoot = () => [place("usage"), place("machine")];

const KEY = "adroit.panel";

/** The layout `stored` keeps; Adroit's own when it keeps none that reads. */
export function panelLayout(stored: string | null): PanelLayout {
  let kept: unknown;
  try {
    kept = stored === null ? null : JSON.parse(stored);
  } catch {
    return defaultLayout();
  }
  if (typeof kept !== "object" || kept === null || Array.isArray(kept)) return defaultLayout();
  const tabs = "tabs" in kept ? kept.tabs : undefined;
  if (!Array.isArray(tabs) || tabs.length === 0) return defaultLayout();
  if (tabs.every((one) => typeof one === "object" && one !== null && "name" in one))
    return arrangedBefore(tabs, "overview" in kept ? kept.overview : undefined);
  const ids = new Set<number>();
  const read: (Omit<PanelTab, "id"> & { id: number | undefined })[] = [];
  const sections = sectionsFor(kept);
  for (const tab of tabs) {
    if (typeof tab !== "object" || tab === null) continue;
    const title = "title" in tab ? tab.title : undefined;
    if (typeof title !== "string") continue;
    const icon = "icon" in tab ? tab.icon : undefined;
    const was = "components" in tab ? tab.components : undefined;
    const held = sections(was);
    if (Array.isArray(was) && was.length > 0 && held.length === 0) continue;
    const components = placedList(held);
    // Adroit had a tab for each of what is one component now.
    const alone = components.length === 1 ? components[0]?.component : undefined;
    const took = TABS.find((one) => one.name === alone && one.name !== namedIn(held));
    const github =
      Array.isArray(was) && was.length === 1 && namedIn(was) === "added" && title === "Extensions"
        ? TABS.find((one) => one.name === "github")
        : undefined;
    const now = github ?? (took && title.toLowerCase() === namedIn(held) ? took : undefined);
    if (
      took &&
      read.some((one) => one.components.length === 1 && one.components[0]?.component === alone)
    )
      continue;
    const id = "id" in tab && Number.isSafeInteger(tab.id) ? Number(tab.id) : undefined;
    read.push({
      id: id === undefined || ids.has(id) ? undefined : id,
      title: now?.title ?? title,
      icon: now?.icon ?? (typeof icon === "string" && isIconName(icon) ? icon : null),
      components,
    });
    if (id !== undefined) ids.add(id);
  }
  if (read.length === 0) return defaultLayout();
  const foot = placedList(sections("foot" in kept ? kept.foot : undefined));
  const seen = new Set(
    [...read.flatMap((tab) => tab.components), ...foot].map((one) => one.component),
  );
  // These were fixed outside the saved layout before version 2.
  if (!("version" in kept) || kept.version !== 2)
    foot.push(...meterFoot().filter((one) => !seen.has(one.component)));
  return { tabs: identified(read, ids), foot };
}

/**
 * `tabs`, those kept without an id given the lowest free ones in order, so
 * that every window reading the same text gives them the same.
 */
function identified(
  tabs: readonly (Omit<PanelTab, "id"> & { id: number | undefined })[],
  taken: ReadonlySet<number>,
): PanelTab[] {
  let next = 0;
  return tabs.map((tab) => {
    if (tab.id !== undefined) return { ...tab, id: tab.id };
    while (taken.has(next)) next++;
    return { ...tab, id: next++ };
  });
}

/**
 * Puts what adroit.github adds where `layout` was kept with a place for what
 * extensions with nothing placed add, unless something of it is placed.
 */
function sectionsFor(layout: object): (list: unknown) => unknown[] {
  const tabs: unknown[] = "tabs" in layout && Array.isArray(layout.tabs) ? layout.tabs : [];
  const lists = tabs.map((tab) =>
    typeof tab === "object" && tab !== null && "components" in tab ? tab.components : undefined,
  );
  const placed = [...lists, "foot" in layout ? layout.foot : undefined]
    .flatMap((list): unknown[] => (Array.isArray(list) ? list : []))
    .some((one) => GITHUB.some((each) => each === nameOf(one)));
  return (list) =>
    Array.isArray(list)
      ? list.flatMap((one: unknown) =>
          nameOf(one) !== "added" ? [one] : placed ? [] : [...GITHUB],
        )
      : [];
}

/** What took the place of components and tabs a layout may have been kept with. */
const RENAMED: Readonly<Record<string, string>> = {
  added: "github",
  facts: "status",
  processes: "activity",
  subagents: "activity",
  background: "activity",
  requests: "messages",
  relays: "messages",
  correspondence: "messages",
};

function renamed(name: unknown): unknown {
  return (typeof name === "string" && RENAMED[name]) || name;
}

/** What a kept component was called when it was kept. */
function nameOf(kept: unknown): unknown {
  return typeof kept === "object" && kept !== null && "component" in kept ? kept.component : kept;
}

/** What the first of a kept list of components was called when it was kept. */
function namedIn(kept: unknown): unknown {
  return nameOf(Array.isArray(kept) ? kept[0] : undefined);
}

function placedList(kept: unknown): Placed[] {
  const read: Placed[] = [];
  if (!Array.isArray(kept)) return read;
  for (const one of kept) {
    const fields: { component?: unknown; beside?: unknown; folded?: unknown; shows?: unknown } =
      typeof one === "string" ? { component: one } : typeof one === "object" && one ? one : {};
    const component = renamed(fields.component);
    if (!isComponent(component) || read.some((each) => each.component === component)) continue;
    const meters = metersOf(component).filter(
      ({ id }) => Array.isArray(fields.shows) && fields.shows.includes(id),
    );
    read.push({
      component,
      beside: fields.beside === true && read.length > 0,
      folded: fields.folded === true,
      ...(meters.length === 0 ? {} : { shows: meters.map((one) => one.id) }),
    });
  }
  return read;
}

/** The names `kept` shows, in its order, then those it does not know of. */
function shownNames(kept: unknown, known: readonly string[]): string[] {
  const listed: { name: string; shown: boolean }[] = [];
  if (Array.isArray(kept))
    for (const one of kept) {
      if (typeof one !== "object" || one === null) continue;
      const name = renamed("name" in one ? one.name : undefined);
      if (typeof name !== "string" || !known.includes(name)) continue;
      const shown = !("shown" in one) || one.shown !== false;
      const had = listed.find((each) => each.name === name);
      if (had) had.shown ||= shown;
      else listed.push({ name, shown });
    }
  for (const name of known)
    if (!listed.some((each) => each.name === name)) listed.push({ name, shown: true });
  const shown = listed.filter((one) => one.shown).map((one) => one.name);
  const first = listed[0]?.name;
  return shown.length === 0 && first !== undefined ? [first] : shown;
}

/** The arrangement kept before tabs could be made: shown tabs in order, each as Adroit had it. */
function arrangedBefore(tabs: unknown, overview: unknown): PanelLayout {
  const parts = shownNames(overview, OVERVIEW).filter(isComponent);
  return {
    tabs: shownNames(
      tabs,
      TABS.map((tab) => tab.name),
    ).map((name, at) => shippedTab(name, at, parts)),
    foot: meterFoot(),
  };
}

export function panelText(layout: PanelLayout): string {
  const written = (one: Placed) => ({
    component: one.component,
    ...(one.beside ? { beside: true } : {}),
    ...(one.folded ? { folded: true } : {}),
    ...(one.shows === undefined ? {} : { shows: one.shows }),
  });
  return JSON.stringify({
    version: 2,
    tabs: layout.tabs.map((tab) => ({
      id: tab.id,
      title: tab.title,
      icon: tab.icon,
      components: tab.components.map(written),
    })),
    foot: layout.foot.map(written),
  });
}

/** `list` without what `has` refuses; one that stood beside a refused line start starts the line. */
function kept(list: readonly Placed[], has: (name: PanelComponent) => boolean): Placed[] {
  const out: Placed[] = [];
  let lineUnstarted = true;
  for (const one of list) {
    if (!one.beside) lineUnstarted = true;
    if (!has(one.component)) continue;
    out.push({ ...one, beside: !lineUnstarted });
    lineUnstarted = false;
  }
  return out;
}

/**
 * `layout` as a session that `has` only some components shows it: without
 * the others, and without a tab that holds only those; the first tab stays
 * when none would.
 */
export function shownLayout(
  layout: PanelLayout,
  has: (name: PanelComponent) => boolean,
): PanelLayout {
  const tabs = layout.tabs.flatMap((tab) => {
    const components = kept(tab.components, has);
    return tab.components.length > 0 && components.length === 0 ? [] : [{ ...tab, components }];
  });
  const first = layout.tabs[0];
  return {
    tabs: tabs.length === 0 && first ? [{ ...first, components: [] }] : tabs,
    foot: kept(layout.foot, has),
  };
}

/** Where the tab at `at` in `before` stands in `after`, or the tab in its place when it is gone. */
export function tabAfter(before: PanelLayout, at: number, after: PanelLayout): number {
  const now = after.tabs.findIndex((tab) => tab.id === before.tabs[at]?.id);
  return now >= 0 ? now : Math.max(0, Math.min(at, after.tabs.length - 1));
}

export function keptPanel(): PanelLayout {
  return panelLayout(localStorage.getItem(KEY));
}

export function keepPanel(layout: PanelLayout): void {
  localStorage.setItem(KEY, panelText(layout));
}

export function forgetPanel(): void {
  localStorage.removeItem(KEY);
}

/** Calls `changed` when another window keeps a layout; returns a function that stops it. */
export function followKeptPanel(changed: () => void): () => void {
  const stored = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) changed();
  };
  addEventListener("storage", stored);
  return () => removeEventListener("storage", stored);
}
