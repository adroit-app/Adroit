// Which pages the settings have and where each is listed: the machine's
// under its name, the app's for every machine below them, and About apart at
// the foot, as Adroit's Settings window lists them.

import type { IconName } from "./icons.ts";

export type SettingsPlace =
  | "general"
  | "agents"
  | "programs"
  | "connections"
  | `agent:${string}`
  | "machines"
  | "appearance"
  | "window"
  | "console"
  | "editor"
  | "details"
  | "keys"
  | "removed"
  | "about"
  | `extension:${string}`;

const PAGES = [
  "general",
  "agents",
  "programs",
  "connections",
  "machines",
  "appearance",
  "window",
  "console",
  "editor",
  "details",
  "keys",
  "removed",
  "about",
] as const;

/** The page of the settings an address names; the machine's General page when it names none. */
export function settingsPlace(hash: string): SettingsPlace | undefined {
  if (hash === "#/settings") return "general";
  const page = /^#\/settings\/(.+)$/.exec(hash)?.[1];
  if (page === undefined) return undefined;
  if (page === "profiles") return "agents";
  const fixed = PAGES.find((one) => one === page);
  if (fixed !== undefined) return fixed;
  const agent = /^agents\/(.+)$/.exec(page)?.[1];
  if (agent !== undefined) return `agent:${decodeURIComponent(agent)}`;
  const extension = /^extension\/(.+)$/.exec(page)?.[1];
  return extension === undefined ? undefined : `extension:${decodeURIComponent(extension)}`;
}

/** The address of `place`, as `settingsPlace` reads it. */
export function settingsHref(place: SettingsPlace): string {
  if (place.startsWith("agent:"))
    return `#/settings/agents/${encodeURIComponent(place.slice("agent:".length))}`;
  if (place.startsWith("extension:"))
    return `#/settings/extension/${encodeURIComponent(place.slice("extension:".length))}`;
  return `#/settings/${place}`;
}

export interface NavEntry {
  place: SettingsPlace;
  label: string;
  icon?: IconName;
  /** Listed under the entry before it. */
  sub?: true;
  /** The profile new sessions are started with. */
  isDefault?: true;
}

export interface NavGroup {
  heading: string;
  entries: NavEntry[];
}

export interface NavParts {
  /** What the machine, or the environment the settings are of, is called. */
  machine: string;
  /** Whether they are of one of several environments of the machine. */
  environment?: boolean;
  shown: SettingsPlace;
  /** The machine's profiles, once read. */
  profiles?: { ids: readonly string[]; default: string | null };
  /** The extensions running on the machine that have settings. */
  extensions: readonly { id: string }[];
  /** Whether a page draws the Details panel's settings. */
  details: boolean;
}

export interface SettingsNav {
  groups: NavGroup[];
  foot: NavEntry;
}

export const TITLES: Readonly<Record<(typeof PAGES)[number], string>> = {
  general: "General",
  agents: "Agents",
  programs: "Programs",
  connections: "Accept connections",
  machines: "Machines",
  appearance: "Appearance",
  window: "Window",
  console: "Console panel",
  editor: "Editor",
  details: "Details panel",
  keys: "Keys",
  removed: "Removed",
  about: "About",
};

const ICONS: Readonly<Record<(typeof PAGES)[number], IconName>> = {
  general: "adjustments-horizontal",
  agents: "message",
  programs: "terminal",
  connections: "users-group",
  machines: "device-desktop",
  appearance: "sun-moon",
  window: "adjustments-horizontal",
  console: "console",
  editor: "code",
  details: "layout-sidebar-right",
  keys: "keyboard",
  removed: "restore",
  about: "info-circle",
};

function isPage(place: SettingsPlace): place is (typeof PAGES)[number] {
  return PAGES.some((one) => one === place);
}

const page = (place: (typeof PAGES)[number]): NavEntry => ({
  place,
  label: TITLES[place],
  icon: ICONS[place],
});

export function settingsNav(parts: NavParts): SettingsNav {
  const agentsShown = parts.shown === "agents" || parts.shown.startsWith("agent:");
  const agents: NavEntry[] = agentsShown
    ? (parts.profiles?.ids ?? []).map((id) => ({
        place: `agent:${id}`,
        label: id,
        sub: true,
        ...(id === parts.profiles?.default ? { isDefault: true as const } : {}),
      }))
    : [];
  return {
    groups: [
      {
        heading: `This ${parts.environment ? "environment" : "machine"}: ${parts.machine}`,
        entries: [
          page("general"),
          page("agents"),
          ...agents,
          page("programs"),
          page("connections"),
          ...parts.extensions.map(
            ({ id }): NavEntry => ({
              place: `extension:${id}`,
              label: extensionTitle(id),
              icon: "puzzle",
            }),
          ),
        ],
      },
      {
        heading: "All machines",
        entries: [
          page("machines"),
          page("appearance"),
          page("window"),
          page("console"),
          page("editor"),
          ...(parts.details ? [page("details")] : []),
          page("keys"),
          page("removed"),
        ],
      },
    ],
    foot: page("about"),
  };
}

/** Names as their makers write them, where the words of the id would not. */
const NAMED: Readonly<Record<string, string>> = { "adroit.github": "GitHub" };

/** What an extension is called: the last part of its id, in words. */
export function extensionTitle(id: string): string {
  const named = NAMED[id];
  if (named !== undefined) return named;
  return inWords(id.split(".").pop() ?? id);
}

/** An id said in words. */
export function inWords(id: string): string {
  const words = id.replace(/[-_]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The title of `place`'s page. */
export function settingsTitle(place: SettingsPlace, extensions: readonly { id: string }[]): string {
  if (place.startsWith("agent:")) return place.slice("agent:".length);
  if (place.startsWith("extension:")) {
    const id = place.slice("extension:".length);
    return extensions.some((one) => one.id === id) ? extensionTitle(id) : id;
  }
  return isPage(place) ? TITLES[place] : place;
}

/** Whether `place` shows nothing until its machine is linked. */
export function needsLink(place: SettingsPlace): boolean {
  return place !== "machines" && place !== "about";
}

/** Where `place`'s settings are kept, as its page says; nothing for a page that keeps none. */
export function keptWhere(
  place: SettingsPlace,
  machine: string,
  here: "browser" | "app",
): string | undefined {
  if (place === "about" || place === "connections" || place === "machines") return undefined;
  const ofMachine =
    place === "general" ||
    place === "agents" ||
    place === "programs" ||
    place.startsWith("agent:") ||
    place.startsWith("extension:");
  return ofMachine
    ? `Kept in the settings file on ${machine}, and taken at once.`
    : `Kept in this ${here} for every machine, and taken at once.`;
}
