// How this browser arranges a session's details panel: the order of its tabs
// and of what the overview shows, and which of them it leaves out.

export const SESSION_TABS = [
  "overview",
  "files",
  "changes",
  "requests",
  "relays",
  "timeline",
  "correspondence",
  "added",
] as const;

export const OVERVIEW_PARTS = [
  "facts",
  "processes",
  "subagents",
  "background",
  "prompts",
  "links",
  "images",
] as const;

export interface Placed {
  name: string;
  shown: boolean;
}

export interface PanelArrangement {
  tabs: Placed[];
  overview: Placed[];
}

type Side = keyof PanelArrangement;

const KEY = "adroit.panel";

/** `kept` read against the names Adroit has, `known` in its own order. */
function placed(kept: unknown, known: readonly string[]): Placed[] {
  const read: Placed[] = [];
  if (Array.isArray(kept)) {
    for (const one of kept) {
      if (typeof one !== "object" || one === null) continue;
      const name = "name" in one ? one.name : undefined;
      const shown = "shown" in one ? one.shown : undefined;
      if (typeof name !== "string" || !known.includes(name)) continue;
      if (read.some((each) => each.name === name)) continue;
      read.push({ name, shown: shown !== false });
    }
  }
  for (const name of known) {
    if (!read.some((each) => each.name === name)) read.push({ name, shown: true });
  }
  return read;
}

/** The arrangement `stored` keeps; Adroit's own for whatever it does not. */
export function panelArrangement(stored: string | null): PanelArrangement {
  let kept: { tabs?: unknown; overview?: unknown } = {};
  try {
    const parsed: unknown = stored === null ? null : JSON.parse(stored);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) kept = parsed;
  } catch {
    // Unreadable: Adroit's own.
  }
  return { tabs: placed(kept.tabs, SESSION_TABS), overview: placed(kept.overview, OVERVIEW_PARTS) };
}

/**
 * `here`, in the order `arrangement` gives, without those it leaves out;
 * the first of `here` when it would leave out them all.
 */
export function arranged<T extends { name: string }>(
  here: readonly T[],
  arrangement: readonly Placed[],
): T[] {
  const shown = arrangement.flatMap((place) =>
    place.shown ? here.filter((one) => one.name === place.name) : [],
  );
  const first = here[0];
  return shown.length === 0 && first !== undefined ? [first] : shown;
}

/** `arrangement` with `name` moved `by` places along `side`, as far as its ends allow. */
export function shifted(
  arrangement: PanelArrangement,
  side: Side,
  name: string,
  by: -1 | 1,
): PanelArrangement {
  const list = [...arrangement[side]];
  const at = list.findIndex((one) => one.name === name);
  const to = at + by;
  const moving = list[at];
  const other = list[to];
  if (at < 0 || moving === undefined || other === undefined) return arrangement;
  list[at] = other;
  list[to] = moving;
  return { ...arrangement, [side]: list };
}

export function toggled(
  arrangement: PanelArrangement,
  side: Side,
  name: string,
  shown: boolean,
): PanelArrangement {
  return {
    ...arrangement,
    [side]: arrangement[side].map((one) => (one.name === name ? { ...one, shown } : one)),
  };
}

export function keptPanel(): PanelArrangement {
  return panelArrangement(localStorage.getItem(KEY));
}

export function keepPanel(arrangement: PanelArrangement): void {
  localStorage.setItem(KEY, JSON.stringify(arrangement));
}

export function forgetPanel(): void {
  localStorage.removeItem(KEY);
}

/** What each arranged name is called where it is shown. */
export const PANEL_LABELS: Readonly<Record<string, string>> = {
  overview: "Overview",
  files: "Files",
  changes: "Changes",
  requests: "Requests",
  relays: "Relays",
  timeline: "Timeline",
  correspondence: "Correspondence",
  added: "Extensions",
  facts: "Facts",
  processes: "Processes",
  subagents: "Subagents",
  background: "Background",
  prompts: "Prompts",
  links: "Links",
  images: "Images",
};
