// What a window's ⋯ menu offers: what its view does, then what any window
// does, and what ends the view last, apart, where it is not chosen by a slip.

export interface MenuEntry {
  label: string;
  /** The keys that do the same, as the key list names them. */
  keys?: string;
  run(): void;
  /** Listed last, apart from the rest. */
  last?: boolean;
}

export interface MenuChoice extends MenuEntry {
  /** Begins a group drawn apart from the one before. */
  apart?: boolean;
}

export function windowMenu(own: readonly MenuEntry[], window: readonly MenuEntry[]): MenuChoice[] {
  const groups = [
    own.filter((one) => !one.last),
    window,
    own.filter((one) => one.last === true),
  ].filter((group) => group.length > 0);
  return groups.flatMap((group, at) =>
    group.map((one, index) => ({ ...one, ...(at > 0 && index === 0 ? { apart: true } : {}) })),
  );
}
