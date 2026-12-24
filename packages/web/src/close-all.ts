// Closing everything of a kind that runs in a folder of the tree: what its
// menu offers, and what is asked first.

import type { IconName } from "./icons.ts";
import type { Asked } from "./machine-add.ts";
import type { Closable } from "./tree-rows.ts";

const KINDS = [
  ["sessions", "session", "sessions", "message-x"],
  ["terminals", "terminal", "terminals", "square-x"],
  ["editors", "editor", "editors", "code-off"],
] as const;

const NONE: Closable = { sessions: [], terminals: [], editors: [] };

/** What the menus call forgetting every closed session of a place. */
export const FORGET_CLOSED = "Forget closed sessions…";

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
      ...(closes.sessions.length > 0 ? ["Sessions stay in the tree and can be continued."] : []),
      ...(programs
        ? ["What runs in the terminals and editors ends, and unsaved changes are lost."]
        : []),
    ].join(" "),
    go: "Close all",
    risk: "danger",
  };
}
