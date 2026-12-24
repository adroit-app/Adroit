// What a tree row's context menu offers: what its keys and its own buttons
// already do, and copying what names it.

import type { IconName } from "./icons.ts";
import type { Action } from "./keys.ts";
import type { OpenWhere } from "./sidebar.ts";

/** A machine's only environment, its default one among others, or another. */
export type Held = "only" | "default" | "other";

/** What is done to a machine's environments from a heading. */
export type EnvironmentChange = "add" | "rename" | "remove" | "delete";

/** Something the tree does to a row, offered in the row's menu. */
export interface RowAct {
  label: string;
  icon: IconName;
  /** Offered, but nothing to do now. */
  disabled?: boolean;
  /** Offered at the menu's foot, apart. */
  last?: boolean;
}

/** A row as its menu sees it. */
export interface RowShape {
  kind:
    | "session"
    | "terminal"
    | "environment"
    | "workspace"
    | "group"
    | "worktree"
    | "file"
    | "directory";
  name: string;
  path?: string;
  /** Whether no agent of a session runs, so it can be forgotten rather than stopped, or a terminal's program has ended. */
  ended?: boolean;
  /** Whether a row that folds is open. */
  open?: boolean;
  /** What can be started in its folder: a session and terminals, or terminals alone. */
  starts?: "all" | "terminals";
  /** What the tree itself does to the row. */
  acts?: readonly RowAct[];
  /** What a heading's environment is to its machine. */
  environment?: Held;
  /** What revealing it in the system's file manager is called, where it can be. */
  reveal?: string;
}

/**
 * One choice: an action as its key runs it, what the tree does to the row, a copy,
 * revealing a file or a folder, starting a session where the row is, changing the
 * machine's environments, or opening or folding the row. `apart` begins a
 * group the menu draws apart from the one before.
 */
export type Entry = (
  | { label: string; action: Action }
  | { label: string; act: string; icon: IconName; disabled?: boolean }
  | { label: string; copy: string }
  | { label: string; reveal: string }
  | { label: string; start: true }
  | { label: string; environment: EnvironmentChange }
  | { label: string; open: OpenWhere }
  | { label: string; fold: true }
) & { apart?: true };

// What starts in the folder of the row, as Adroit's menu offers it on every row.
const HERE: readonly Entry[] = [
  { label: "New session here", start: true, apart: true },
  { label: "Terminal here", action: "terminal.new_tab" },
];

// What restarts on the machine a heading names, as the old Adroit's menu bar offered.
const MACHINE: readonly Entry[] = [
  { label: "Restart server…", action: "server.restart", apart: true },
  { label: "Restart terminal host…", action: "terminal_host.restart" },
];

// The default environment stays, so only another is taken away.
const ENVIRONMENTS: Readonly<Record<Held, readonly Entry[]>> = {
  only: [{ label: "Add environment…", environment: "add", apart: true }],
  default: [
    { label: "Add environment…", environment: "add", apart: true },
    { label: "Rename environment…", environment: "rename" },
  ],
  other: [
    { label: "Add environment…", environment: "add", apart: true },
    { label: "Rename environment…", environment: "rename" },
    { label: "Remove environment…", environment: "remove" },
    { label: "Delete environment…", environment: "delete" },
  ],
};

export function rowEntries(row: RowShape): Entry[] {
  switch (row.kind) {
    case "session":
      return [
        { label: "Open", open: "here" },
        { label: "Open in new tab", open: "tab" },
        { label: "Rename", action: "session.rename", apart: true },
        { label: "Copy name", copy: row.name },
        ...HERE,
        row.ended
          ? { label: "Forget…", action: "session.forget", apart: true }
          : { label: "Stop", action: "program.stop", apart: true },
      ];
    case "terminal":
      return [
        { label: "Open", open: "here" },
        { label: "Open in new tab", open: "tab" },
        { label: "Copy name", copy: row.name, apart: true },
        ...HERE,
      ];
    case "file":
      return [
        { label: "Open", open: "here" },
        { label: "Open in new tab", open: "tab" },
        ...acts(row, false),
        ...(row.path ? [{ label: "Copy path", copy: row.path, apart: true as const }] : []),
        ...(row.path && row.reveal ? [{ label: row.reveal, reveal: row.path }] : []),
      ];
    default:
      return grouped([
        row.starts === "all" ? HERE : row.starts === "terminals" ? HERE.slice(1) : [],
        acts(row, false),
        [
          { label: row.open ? "Fold" : "Unfold", fold: true },
          ...(row.path ? [{ label: "Copy path", copy: row.path }] : []),
          ...(row.path && row.reveal ? [{ label: row.reveal, reveal: row.path }] : []),
        ],
        row.environment ? ENVIRONMENTS[row.environment] : [],
        row.kind === "environment" ? MACHINE : [],
        acts(row, true),
      ]);
  }
}

/** What swiping a row offers beside its menu; undefined for a row that is not swiped. */
export function swipeEntries(row: RowShape): Entry[] | undefined {
  if (row.kind === "session")
    return [
      row.ended
        ? { label: "Forget…", action: "session.forget" }
        : { label: "Stop", action: "program.stop" },
    ];
  if (row.kind === "terminal") return row.ended ? [] : [{ label: "Stop", action: "program.stop" }];
  return undefined;
}

function acts(row: RowShape, last: boolean): Entry[] {
  return (row.acts ?? [])
    .filter((act) => (act.last === true) === last)
    .map(({ label, icon, disabled }) => ({
      label,
      act: label,
      icon,
      ...(disabled ? { disabled } : {}),
    }));
}

/** `groups` one after another, each but the first that has any drawn apart. */
function grouped(groups: readonly (readonly Entry[])[]): Entry[] {
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, nth) =>
      group.map((entry, at) => {
        const { apart: _, ...rest } = entry;
        return (nth > 0 && at === 0 ? { ...rest, apart: true } : rest) as Entry;
      }),
    );
}

/** Shows files and folders in the system's file manager. */
export interface Reveal {
  /** What it is called for a folder, or for a file. */
  label(directory: boolean): string;
  show(path: string): void;
}

/**
 * What opening a folder in the file manager, or showing a file where it lies
 * there, is called on the system `userAgent` names.
 */
export function revealLabel(userAgent: string, directory: boolean): string {
  const manager = userAgent.includes("Mac")
    ? "Finder"
    : userAgent.includes("Windows")
      ? "File Explorer"
      : "File Manager";
  return `${directory ? "Open" : "Show"} in ${manager}`;
}

const ACTION_ICONS: Partial<Record<Action, IconName>> = {
  "terminal.new_tab": "terminal",
  "session.rename": "pencil",
  "program.stop": "player-stop",
  "session.forget": "trash",
  "server.restart": "refresh",
  "terminal_host.restart": "refresh",
};

const ENVIRONMENT_ICONS: Readonly<Record<EnvironmentChange, IconName>> = {
  add: "plus",
  rename: "pencil",
  remove: "eye-off",
  delete: "trash",
};

/** The action whose keys do what `entry` does. */
export function entryAction(entry: Entry): Action | undefined {
  // The keys that stop a session forget one already stopped.
  if ("action" in entry) return entry.action === "session.forget" ? "program.stop" : entry.action;
  return "start" in entry ? "session.new_tab" : undefined;
}

/** The icon drawn before `entry`. */
export function entryIcon(entry: Entry): IconName | undefined {
  if ("act" in entry) return entry.icon;
  if ("action" in entry) return ACTION_ICONS[entry.action];
  if ("environment" in entry) return ENVIRONMENT_ICONS[entry.environment];
  if ("copy" in entry) return "copy";
  if ("reveal" in entry) return "folder-open";
  if ("start" in entry) return "message-plus";
  if ("open" in entry) return entry.open === "tab" ? "browser-plus" : "arrow-right";
  return entry.label === "Fold" ? "chevron-right" : "chevron-down";
}
