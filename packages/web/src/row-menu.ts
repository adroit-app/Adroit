// What a tree row's context menu offers: what its keys and its own buttons
// already do, and copying what names it.

import type { Action } from "./keys.ts";
import type { OpenWhere } from "./sidebar.ts";

/** A machine's only environment, its default one among others, or another. */
export type Held = "only" | "default" | "other";

/** What is done to a machine's environments from a heading. */
export type EnvironmentChange = "add" | "rename" | "remove" | "delete";

/** A row as its menu sees it. */
export interface RowShape {
  kind: "session" | "terminal" | "environment" | "workspace" | "group" | "worktree";
  name: string;
  path?: string;
  /** Whether a session's agent has ended, so it can be forgotten rather than stopped. */
  ended?: boolean;
  /** Whether a row that folds is open. */
  open?: boolean;
  /** The titles of the row's own buttons. */
  buttons: readonly string[];
  /** What a heading's environment is to its machine. */
  environment?: Held;
  /** What revealing its folder in the system's file manager is called, where it can be. */
  reveal?: string;
}

/**
 * One choice: an action as its key runs it, a button of the row, a copy,
 * revealing a folder, starting a session where the row is, changing the
 * machine's environments, or opening or folding the row. `apart` begins a
 * group the menu draws apart from the one before.
 */
export type Entry = (
  | { label: string; action: Action }
  | { label: string; button: string }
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
  { label: "Shell here", action: "shell.open" },
  { label: "Neovim here", action: "neovim.open" },
];

// What restarts on the machine a heading names, as the old Adroit's menu bar offered.
const MACHINE: readonly Entry[] = [
  { label: "Restart server…", action: "server.restart", apart: true },
  { label: "Restart terminal host…", action: "terminal_host.restart" },
];

// The default environment stays, so only another is taken away.
const ENVIRONMENTS: Readonly<Record<Held, readonly Entry[]>> = {
  only: [{ label: "Add an environment…", environment: "add", apart: true }],
  default: [
    { label: "Add an environment…", environment: "add", apart: true },
    { label: "Rename environment…", environment: "rename" },
  ],
  other: [
    { label: "Add an environment…", environment: "add", apart: true },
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
          : { label: "Stop", action: "session.stop", apart: true },
      ];
    case "terminal":
      return [
        { label: "Open", open: "here" },
        { label: "Open in new tab", open: "tab" },
        { label: "Copy name", copy: row.name, apart: true },
        ...HERE,
      ];
    default:
      return [
        { label: row.open ? "Fold" : "Unfold", fold: true },
        ...row.buttons.map((title) => ({ label: title, button: title })),
        ...(row.path ? [{ label: "Copy path", copy: row.path }] : []),
        ...(row.path && row.reveal ? [{ label: row.reveal, reveal: row.path }] : []),
        ...(row.environment ? ENVIRONMENTS[row.environment] : []),
        ...(row.kind === "environment" ? MACHINE : []),
      ];
  }
}
