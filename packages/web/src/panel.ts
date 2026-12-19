// How this browser lays out a session's details panel: its tabs, each named,
// with an icon or none, holding the components it shows, and a foot shown
// under every tab.

import { type IconName, isIconName } from "./icons.ts";

export const PANEL_COMPONENTS = [
  "facts",
  "processes",
  "subagents",
  "background",
  "prompts",
  "links",
  "images",
  "files",
  "changes",
  "requests",
  "relays",
  "timeline",
  "correspondence",
  "added",
  "usage",
  "machine",
] as const;

export type PanelComponent = (typeof PANEL_COMPONENTS)[number];

/** The groups the editor lists components under, in its order. */
export const COMPONENT_KINDS = [
  "Session",
  "Conversation",
  "Code",
  "Between sessions",
  "Extensions",
] as const;

export interface ComponentInfo {
  title: string;
  icon: IconName;
  about: string;
  kind: (typeof COMPONENT_KINDS)[number];
  /** Takes the room its tab has left, rather than as much as it holds. */
  fills: boolean;
}

export const COMPONENTS: Readonly<Record<PanelComponent, ComponentInfo>> = {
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
  facts: {
    title: "Facts",
    icon: "notes",
    about: "How the session stands: its state, agent, folder, model and context.",
    kind: "Session",
    fills: false,
  },
  processes: {
    title: "Processes",
    icon: "cpu",
    about: "The processes the agent started, each to stop, while the session runs.",
    kind: "Session",
    fills: false,
  },
  subagents: {
    title: "Subagents",
    icon: "users",
    about: "The subagents the agent handed work to, those working marked.",
    kind: "Conversation",
    fills: false,
  },
  background: {
    title: "Background",
    icon: "clock",
    about: "The work the agent left running in the background.",
    kind: "Conversation",
    fills: false,
  },
  prompts: {
    title: "Prompts",
    icon: "message",
    about: "The prompts sent in the conversation, first line each.",
    kind: "Conversation",
    fills: false,
  },
  links: {
    title: "Links",
    icon: "link",
    about: "The links the conversation mentions.",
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
  requests: {
    title: "Requests",
    icon: "inbox",
    about: "Whether the session takes work other sessions ask of it.",
    kind: "Between sessions",
    fills: false,
  },
  relays: {
    title: "Relays",
    icon: "arrow-forward-up",
    about: "What one session proposed to say to another, and what you decided.",
    kind: "Between sessions",
    fills: false,
  },
  timeline: {
    title: "Timeline",
    icon: "list-check",
    about: "The session's task plan and how it was revised.",
    kind: "Between sessions",
    fills: false,
  },
  correspondence: {
    title: "Correspondence",
    icon: "message",
    about: "The messages the session exchanged with other sessions.",
    kind: "Between sessions",
    fills: false,
  },
  added: {
    title: "Extensions",
    icon: "puzzle",
    about: "What the extensions add about the session's worktree.",
    kind: "Extensions",
    fills: false,
  },
};

/** Whether `component` can fold to a heading; the facts are what a glance needs, so they never do. */
export function folds(component: PanelComponent): boolean {
  return component !== "facts";
}

export interface Placed {
  component: PanelComponent;
  /** Stands on the line of the one before it, rather than under it. */
  beside: boolean;
  /** Starts folded to its heading. */
  folded: boolean;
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

function isComponent(name: unknown): name is PanelComponent {
  return typeof name === "string" && (PANEL_COMPONENTS as readonly string[]).includes(name);
}

const OVERVIEW: readonly PanelComponent[] = [
  "facts",
  "processes",
  "subagents",
  "background",
  "prompts",
  "links",
  "images",
];

/** The tabs Adroit comes with: the overview's parts, then each view alone. */
const TABS: readonly { name: string; title: string; icon: IconName }[] = [
  { name: "overview", title: "Overview", icon: "layout-dashboard" },
  { name: "files", title: "Files", icon: "files" },
  { name: "changes", title: "Changes", icon: "git-commit" },
  { name: "requests", title: "Requests", icon: "inbox" },
  { name: "relays", title: "Relays", icon: "arrow-forward-up" },
  { name: "timeline", title: "Timeline", icon: "list-check" },
  { name: "correspondence", title: "Correspondence", icon: "message" },
  { name: "added", title: "Extensions", icon: "puzzle" },
];

function shippedTab(
  name: string,
  id: number,
  overview: readonly PanelComponent[] = OVERVIEW,
): PanelTab {
  const tab = TABS.find((one) => one.name === name) ?? TABS[0];
  const components =
    name === "overview" ? overview.map(place) : isComponent(name) ? [place(name)] : [];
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
  const seen = new Set<PanelComponent>();
  const ids = new Set<number>();
  const read: (Omit<PanelTab, "id"> & { id: number | undefined })[] = [];
  for (const tab of tabs) {
    if (typeof tab !== "object" || tab === null) continue;
    const title = "title" in tab ? tab.title : undefined;
    if (typeof title !== "string") continue;
    const icon = "icon" in tab ? tab.icon : undefined;
    const id = "id" in tab && Number.isSafeInteger(tab.id) ? Number(tab.id) : undefined;
    read.push({
      id: id === undefined || ids.has(id) ? undefined : id,
      title,
      icon: typeof icon === "string" && isIconName(icon) ? icon : null,
      components: placedList("components" in tab ? tab.components : undefined, seen),
    });
    if (id !== undefined) ids.add(id);
  }
  if (read.length === 0) return defaultLayout();
  const foot = placedList("foot" in kept ? kept.foot : undefined, seen);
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

function placedList(kept: unknown, seen: Set<PanelComponent>): Placed[] {
  const read: Placed[] = [];
  if (!Array.isArray(kept)) return read;
  for (const one of kept) {
    const fields: { component?: unknown; beside?: unknown; folded?: unknown } =
      typeof one === "string" ? { component: one } : typeof one === "object" && one ? one : {};
    const component = fields.component;
    if (!isComponent(component) || seen.has(component)) continue;
    seen.add(component);
    read.push({
      component,
      beside: fields.beside === true && read.length > 0,
      folded: fields.folded === true,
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
      const name = "name" in one ? one.name : undefined;
      if (typeof name !== "string" || !known.includes(name)) continue;
      if (listed.some((each) => each.name === name)) continue;
      listed.push({ name, shown: !("shown" in one) || one.shown !== false });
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
