// Closing everything of a kind that runs in a folder of the tree: what its
// menu offers, and what is asked first.

import type { Losing } from "./ending.ts";
import type { IconName } from "./icons.ts";
import type { Asked } from "./machine-add.ts";
import type { Closable } from "./tree-rows.ts";

const KINDS = [
  ["sessions", "session", "sessions", "message-x"],
  ["terminals", "terminal", "terminals", "square-x"],
  ["editors", "editor", "editors", "code-off"],
] as const;

const NONE: Closable = { sessions: [], terminals: [], editors: [] };

/** Each way to close what is in `closable`, with what it closes, which may be nothing. */
export function closings(
  closable: Closable,
): { label: string; icon: IconName; closes: Closable }[] {
  return [
    ...KINDS.map(([kind, , many, icon]) => ({
      icon,
      label: `Close all ${many}…`,
      closes: { ...NONE, [kind]: closable[kind] },
    })),
    { label: "Close all…", icon: "x", closes: closable },
  ];
}

export function closesAny(closes: Closable): boolean {
  return KINDS.some(([kind]) => closes[kind].length > 0);
}

/** How many of each kind `closes` names, in words. */
export function counted(closes: Closable): string {
  return new Intl.ListFormat("en").format(
    KINDS.flatMap(([kind, one, many]) => {
      const count = closes[kind].length;
      return count === 0 ? [] : [`${count} ${count === 1 ? one : many}`];
    }),
  );
}

/** What closing `closes` in the folder called `name` asks first. */
export function closeAsked(name: string, closes: Closable): Asked {
  const programs = closes.terminals.length + closes.editors.length > 0;
  return {
    title: `Close all in ${name}`,
    body: [
      `This closes ${counted(closes)}.`,
      ...(closes.sessions.length > 0
        ? ["Sessions go to Archived, and can be continued from there."]
        : []),
      ...(programs
        ? ["What runs in the terminals and editors ends, and unsaved changes are lost."]
        : []),
    ].join(" "),
    go: "Close all",
    risk: "danger",
  };
}

/** What is asked where the session called `name` cannot be put to sleep, as `reason` says. */
export function closeInsteadAsked(name: string, reason: string): Losing {
  return {
    title: `${name} cannot sleep now`,
    lost: `Its machine says: ${reason}. Closing it instead ends what it is doing; it goes to Archived, and can be continued from there.`,
    go: "Close",
  };
}
